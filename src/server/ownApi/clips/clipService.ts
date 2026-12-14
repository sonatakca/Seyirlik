import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import {
  mkdir,
  readdir,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { OwnApiError } from "../ownApiHandler";
import { validationError } from "../api/validation";
import type { CatalogueRepository } from "../catalogue/catalogueRepository";
import type { PlaybackSessionStore } from "../playback/playbackSessionStore";
import type { PlaybackMediaInputs } from "../playback/mediaInputs";
import type { ClipRepository, ClipRow, ClipVisibility } from "./clipRepository";
import {
  CLIP_SUBTITLE_FILE,
  MAX_CLIP_MS,
  MIN_CLIP_MS,
  buildClipEncodeArgs,
  buildClipPosterArgs,
  progressFromOutput,
  runFfmpeg,
  sliceSubtitlesForClip,
} from "./clipEncoding";

/**
 * Why a clip did not come out, as a code the page translates. Never FFmpeg's
 * words or a path: the failure is shown on a public page.
 */
export type ClipFailure =
  | "source-unavailable"
  | "low-disk"
  | "encode-failed"
  | "removed";

export const CLIP_CAPTION_MAX = 140;

/**
 * How long a clip's link works. Everyone's clips last a week; only an
 * administrator may keep one for a month or for good.
 */
export type ClipLifetime = "7d" | "30d" | "never";
export const CLIP_LIFETIMES: readonly ClipLifetime[] = ["7d", "30d", "never"];
const LIFETIME_MS: Record<Exclude<ClipLifetime, "never">, number> = {
  "7d": 7 * 86_400_000,
  "30d": 30 * 86_400_000,
};
const DEFAULT_LIFETIME: ClipLifetime = "7d";
/** Clips one person may have waiting or encoding at once. */
const MAX_UNFINISHED_PER_USER = 2;
/** Room every clip is assumed to need until it has been written. */
const CLIP_SPACE_ESTIMATE_BYTES = 200 * 1024 ** 2;
/** Clips take this long at worst: a 4K HDR source over the Drive mount. */
const CLIP_ENCODE_TIMEOUT_MS = 30 * 60_000;
const POSTER_TIMEOUT_MS = 60_000;
/** Progress is written at most this often, so an encode is not a write storm. */
const PROGRESS_WRITE_INTERVAL_MS = 2_000;
/** A clip made elsewhere is noticed within this, even if no one says so. */
const QUEUE_POLL_MS = 60_000;

/** Defaults: the site's disk reserve, and what clips may hold in all. */
export const DEFAULT_CLIP_RESERVE_BYTES = 30 * 1024 ** 3;
// Decimal gigabytes, as every size on the site is shown.
export const DEFAULT_CLIP_STORAGE_CAP_BYTES = 10 * 1_000_000_000;

export interface ClipRequest {
  visibility: ClipVisibility;
  userId: string;
  sessionId: string;
  startMs: number;
  endMs: number;
  caption: string | null;
  audioStreamIndex: number | null;
  subtitleStreamIndex: number | null;
  /** Null: the default, a week. */
  lifetime: ClipLifetime | null;
  isAdministrator: boolean;
}

export interface ClipFiles {
  video: string;
  poster: string;
}

export interface ClipService {
  frameTimes(clipId: string): Promise<number[]>;
  setPoster(clipId: string, frame: number): Promise<void>;
  request(input: ClipRequest): Promise<ClipRow>;
  /** Deletes a clip its maker no longer wants shared; false when not theirs. */
  remove(clipId: string, userId: string): Promise<boolean>;
  /** An administrator's delete: any clip, whoever made it. */
  removeAny(clipId: string, viewerId: string): Promise<boolean>;
  /** Restarts a clip's link for `lifetime` from now; false when there is no clip. */
  setLifetime(
    clipId: string,
    lifetime: ClipLifetime,
    viewerId: string,
  ): Promise<boolean>;
  /** What finished clips hold, against the cap new clips are refused at. */
  storage(viewerId: string): Promise<{ usedBytes: number; capBytes: number }>;
  filesOf(clipId: string): ClipFiles;
  /** Starts encoding queued clips. Only the process that serves playback should. */
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface ClipServiceOptions {
  repository: ClipRepository;
  catalogue: Pick<CatalogueRepository, "getFileById" | "canUserAccessItem">;
  sessions: Pick<PlaybackSessionStore, "get">;
  mediaInputs: PlaybackMediaInputs;
  /** Where finished clips live: generated storage, on the site's own disk. */
  storageDir: string;
  ffmpegPath?: string;
  ffprobePath?: string;
  reserveBytes?: number;
  storageCapBytes?: number;
  /** For tests. Null when the volume cannot be measured. */
  freeBytes?: (directory: string) => Promise<number | null>;
  /** For tests: replaces FFmpeg. */
  runner?: typeof runFfmpeg;
  log?: (message: string) => void;
}

async function measureFreeBytes(directory: string): Promise<number | null> {
  try {
    const stats = await statfs(directory);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

function notFound(): OwnApiError {
  return new OwnApiError(
    "SESSION_NOT_FOUND",
    "The playback session could not be found.",
    404,
  );
}

const invalid = validationError;

/** Printable text only, one line, trimmed; null when nothing is left. */
export function normaliseCaption(raw: string | null): string | null {
  if (raw === null) return null;
  // Control characters (including newlines) become spaces.
  const text = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length === 0) return null;
  if ([...text].length > CLIP_CAPTION_MAX) {
    throw invalid(`A caption is at most ${CLIP_CAPTION_MAX} characters.`);
  }
  return text;
}

/** The lifetime a request gets: a week, unless an administrator chose otherwise. */
export function resolveClipLifetime(
  requested: ClipLifetime | null,
  isAdministrator: boolean,
): ClipLifetime {
  if (requested === null || requested === DEFAULT_LIFETIME) {
    return DEFAULT_LIFETIME;
  }
  if (!isAdministrator) {
    throw new OwnApiError(
      "FORBIDDEN",
      "Only an administrator can keep a clip longer than a week.",
      403,
    );
  }
  return requested;
}

export function clipExpiry(
  lifetime: ClipLifetime,
  now = Date.now(),
): Date | null {
  return lifetime === "never" ? null : new Date(now + LIFETIME_MS[lifetime]);
}

/**
 * The clip's window, checked and held inside the title. An end a little past
 * the title's last frame is pulled back to it rather than refused: the player's
 * duration and the catalogue's can differ by a frame or two.
 */
export function resolveClipWindow(
  startMs: number,
  endMs: number,
  titleDurationMs: number | null,
): { startMs: number; endMs: number } {
  if (
    !Number.isInteger(startMs) ||
    !Number.isInteger(endMs) ||
    startMs < 0 ||
    endMs <= startMs
  ) {
    throw invalid("The clip's start and end are invalid.");
  }
  let end = endMs;
  if (titleDurationMs !== null && titleDurationMs > 0) {
    if (startMs >= titleDurationMs) {
      throw invalid("The clip starts after the title ends.");
    }
    end = Math.min(end, titleDurationMs);
  }
  const length = end - startMs;
  if (length > MAX_CLIP_MS) {
    throw invalid("A clip is at most two minutes long.");
  }
  if (length < MIN_CLIP_MS) {
    throw invalid("A clip is at least one second long.");
  }
  return { startMs, endMs: end };
}

function probeDimensions(
  ffprobePath: string,
  filePath: string,
): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    execFile(
      ffprobePath,
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height",
        "-of",
        "csv=p=0:s=x",
        filePath,
      ],
      { windowsHide: true, timeout: 30_000 },
      (error, stdout) => {
        const match = /^(\d+)x(\d+)/.exec(String(stdout).trim());
        resolve(
          error || !match
            ? null
            : { width: Number(match[1]), height: Number(match[2]) },
        );
      },
    );
  });
}

