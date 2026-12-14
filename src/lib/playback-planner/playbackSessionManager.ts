import {
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFfmpegCommand } from "./ffmpegCommandBuilder";
import {
  createSoftwareRuntimeProfile,
  detectFfmpegRuntime,
  type FfmpegRuntimeProfile,
} from "./ffmpegRuntime";
import type { MediaAnalysis, PlaybackPlan } from "./types";

export type PlaybackStartupFailureCode =
  | "spawn-failure"
  | "early-exit"
  | "hardware-encoder-failure"
  | "playlist-timeout-process-alive"
  | "playlist-timeout-process-exited"
  | "cancelled";

export function getHlsStartupTimeoutMs(
  plan: PlaybackPlan,
  overrideMs?: number,
): number {
  if (
    typeof overrideMs === "number" &&
    Number.isFinite(overrideMs) &&
    overrideMs > 0
  ) {
    return overrideMs;
  }

  if (plan.video.action === "transcode" || plan.subtitles.action === "burn") {
    return 8_000;
  }

  /**
   * Everything that copies the video waits on the same thing: opening and
   * demuxing the source far enough to emit a first segment. That cost scales
   * with the source, not with the work — a 4K HDR master can take well over
   * eight seconds to reach it — and transcoding the audio alongside adds
   * almost nothing to it, so an audio-only transcode gets the same room as a
   * pure remux rather than a deadline sized for the audio.
   *
   * The deadline is a failure detector, not a latency target; killing a
   * healthy replacement here leaves the old source playing and makes the
   * viewer's explicit selection a no-op.
   */
  return 20_000;
}

export interface PlaybackSession {
  sessionId: string;
  mediaId: string;
  plan: PlaybackPlan;
  process: ChildProcess;
  outputDir: string;
  createdAt: Date;
  lastAccessedAt: Date;
  stderrTail: string;
}

export interface PlaybackSessionManagerOptions {
  ffmpegPath?: string;
  idleTimeoutMs?: number;
  killGraceMs?: number;
  hlsStartupTimeoutMs?: number;
  hlsStartupPollMs?: number;
  tempPrefix?: string;
  outputRoot?: string;
  sessionRouteBase?: string;
  maxConcurrentVideoTranscodes?: number;
  /**
   * Free space the output volume must keep for everything else on it. A new
   * session is refused below this, so a live conversion never starts the
   * fill that ends with the database unable to write.
   */
  minFreeBytes?: number;
  /** Below this, running sessions are stopped, least recently used first. */
  stopBelowFreeBytes?: number;
  /** How often running sessions check the volume. */
  spaceCheckIntervalMs?: number;
  /** Free bytes on the output volume, or null when it cannot be asked. */
  freeBytesProvider?: (root: string) => Promise<number | null>;
  preferredVideoEncoder?: string;
  softwareThreads?: number;
  runtimeProfileProvider?: () => Promise<FfmpegRuntimeProfile>;
  spawnProcess?: (
    command: string,
    args: string[],
    options: SpawnOptions,
  ) => ChildProcess;
}

const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_KILL_GRACE_MS = 1_500;
const DEFAULT_HLS_STARTUP_POLL_MS = 100;
const DEFAULT_TEMP_PREFIX = "seyirlik-playback-";
const DEFAULT_SESSION_ROUTE_BASE = "/api/playback/sessions";
const DEFAULT_MAX_CONCURRENT_VIDEO_TRANSCODES = 1;
/*
 * A stream copy writes the source's own bitrate as fast as the disk allows, so
 * one session of a 4K remux is 20-30 GB within minutes. Generated storage
 * shares its volume with PostgreSQL on the Windows server, so these floors are
 * what stand between a film and the whole site going down.
 */
const DEFAULT_MIN_FREE_BYTES = 30 * 1024 ** 3;
const DEFAULT_STOP_BELOW_FREE_BYTES = 12 * 1024 ** 3;
const DEFAULT_SPACE_CHECK_INTERVAL_MS = 5_000;
/** A session directory this young may belong to a process still starting. */
const ORPHAN_MIN_AGE_MS = 10 * 60 * 1000;
const STDERR_TAIL_LIMIT = 8_000;
const HLS_MAP_URI_PATTERN = /\bURI="([^"]+)"/g;

export interface PlaybackOutputFileDiagnostic {
  name: string;
  size: number;
}

export interface PlaybackStartupDiagnostics {
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  processStillRunning?: boolean;
  stderrTail?: string;
  elapsedMs?: number;
  command?: string;
  args?: string[];
  pid?: number;
  outputDir?: string;
  outputFiles?: PlaybackOutputFileDiagnostic[];
}

export class PlaybackSessionStartupError extends Error {
  readonly statusCode = 409;

  constructor(
    message: string,
    readonly code: PlaybackStartupFailureCode,
    readonly details: PlaybackStartupDiagnostics = {},
  ) {
    super(message);
    this.name = "PlaybackSessionStartupError";
  }
}

export class PlaybackCapacityError extends Error {
  code = "TRANSCODE_CAPACITY_REACHED";
  statusCode = 503;

  constructor(message: string) {
    super(message);
    this.name = "PlaybackCapacityError";
  }
}

export class PlaybackStorageLowError extends PlaybackCapacityError {
  override code = "PLAYBACK_STORAGE_LOW";

  constructor(message: string) {
    super(message);
    this.name = "PlaybackStorageLowError";
  }
}

function withSessionDelivery(
  plan: PlaybackPlan,
  sessionId: string,
  sessionRouteBase: string,
): PlaybackPlan {
  const base = sessionRouteBase.replace(/\/+$/, "");

  return {
    ...plan,
    delivery: {
      type: "hls",
      sessionId,
      url: `${base}/${encodeURIComponent(sessionId)}/master.m3u8`,
    },
  };
}

function hasHardwareEncoderFailure(stderr: string): boolean {
  const normalized = stderr.toLowerCase();

  return [
    "error initializing an internal mfx session",
    "error initializing the encoder",
    "failed to initialise vaapi connection",
    "failed to initialize vaapi connection",
    "device creation failed",
    "no device available for decoder",
    "unsupported device",
    "mfx session",
    "mfx error",
    "qsv device",
    "qsv hw device",
    "error opening encoder",
    // NVENC on a machine with no NVIDIA driver. The runtime probe should keep
    // this encoder from ever being chosen; if one is chosen anyway, the retry
    // below is what stops the viewer seeing a dead session.
    "cannot load nvcuda.dll",
    "cannot load nvencodeapi",
    "no capable devices found",
    "error while opening encoder",
  ].some((fragment) => normalized.includes(fragment));
}

function shouldFallbackToSoftware(
  error: unknown,
  hardwareAccelerated: boolean,
): boolean {
  return (
    hardwareAccelerated &&
    error instanceof PlaybackSessionStartupError &&
    error.code === "hardware-encoder-failure"
  );
}

function waitForExit(
  process: ChildProcess,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (process.exitCode !== null || process.killed) {
      resolve(true);
      return;
    }

    const timeout = setTimeout(() => {
      cleanup();
      resolve(false);
    }, timeoutMs);

    const onExit = () => {
      cleanup();
      resolve(true);
    };

    const cleanup = () => {
      clearTimeout(timeout);
      process.off("exit", onExit);
    };

    process.once("exit", onExit);
  });
}