class ClipEncodeFailure extends Error {
  constructor(readonly code: ClipFailure) {
    super(code);
  }
}

export function createClipService({
  repository,
  catalogue,
  sessions,
  mediaInputs,
  storageDir,
  ffmpegPath = "ffmpeg",
  ffprobePath = "ffprobe",
  reserveBytes = DEFAULT_CLIP_RESERVE_BYTES,
  storageCapBytes = DEFAULT_CLIP_STORAGE_CAP_BYTES,
  freeBytes = measureFreeBytes,
  runner = runFfmpeg,
  log = (message) => console.info(`[Seyirlik Clips] ${message}`),
}: ClipServiceOptions): ClipService {
  const filesOf = (clipId: string): ClipFiles => ({
    video: path.join(storageDir, `${clipId}.mp4`),
    poster: path.join(storageDir, `${clipId}.jpg`),
  });
  const workDirOf = (clipId: string) =>
    path.join(storageDir, `.work-${clipId}`);

  let started = false;
  let stopped = false;
  let draining: Promise<void> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  /** The clip being encoded, so deleting it stops FFmpeg too. */
  let current: { id: string; abort: AbortController } | null = null;

  async function removeFiles(clipId: string) {
    const files = filesOf(clipId);
    await Promise.all([
      rm(files.video, { force: true }),
      rm(files.poster, { force: true }),
      rm(workDirOf(clipId), { recursive: true, force: true }),
    ]).catch(() => undefined);
  }

  /** Room for one more clip without touching the site's reserve. */
  async function hasRoom(): Promise<boolean> {
    const free = await freeBytes(storageDir);
    // An unmeasurable volume is not proof of a full one; a real disk-full
    // still fails the encode itself.
    return free === null || free - CLIP_SPACE_ESTIMATE_BYTES >= reserveBytes;
  }

  async function encode(clip: ClipRow, signal: AbortSignal): Promise<void> {
    const file = clip.mediaFileId
      ? await catalogue.getFileById(clip.mediaFileId)
      : null;
    if (!file || file.missingSince !== null) {
      throw new ClipEncodeFailure("source-unavailable");
    }
    if (!(await hasRoom())) throw new ClipEncodeFailure("low-disk");

    const picture = await mediaInputs.openPicture(file);
    if (!picture) throw new ClipEncodeFailure("source-unavailable");
    const workDir = workDirOf(clip.id);
    let sound: Awaited<ReturnType<PlaybackMediaInputs["openSound"]>> = null;
    try {
      sound = await mediaInputs
        .openSound(file, picture, clip.audioStreamIndex)
        .catch(() => null);
      await rm(workDir, { recursive: true, force: true });
      await mkdir(workDir, { recursive: true });

      const startSeconds = clip.startMs / 1000;
      const durationSeconds = (clip.endMs - clip.startMs) / 1000;

      let burnSubtitles = false;
      if (clip.subtitleStreamIndex !== null) {
        // Subtitles that cannot be read leave a clip without them, not no clip.
        const webVtt = await mediaInputs
          .loadSubtitleWebVtt(file, clip.subtitleStreamIndex)
          .catch(() => null);
        const ass = webVtt
          ? sliceSubtitlesForClip(
              webVtt.toString("utf8"),
              startSeconds,
              clip.endMs / 1000,
            )
          : "";
        if (ass) {
          await writeFile(path.join(workDir, CLIP_SUBTITLE_FILE), ass, "utf8");
          burnSubtitles = true;
        }
      }

      const encodedPath = path.join(workDir, "clip.mp4");
      let lastWrite = 0;
      await runner(
        ffmpegPath,
        buildClipEncodeArgs({
          picturePath: picture.path,
          toneMap: picture.toneMap,
          sound,
          startSeconds,
          durationSeconds,
          burnSubtitles,
          outputPath: encodedPath,
        }),
        {
          label: "Clip encode",
          cwd: workDir,
          timeoutMs: CLIP_ENCODE_TIMEOUT_MS,
          signal,
          onStdout: (chunk) => {
            const progress = progressFromOutput(chunk, durationSeconds);
            const now = Date.now();
            if (
              progress === null ||
              now - lastWrite < PROGRESS_WRITE_INTERVAL_MS
            ) {
              return;
            }
            lastWrite = now;
            void repository
              .setProgress(clip.id, progress)
              .catch(() => undefined);
          },
        },
      ).catch((error: unknown) => {
        throw signal.aborted
          ? new ClipEncodeFailure("removed")
          : error instanceof ClipEncodeFailure
            ? error
            : new ClipEncodeFailure("encode-failed");
      });

      const encoded = await stat(encodedPath).catch(() => null);
      if (!encoded?.isFile() || encoded.size === 0) {
        throw new ClipEncodeFailure("encode-failed");
      }
      const posterPath = path.join(workDir, "poster.jpg");
      const hasPoster = await runner(
        ffmpegPath,
        buildClipPosterArgs(encodedPath, posterPath),
        { label: "Clip poster", cwd: workDir, timeoutMs: POSTER_TIMEOUT_MS },
      ).then(
        () => true,
        () => false,
      );
      const dimensions = await probeDimensions(ffprobePath, encodedPath);

      // Into place by rename, so a link never serves half a file.
      const files = filesOf(clip.id);
      if (hasPoster) await rename(posterPath, files.poster);
      await rename(encodedPath, files.video);
      await repository.markReady(clip.id, {
        width: dimensions?.width ?? null,
        height: dimensions?.height ?? null,
        sizeBytes: encoded.size,
      });
      // Deleted while it encoded: the row is gone, so the files go too.
      if (!(await repository.get(clip.id))) await removeFiles(clip.id);
    } finally {
      await picture.release();
      await sound?.release();
      await rm(workDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }

  async function drain(): Promise<void> {
    while (!stopped) {
      const next = (await repository.listPending()).find(
        (clip) => clip.status === "queued",
      );
      if (!next) return;
      if (!(await repository.claim(next.id))) continue;
      const abort = new AbortController();
      current = { id: next.id, abort };
      try {
        await encode(next, abort.signal);
        log(`Clip ${next.id} is ready.`);
      } catch (error) {
        const code =
          error instanceof ClipEncodeFailure ? error.code : "encode-failed";
        log(`Clip ${next.id} failed: ${code}.`);
        if (code !== "removed") {
          await repository.markFailed(next.id, code).catch(() => undefined);
        }
        await removeFiles(next.id);
      } finally {
        current = null;
      }
    }
  }

  function kick() {
    if (!started || stopped || draining) return;
    draining = drain()
      .catch((error: unknown) => {
        log(
          `The clip queue stopped: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        draining = null;
      });
  }

  /** Clips whose link has run out: the rows, then their files. */
  async function expire() {
    const ids = await repository.deleteExpired();
    for (const id of ids) {
      if (current?.id === id) current.abort.abort();
      await removeFiles(id);
    }
    if (ids.length > 0) log(`Removed ${ids.length} expired clip(s).`);
  }

  /** Files with no row, and work folders a crash left behind. */
  async function sweep() {
    const names = await readdir(storageDir).catch(() => [] as string[]);
    const ids = await repository.listIds();
    for (const name of names) {
      const work = /^\.work-(.+)$/.exec(name);
      const finished = /^([0-9a-f-]{36})\.(?:mp4|jpg)$/i.exec(name);
      const id = work?.[1] ?? finished?.[1];
      if (!id) continue;
      if (work || !ids.has(id)) {
        await rm(path.join(storageDir, name), {
          recursive: true,
          force: true,
        }).catch(() => undefined);
      }
    }
  }

  // H.264 in our MP4s has one video packet per frame. Presentation order
  // differs from decode order for B-frames. Do not assume a constant frame rate.
  async function frameTimes(clipId: string): Promise<number[]> {
    return new Promise((resolve, reject) => {
      execFile(
        ffprobePath,
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "packet=pts_time",
          "-of",
          "csv=p=0",
          filesOf(clipId).video,
        ],
        { windowsHide: true, timeout: 30000 },
        (error, stdout) => {
          const times = stdout
            .trim()
            .split(/\s+/)
            .map(Number)
            .sort((a, b) => a - b);
          if (
            error ||
            !stdout.trim() ||
            times.some((time) => !Number.isFinite(time))
          ) {
            reject(new Error("Clip frames unavailable."));
            return;
          }
          resolve(times);
        },
      );
    });
  }

  const updatingPosters = new Set<string>();

  return {
    filesOf,
    frameTimes,
    async setPoster(clipId, frame) {
      if (updatingPosters.has(clipId) || updatingPosters.size >= 2)
        throw new OwnApiError(
          "CLIP_BUSY",
          "Thumbnail update in progress.",
          409,
        );
      updatingPosters.add(clipId);
      const files = filesOf(clipId);
      const temp = path.join(storageDir, `.work-${randomUUID()}.jpg`);
      try {
        const times = await frameTimes(clipId);
        if (!Number.isInteger(frame) || frame < 0 || frame >= times.length)
          throw invalid("Invalid clip frame.");
        // Accurate input seeking discards frames before the requested time.
        // Seek between the previous and selected PTS to avoid rounding up.
        const seek =
          frame === 0 ? 0 : ((times[frame - 1] ?? 0) + (times[frame] ?? 0)) / 2;
        await runner(ffmpegPath, buildClipPosterArgs(files.video, temp, seek), {
          label: "Clip poster",
          timeoutMs: POSTER_TIMEOUT_MS,
        });
        if (!(await stat(temp)).size) throw new Error("Empty clip thumbnail.");
        await rename(temp, files.poster);
        if (!(await repository.get(clipId)))
          await rm(files.poster, { force: true });
      } finally {
        updatingPosters.delete(clipId);
        await rm(temp, { force: true }).catch(() => undefined);
      }
    },

    async request(input) {
      const session = await sessions.get(input.sessionId);
      if (
        !session ||
        session.userId !== input.userId ||
        session.status === "failed" ||
        !(await catalogue.canUserAccessItem(input.userId, session.itemId))
      ) {
        throw notFound();
      }
      const file = await catalogue.getFileById(session.mediaFileId);
      if (!file || file.missingSince !== null) {
        throw new OwnApiError(
          "MEDIA_NOT_FOUND",
          "The requested media could not be found.",
          404,
        );
      }
      const titleDurationMs =
        file.durationMs === null ? null : Math.round(Number(file.durationMs));
      const window = resolveClipWindow(
        input.startMs,
        input.endMs,
        titleDurationMs,
      );
      const caption = normaliseCaption(input.caption);
      const lifetime = resolveClipLifetime(
        input.lifetime,
        input.isAdministrator,
      );

      if (
        (await repository.countUnfinishedBy(input.userId)) >=
        MAX_UNFINISHED_PER_USER
      ) {
        throw new OwnApiError(
          "CLIP_QUEUE_FULL",
          "Wait for your other clips to finish first.",
          429,
        );
      }
      if (
        (await repository.totalStoredBytes()) >= storageCapBytes ||
        !(await hasRoom())
      ) {
        throw new OwnApiError(
          "CLIP_STORAGE_FULL",
          "There is no room for another clip right now.",
          507,
        );
      }

      const clip = await repository.create({
        id: randomUUID(),
        createdBy: input.userId,
        itemId: session.itemId,
        mediaFileId: file.id,
        startMs: window.startMs,
        endMs: window.endMs,
        titleDurationMs,
        caption,
        visibility: input.visibility,
        audioStreamIndex: input.audioStreamIndex,
        subtitleStreamIndex: input.subtitleStreamIndex,
        expiresAt: clipExpiry(lifetime),
      });
      kick();
      return clip;
    },

    async remove(clipId, userId) {
      const removed = await repository.deleteOwned(clipId, userId);
      if (!removed) return false;
      if (current?.id === clipId) current.abort.abort();
      await removeFiles(clipId);
      return true;
    },

    async removeAny(clipId, viewerId) {
      const removed = await repository.deleteAny(clipId, viewerId);
      if (!removed) return false;
      if (current?.id === clipId) current.abort.abort();
      await removeFiles(clipId);
      return true;
    },

    async setLifetime(clipId, lifetime, viewerId) {
      return repository.setExpiry(clipId, clipExpiry(lifetime), viewerId);
    },

    async storage(viewerId) {
      return {
        usedBytes: await repository.totalStoredBytes(viewerId),
        capBytes: storageCapBytes,
      };
    },

    async start() {
      if (started) return;
      started = true;
      await mkdir(storageDir, { recursive: true });
      const requeued = await repository.requeueInterrupted();
      if (requeued > 0) log(`Requeued ${requeued} interrupted clip(s).`);
      await expire().catch(() => undefined);
      await sweep().catch(() => undefined);
      pollTimer = setInterval(() => {
        kick();
        void expire().catch(() => undefined);
      }, QUEUE_POLL_MS);
      pollTimer.unref();
      kick();
    },

    async stop() {
      stopped = true;
      if (pollTimer) clearInterval(pollTimer);
      current?.abort.abort();
      await draining;
    },
  };
}