function getLocalHlsFileName(uri: string): string | null {
  const cleanUri = uri.trim().split(/[?#]/, 1)[0];

  if (!cleanUri || cleanUri.includes("://") || cleanUri.startsWith("//")) {
    return null;
  }

  const fileName = cleanUri.split(/[\\/]/).filter(Boolean).pop();
  return fileName || null;
}

interface HlsPlaylistReferences {
  initFile?: string;
  mediaSegments: string[];
}

function getHlsPlaylistReferences(playlist: string): HlsPlaylistReferences {
  let initFile: string | undefined;
  const mediaSegments: string[] = [];

  for (const line of playlist.split(/\r?\n/)) {
    const trimmedLine = line.trim();

    if (!trimmedLine) {
      continue;
    }

    if (trimmedLine.startsWith("#EXT-X-MAP")) {
      for (const match of trimmedLine.matchAll(HLS_MAP_URI_PATTERN)) {
        const fileName = getLocalHlsFileName(match[1]);

        if (fileName) {
          initFile = fileName;
          break;
        }
      }

      continue;
    }

    if (trimmedLine.startsWith("#")) {
      continue;
    }

    const fileName = getLocalHlsFileName(trimmedLine);

    if (fileName) {
      mediaSegments.push(fileName);
    }
  }

  return {
    initFile,
    mediaSegments,
  };
}

async function hasNonEmptyFile(filePath: string): Promise<boolean> {
  try {
    const fileStats = await stat(filePath);
    return fileStats.isFile() && fileStats.size > 0;
  } catch {
    return false;
  }
}

async function inspectOutputDirectory(
  outputDir: string,
): Promise<PlaybackOutputFileDiagnostic[]> {
  try {
    const entries = await readdir(outputDir, {
      withFileTypes: true,
    });

    const files = await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          try {
            const fileStats = await stat(join(outputDir, entry.name));

            return {
              name: entry.name,
              size: fileStats.size,
            };
          } catch {
            return {
              name: entry.name,
              size: -1,
            };
          }
        }),
    );

    return files.sort((left, right) => left.name.localeCompare(right.name));
  } catch {
    return [];
  }
}

async function readFreeBytes(root: string): Promise<number | null> {
  try {
    const counters = await statfs(root, { bigint: true });
    return Number(counters.bsize * counters.bavail);
  } catch {
    return null;
  }
}

function formatGigabytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export class PlaybackSessionManager {
  readonly outputRoot: string;
  private sessions = new Map<string, PlaybackSession>();
  private ffmpegPath: string;
  private idleTimeoutMs: number;
  private killGraceMs: number;
  private hlsStartupTimeoutMs?: number;
  private hlsStartupPollMs: number;
  private tempPrefix: string;
  private sessionRouteBase: string;
  private maxConcurrentVideoTranscodes: number;
  private reservedVideoTranscodes = 0;
  private minFreeBytes: number;
  private stopBelowFreeBytes: number;
  private spaceCheckIntervalMs: number;
  private freeBytesProvider: (root: string) => Promise<number | null>;
  private spaceWatch: ReturnType<typeof setInterval> | null = null;
  private enforcingSpace: Promise<string[]> | null = null;
  private runtimeProfileProvider: () => Promise<FfmpegRuntimeProfile>;
  private runtimeProfilePromise: Promise<FfmpegRuntimeProfile> | null = null;
  private resolvedRuntimeProfile: FfmpegRuntimeProfile | null = null;
  private spawnProcess: NonNullable<
    PlaybackSessionManagerOptions["spawnProcess"]
  >;

  constructor(options: PlaybackSessionManagerOptions = {}) {
    this.outputRoot = options.outputRoot ?? tmpdir();
    this.ffmpegPath = options.ffmpegPath ?? "ffmpeg";
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.hlsStartupTimeoutMs = options.hlsStartupTimeoutMs;
    this.hlsStartupPollMs =
      options.hlsStartupPollMs ?? DEFAULT_HLS_STARTUP_POLL_MS;
    this.tempPrefix = options.tempPrefix ?? DEFAULT_TEMP_PREFIX;
    this.sessionRouteBase =
      options.sessionRouteBase ?? DEFAULT_SESSION_ROUTE_BASE;
    this.maxConcurrentVideoTranscodes = Math.max(
      1,
      Math.floor(
        options.maxConcurrentVideoTranscodes ??
          DEFAULT_MAX_CONCURRENT_VIDEO_TRANSCODES,
      ),
    );
    this.runtimeProfileProvider =
      options.runtimeProfileProvider ??
      (() =>
        detectFfmpegRuntime({
          ffmpegPath: this.ffmpegPath,
          preferredVideoEncoder: options.preferredVideoEncoder,
          softwareThreads: options.softwareThreads,
          maxConcurrentSoftwareTranscodes: this.maxConcurrentVideoTranscodes,
        }));
    this.spawnProcess = options.spawnProcess ?? spawn;
    this.minFreeBytes = options.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
    this.stopBelowFreeBytes = Math.min(
      this.minFreeBytes,
      options.stopBelowFreeBytes ?? DEFAULT_STOP_BELOW_FREE_BYTES,
    );
    this.spaceCheckIntervalMs =
      options.spaceCheckIntervalMs ?? DEFAULT_SPACE_CHECK_INTERVAL_MS;
    this.freeBytesProvider = options.freeBytesProvider ?? readFreeBytes;
  }

  private getActiveVideoTranscodeCount(): number {
    return Array.from(this.sessions.values()).filter(
      (session) => session.plan.video.action === "transcode",
    ).length;
  }

  private async getRuntimeProfile(): Promise<FfmpegRuntimeProfile> {
    if (this.resolvedRuntimeProfile) {
      return this.resolvedRuntimeProfile;
    }

    if (!this.runtimeProfilePromise) {
      this.runtimeProfilePromise = this.runtimeProfileProvider()
        .then((profile) => {
          this.resolvedRuntimeProfile = profile;
          return profile;
        })
        .finally(() => {
          this.runtimeProfilePromise = null;
        });
    }

    return this.runtimeProfilePromise;
  }

  private async startSessionAttempt(
    sessionId: string,
    plan: PlaybackPlan,
    media: MediaAnalysis,
    runtimeProfile: FfmpegRuntimeProfile,
  ): Promise<PlaybackSession> {
    const outputDir = await mkdtemp(join(this.outputRoot, this.tempPrefix));
    const planWithRuntime: PlaybackPlan = {
      ...plan,
      processing: {
        node: "server",
        videoEncoder:
          plan.video.action === "transcode"
            ? runtimeProfile.videoEncoder
            : undefined,
        hardwareAccelerated:
          plan.video.action === "transcode"
            ? runtimeProfile.hardwareAccelerated
            : false,
        softwareThreadLimit: runtimeProfile.softwareThreads,
      },
    };
    let command: ReturnType<typeof buildFfmpegCommand> | undefined;
    let session: PlaybackSession | undefined;

    try {
      command = buildFfmpegCommand({
        plan: planWithRuntime,
        media,
        outputDir,
        ffmpegPath: this.ffmpegPath,
        runtimeProfile,
      });
      const child = this.spawnProcess(command.command, command.args, {
        stdio: ["ignore", "pipe", "pipe"],
        /*
         * The fMP4 init segment is named relatively on purpose — an absolute
         * path makes the HLS muxer prepend the playlist directory a second
         * time. FFmpeg then resolves it against its working directory, which
         * it inherits from this process: on Windows that is the release
         * directory, which the service account may only read, and every
         * transcode died on `Failed to open segment 'init.mp4'` before a
         * frame. Running from the session's own directory is what the relative
         * name always meant.
         */
        cwd: outputDir,
      });
      const now = new Date();
      const nextSession: PlaybackSession = {
        sessionId,
        mediaId: media.mediaId,
        plan: planWithRuntime,
        process: child,
        outputDir,
        createdAt: now,
        lastAccessedAt: now,
        stderrTail: "",
      };
      session = nextSession;

      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        nextSession.stderrTail = `${nextSession.stderrTail}${chunk}`.slice(
          -STDERR_TAIL_LIMIT,
        );
      });
      this.sessions.set(sessionId, nextSession);
      this.watchSpace();
      await this.waitForInitialPlaylist(nextSession, command.playlistPath);

      console.info(
        `[Seyirlik Playback Backend] FFmpeg session ready in ${
          Date.now() - now.getTime()
        }ms using ${
          plan.video.action === "transcode"
            ? runtimeProfile.videoEncoder
            : "stream copy"
        }.`,
      );
      return nextSession;
    } catch (error) {
      this.sessions.delete(sessionId);

      if (session) {
        await this.terminateSessionProcess(session);
      }

      const outputFiles = await inspectOutputDirectory(outputDir);

      const enrichedError =
        error instanceof PlaybackSessionStartupError
          ? new PlaybackSessionStartupError(error.message, error.code, {
              ...error.details,
              command: command?.command,
              args: command ? [...command.args] : undefined,
              pid: session?.process.pid,
              outputDir,
              outputFiles,
            })
          : error;

      /**
       * Tidying up must never replace the reason we are here.
       *
       * FFmpeg can still be flushing into this directory when the deadline
       * fires, and a recursive remove that loses that race throws ENOTEMPTY —
       * which then propagated instead of the typed startup error, so a
       * diagnosable 409 reached the viewer as an anonymous 500.
       */
      try {
        await rm(outputDir, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 100,
        });
      } catch (cleanupError) {
        console.warn(
          `[Seyirlik Playback Backend] Could not remove the session output directory ${outputDir}:`,
          cleanupError instanceof Error
            ? cleanupError.message
            : String(cleanupError),
        );
      }

      throw enrichedError;
    }
  }

  async createSession(
    plan: PlaybackPlan,
    media: MediaAnalysis,
  ): Promise<PlaybackSession> {
    if (!plan.requiresFfmpeg) {
      throw new Error("Direct-play plans do not need FFmpeg sessions.");
    }

    const freeBytes = await this.freeBytesProvider(this.outputRoot);
    if (freeBytes !== null && freeBytes < this.minFreeBytes) {
      throw new PlaybackStorageLowError(
        `Only ${formatGigabytes(freeBytes)} is free where live conversions are written; one needs ${formatGigabytes(this.minFreeBytes)} free so the server keeps room for everything else.`,
      );
    }

    const isVideoTranscode = plan.video.action === "transcode";

    if (
      isVideoTranscode &&
      this.getActiveVideoTranscodeCount() + this.reservedVideoTranscodes >=
        this.maxConcurrentVideoTranscodes
    ) {
      throw new PlaybackCapacityError(
        `The server is already running the configured maximum of ${this.maxConcurrentVideoTranscodes} video transcode session(s).`,
      );
    }

    if (isVideoTranscode) {
      this.reservedVideoTranscodes += 1;
    }

    const sessionId = randomUUID();
    const planWithSession = withSessionDelivery(
      plan,
      sessionId,
      this.sessionRouteBase,
    );

    try {
      const runtimeProfile = await this.getRuntimeProfile();

      try {
        return await this.startSessionAttempt(
          sessionId,
          planWithSession,
          media,
          runtimeProfile,
        );
      } catch (error) {
        if (error instanceof PlaybackSessionStartupError) {
          console.error("[Seyirlik Playback Backend] FFmpeg startup failed:", {
            code: error.code,
            message: error.message,
            exitCode: error.details.exitCode,
            signal: error.details.signal,
            processStillRunning: error.details.processStillRunning,
            elapsedMs: error.details.elapsedMs,
            pid: error.details.pid,
            command: error.details.command,
            args: error.details.args,
            outputDir: error.details.outputDir,
            outputFiles: error.details.outputFiles,
            stderrTail: error.details.stderrTail,
          });
        }

        if (
          !isVideoTranscode ||
          !shouldFallbackToSoftware(error, runtimeProfile.hardwareAccelerated)
        ) {
          throw error;
        }

        console.warn(
          `[Seyirlik Playback Backend] Confirmed ${runtimeProfile.videoEncoder} hardware encoder failure; retrying once with bounded libx264 software encoding.`,
        );

        const softwareProfile = createSoftwareRuntimeProfile(
          runtimeProfile.softwareThreads,
          runtimeProfile.supportsHdrToneMapping,
        );

        return this.startSessionAttempt(
          sessionId,
          planWithSession,
          media,
          softwareProfile,
        );
      }
    } finally {
      if (isVideoTranscode) {
        this.reservedVideoTranscodes = Math.max(
          0,
          this.reservedVideoTranscodes - 1,
        );
      }
    }
  }

  getRuntimeStatus(): {
    activeVideoTranscodes: number;
    maxConcurrentVideoTranscodes: number;
    videoEncoder?: string;
    hardwareAccelerated?: boolean;
    softwareThreadLimit?: number;
    supportsHdrToneMapping?: boolean;
  } {
    return {
      activeVideoTranscodes: this.getActiveVideoTranscodeCount(),
      maxConcurrentVideoTranscodes: this.maxConcurrentVideoTranscodes,
      videoEncoder: this.resolvedRuntimeProfile?.videoEncoder,
      hardwareAccelerated: this.resolvedRuntimeProfile?.hardwareAccelerated,
      softwareThreadLimit: this.resolvedRuntimeProfile?.softwareThreads,
      supportsHdrToneMapping:
        this.resolvedRuntimeProfile?.supportsHdrToneMapping,
    };
  }

  private async terminateSessionProcess(
    session: PlaybackSession,
  ): Promise<void> {
    if (session.process.exitCode !== null || session.process.killed) {
      return;
    }

    try {
      session.process.kill("SIGTERM");
    } catch {
      return;
    }

    const exited = await waitForExit(session.process, this.killGraceMs);

    if (!exited && session.process.exitCode === null) {
      try {
        session.process.kill("SIGKILL");
      } catch {
        return;
      }

      await waitForExit(session.process, this.killGraceMs);
    }
  }

  private async waitForInitialPlaylist(
    session: PlaybackSession,
    playlistPath: string | undefined,
  ): Promise<void> {
    if (!playlistPath) {
      throw new PlaybackSessionStartupError(
        "FFmpeg did not provide an HLS playlist path.",
        "early-exit",
        {
          processStillRunning: false,
          stderrTail: session.stderrTail,
        },
      );
    }

    const startedAt = Date.now();
    const startupTimeoutMs = getHlsStartupTimeoutMs(
      session.plan,
      this.hlsStartupTimeoutMs,
    );

    return new Promise((resolve, reject) => {
      let settled = false;
      let pollTimer: ReturnType<typeof setTimeout> | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }

        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }

        session.process.off("error", handleError);
        session.process.off("exit", onProcessExit);
      };

      const finish = (error?: Error) => {
        if (settled) {
          return;
        }

        settled = true;
        cleanup();

        if (error) {
          reject(error);
          return;
        }

        resolve();
      };

      /**
       * Whether the output on disk is playable right now.
       *
       * Kept separate from the polling loop so that the exit handler can ask
       * the same question. A short title can be remuxed faster than the first
       * poll interval, in which case FFmpeg has already exited — with a
       * complete, perfectly playable package — by the time anything looks.
       */
      const isOutputPlayable = async (): Promise<boolean> => {
        try {
          const playlistStat = await stat(playlistPath);
          if (!playlistStat.isFile() || playlistStat.size === 0) return false;

          const playlist = await readFile(playlistPath, "utf8");
          const references = getHlsPlaylistReferences(playlist);
          const availableDuration = [
            ...playlist.matchAll(/#EXTINF:([0-9.]+)/g),
          ].reduce((total, match) => total + Number(match[1] ?? 0), 0);
          /**
           * A finished playlist is as much media as will ever exist.
           *
           * The position gate below waits for enough media to cover where the
           * viewer asked to resume. That is right while FFmpeg is still
           * writing, and wrong once it has stopped: `#EXT-X-ENDLIST` means the
           * title is complete, and holding a complete package to a target it
           * can never reach fails it forever. It can genuinely never reach it —
           * the target is clamped to the container's duration, which on a file
           * whose subtitle track outlasts its video is longer than any amount
           * of media the muxer will produce.
           */
          const isComplete = playlist.includes("#EXT-X-ENDLIST");
          const requestedPosition = session.plan.startTimeSeconds;
          const requiredPosition =
            requestedPosition === undefined
              ? 0.25
              : Math.max(
                  0.25,
                  Math.min(
                    requestedPosition + 12,
                    session.plan.sourceDurationSeconds ??
                      Number.POSITIVE_INFINITY,
                  ) - 0.25,
                );
          if (isComplete) {
            if (availableDuration <= 0) return false;
          } else if (availableDuration < requiredPosition) {
            return false;
          }

          const initFileReady =
            !references.initFile ||
            (await hasNonEmptyFile(
              join(session.outputDir, references.initFile),
            ));
          if (!initFileReady) return false;

          for (const segmentFileName of references.mediaSegments) {
            if (
              await hasNonEmptyFile(join(session.outputDir, segmentFileName))
            ) {
              return true;
            }
          }
          return false;
        } catch {
          return false;
        }
      };

      const poll = async () => {
        const exitedAlready = session.process.exitCode !== null;

        if (await isOutputPlayable()) {
          finish();
          return;
        }

        if (exitedAlready) {
          void handleExit();
          return;
        }

        if (!settled) {
          pollTimer = setTimeout(poll, this.hlsStartupPollMs);
        }
      };

      const handleError = (error: Error) => {
        finish(
          new PlaybackSessionStartupError(
            "FFmpeg could not be started.",
            "spawn-failure",
            {
              exitCode: session.process.exitCode,
              signal: session.process.signalCode,
              processStillRunning: false,
              stderrTail: [session.stderrTail, error.message]
                .filter(Boolean)
                .join("\n"),
              elapsedMs: Date.now() - startedAt,
            },
          ),
        );
      };

      const handleExit = async () => {
        // FFmpeg exiting is only a failure if it left nothing playable behind.
        // A stream copy of a short title finishes in a fraction of a second,
        // and reporting that as a startup failure turns the fastest possible
        // success into an error the viewer sees.
        if (await isOutputPlayable()) {
          finish();
          return;
        }

        const hardwareFailure =
          session.plan.processing?.hardwareAccelerated === true &&
          hasHardwareEncoderFailure(session.stderrTail);

        console.warn(
          "[Seyirlik Playback Backend] FFmpeg exited before playable HLS output was ready.",
        );

        finish(
          new PlaybackSessionStartupError(
            "FFmpeg exited before playable HLS output was ready.",
            hardwareFailure ? "hardware-encoder-failure" : "early-exit",
            {
              exitCode: session.process.exitCode,
              signal: session.process.signalCode,
              processStillRunning: false,
              stderrTail: session.stderrTail,
              elapsedMs: Date.now() - startedAt,
            },
          ),
        );
      };

      timeoutTimer = setTimeout(() => {
        const elapsedMs = Date.now() - startedAt;
        const processStillRunning =
          session.process.exitCode === null &&
          session.process.signalCode === null &&
          !session.process.killed;

        console.warn(
          `[Seyirlik Playback Backend] FFmpeg HLS output was not ready after ${elapsedMs}ms ` +
            `(deadline=${startupTimeoutMs}ms, mode=${session.plan.mode}, ` +
            `video=${session.plan.video.action}, audio=${session.plan.audio.action}). ` +
            `Process still running: ${processStillRunning}.`,
        );

        finish(
          new PlaybackSessionStartupError(
            processStillRunning
              ? "FFmpeg remained alive but did not produce playable HLS output before the startup timeout."
              : "FFmpeg exited before playable HLS output became ready.",
            processStillRunning
              ? "playlist-timeout-process-alive"
              : "playlist-timeout-process-exited",
            {
              exitCode: session.process.exitCode,
              signal: session.process.signalCode,
              processStillRunning,
              stderrTail: session.stderrTail,
              elapsedMs,
            },
          ),
        );
      }, startupTimeoutMs);

      session.process.once("error", handleError);
      const onProcessExit = () => void handleExit();
      session.process.once("exit", onProcessExit);
      void poll();
    });
  }

  getSession(sessionId: string): PlaybackSession | undefined {
    return this.sessions.get(sessionId);
  }

  getActiveSessionIds(): string[] {
    return Array.from(this.sessions.keys());
  }

  touchSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);

    if (session) {
      session.lastAccessedAt = new Date();
    }
  }

  async stopSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);

    if (!session) {
      return;
    }

    this.sessions.delete(sessionId);

    await this.terminateSessionProcess(session);

    await rm(session.outputDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }).catch((error) => {
      // Session teardown is intentionally idempotent. A removable-volume
      // metadata race must not turn the player's best-effort DELETE into 500.
      console.warn(
        `[Seyirlik Playback Backend] Could not remove ended session directory ${session.outputDir}:`,
        error instanceof Error ? error.message : String(error),
      );
    });
  }

  async stopAllSessions(): Promise<void> {
    if (this.spaceWatch) clearInterval(this.spaceWatch);
    this.spaceWatch = null;
    const sessionIds = this.getActiveSessionIds();

    await Promise.all(
      sessionIds.map((sessionId) => this.stopSession(sessionId)),
    );
  }

  /**
   * Stops sessions, least recently used first, until the output volume is
   * back above the stop floor. Returns the sessions it stopped.
   */
  async enforceFreeSpace(): Promise<string[]> {
    this.enforcingSpace ??= this.stopSessionsForSpace().finally(() => {
      this.enforcingSpace = null;
    });
    return this.enforcingSpace;
  }

  private async stopSessionsForSpace(): Promise<string[]> {
    const stopped: string[] = [];
    const byAge = Array.from(this.sessions.values()).sort(
      (left, right) =>
        left.lastAccessedAt.getTime() - right.lastAccessedAt.getTime(),
    );

    for (const session of byAge) {
      const freeBytes = await this.freeBytesProvider(this.outputRoot);
      if (freeBytes === null || freeBytes >= this.stopBelowFreeBytes) break;
      console.warn(
        `[Seyirlik Playback Backend] Stopping live session ${session.sessionId}: ${formatGigabytes(freeBytes)} free where live conversions are written, below the ${formatGigabytes(this.stopBelowFreeBytes)} floor.`,
      );
      await this.stopSession(session.sessionId);
      stopped.push(session.sessionId);
    }

    return stopped;
  }

  private watchSpace(): void {
    if (this.spaceWatch) return;
    this.spaceWatch = setInterval(() => {
      if (this.sessions.size === 0) {
        if (this.spaceWatch) clearInterval(this.spaceWatch);
        this.spaceWatch = null;
        return;
      }
      void this.enforceFreeSpace().catch(() => undefined);
    }, this.spaceCheckIntervalMs);
    this.spaceWatch.unref?.();
  }

  /**
   * Removes session directories no session of this process owns: what a
   * crash, a killed service or a lost race left behind. Only the process that
   * creates sessions may call this, because a worker sharing the root would
   * otherwise delete the server's live output.
   */
  async removeOrphanedOutput(now = Date.now()): Promise<string[]> {
    const owned = new Set(
      Array.from(this.sessions.values()).map((session) => session.outputDir),
    );
    const removed: string[] = [];
    let entries: string[];
    try {
      entries = await readdir(this.outputRoot);
    } catch {
      return removed;
    }

    for (const name of entries) {
      if (!name.startsWith(this.tempPrefix)) continue;
      const directory = join(this.outputRoot, name);
      if (owned.has(directory)) continue;
      try {
        const info = await stat(directory);
        if (!info.isDirectory()) continue;
        if (now - info.mtimeMs < ORPHAN_MIN_AGE_MS) continue;
        await rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 200,
        });
        removed.push(directory);
      } catch (error) {
        console.warn(
          `[Seyirlik Playback Backend] Could not remove orphaned session directory ${directory}:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }

    return removed;
  }

  async cleanupIdleSessions(now = Date.now()): Promise<void> {
    const staleSessionIds = Array.from(this.sessions.values())
      .filter(
        (session) =>
          now - session.lastAccessedAt.getTime() > this.idleTimeoutMs,
      )
      .map((session) => session.sessionId);

    await Promise.all(staleSessionIds.map((id) => this.stopSession(id)));
  }
}
