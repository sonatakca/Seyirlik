// @vitest-environment node
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipRepository, ClipRow, NewClip } from "./clipRepository";
import { createClipService, type ClipServiceOptions } from "./clipService";
import type { PlaybackMediaInputs } from "../playback/mediaInputs";

const VIEWER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "99999999-9999-4999-8999-999999999999";
const SESSION = "22222222-2222-4222-8222-222222222222";
const FILE = "33333333-3333-4333-8333-333333333333";
const ITEM = "44444444-4444-4444-8444-444444444444";

function memoryRepository(): ClipRepository & { rows: Map<string, ClipRow> } {
  const rows = new Map<string, ClipRow>();
  return {
    rows,
    async create(clip: NewClip) {
      const row: ClipRow = {
        ...clip,
        status: "queued",
        progress: 0,
        failure: null,
        width: null,
        height: null,
        sizeBytes: null,
        createdAt: new Date(Date.now() + rows.size),
        readyAt: null,
      };
      rows.set(clip.id, row);
      return { ...row };
    },
    async get(id) {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    async getPublic() {
      throw new Error("not used");
    },
    async listPending() {
      return [...rows.values()]
        .filter((row) => row.status === "queued" || row.status === "encoding")
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((row) => ({ ...row }));
    },
    async claim(id) {
      const row = rows.get(id);
      if (row?.status !== "queued") return false;
      row.status = "encoding";
      return true;
    },
    async setProgress(id, progress) {
      const row = rows.get(id);
      if (row) row.progress = progress;
    },
    async markReady(id, result) {
      const row = rows.get(id);
      if (row) Object.assign(row, result, { status: "ready", progress: 1 });
    },
    async markFailed(id, failure) {
      const row = rows.get(id);
      if (row) Object.assign(row, { status: "failed", failure });
    },
    async requeueInterrupted() {
      let count = 0;
      for (const row of rows.values()) {
        if (row.status === "encoding") {
          row.status = "queued";
          count += 1;
        }
      }
      return count;
    },
    async deleteOwned(id, userId) {
      const row = rows.get(id);
      if (!row || row.createdBy !== userId) return false;
      rows.delete(id);
      return true;
    },
    async countUnfinishedBy(userId) {
      return [...rows.values()].filter(
        (row) =>
          row.createdBy === userId &&
          (row.status === "queued" || row.status === "encoding"),
      ).length;
    },
    async totalStoredBytes() {
      return [...rows.values()].reduce(
        (sum, row) => sum + (row.sizeBytes ?? 0),
        0,
      );
    },
    async listIds() {
      return new Set(rows.keys());
    },
    async listPublic({ createdBy }) {
      return [...rows.values()]
        .filter((row) => !createdBy || row.createdBy === createdBy)
        .map((row) => ({
          ...row,
          canEditClip: true,
          sharedBy: "Viewer",
          kind: "movie",
          title: "Film",
          productionYear: null,
          seriesTitle: null,
          seasonNumber: null,
          episodeNumber: null,
          watchItemId: row.itemId,
        }));
    },
    async setVisibility(id, makerId, visibility) {
      const row = rows.get(id);
      if (!row || row.createdBy !== makerId) return false;
      row.visibility = visibility;
      return true;
    },
    async deleteAny(id) {
      return rows.delete(id);
    },
    async setExpiry(id, expiresAt) {
      const row = rows.get(id);
      if (!row) return false;
      row.expiresAt = expiresAt;
      return true;
    },
    async deleteExpired() {
      const now = Date.now();
      const ids = [...rows.values()]
        .filter(
          (row) => row.expiresAt !== null && row.expiresAt.getTime() <= now,
        )
        .map((row) => row.id);
      ids.forEach((id) => rows.delete(id));
      return ids;
    },
  };
}

const releases: string[] = [];
function mediaInputs(
  overrides: Partial<PlaybackMediaInputs> = {},
): PlaybackMediaInputs {
  return {
    sourcePathOf: () => "/media/Film.mkv",
    openPicture: async () => ({
      path: "/media/Film.mkv",
      toneMap: false,
      isSource: true,
      release: async () => {
        releases.push("picture");
      },
    }),
    openSound: async () => ({
      path: "/media/Film.mkv",
      streamSpecifier: "1",
      sharesPictureInput: true,
      release: async () => {
        releases.push("sound");
      },
    }),
    loadSubtitleWebVtt: async () =>
      Buffer.from("WEBVTT\n\n00:00:11.000 --> 00:00:12.000\nMerhaba\n"),
    ...overrides,
  };
}

/** Stands in for FFmpeg: writes whatever the last argument names. */
const writingRunner: NonNullable<ClipServiceOptions["runner"]> = async (
  _ffmpeg,
  args,
  options,
) => {
  options.onStdout?.("out_time_us=1000000\n");
  writeFileSync(args.at(-1)!, "clip-bytes");
};

let storageDir: string;
let repository: ReturnType<typeof memoryRepository>;

function service(overrides: Partial<ClipServiceOptions> = {}) {
  return createClipService({
    repository,
    catalogue: {
      getFileById: async (id) =>
        id === FILE
          ? ({
              id: FILE,
              itemId: ITEM,
              relativePath: "Film.mkv",
              sizeBytes: "1",
              mtimeMs: "1",
              durationMs: "7200000",
              missingSince: null,
            } as never)
          : null,
      canUserAccessItem: async (userId) => userId === VIEWER,
    },
    sessions: {
      get: async (id) =>
        id === SESSION
          ? ({
              id: SESSION,
              userId: VIEWER,
              itemId: ITEM,
              mediaFileId: FILE,
              status: "ended",
            } as never)
          : null,
    },
    mediaInputs: mediaInputs(),
    storageDir,
    freeBytes: async () => 500 * 1024 ** 3,
    runner: writingRunner,
    log: () => undefined,
    ...overrides,
  });
}

const request = {
  visibility: "public" as const,
  userId: VIEWER,
  sessionId: SESSION,
  startMs: 10_000,
  endMs: 40_000,
  caption: null,
  audioStreamIndex: null,
  subtitleStreamIndex: null,
  lifetime: null,
  isAdministrator: false,
};

async function settle(predicate: () => boolean) {
  await vi.waitFor(() => {
    if (!predicate()) throw new Error("not yet");
  });
}

beforeEach(() => {
  storageDir = mkdtempSync(path.join(tmpdir(), "seyirlik-clips-"));
  repository = memoryRepository();
  releases.length = 0;
});

afterEach(() => {
  rmSync(storageDir, { recursive: true, force: true });
});

describe("cutting a clip", () => {
  it("is refused for a session that is not the viewer's, or a title they lost", async () => {
    const clips = service();
    await expect(
      clips.request({ ...request, userId: STRANGER }),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      clips.request({ ...request, sessionId: FILE }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(repository.rows.size).toBe(0);
  });

  it("holds a clip to two minutes and to the title", async () => {
    const clips = service();
    await expect(
      clips.request({ ...request, endMs: request.startMs + 120_001 }),
    ).rejects.toMatchObject({ statusCode: 422 });
    await expect(
      clips.request({ ...request, startMs: 7_200_000, endMs: 7_210_000 }),
    ).rejects.toMatchObject({ statusCode: 422 });
    await expect(
      clips.request({ ...request, endMs: request.startMs + 500 }),
    ).rejects.toMatchObject({ statusCode: 422 });

    // An end a little past the last frame is pulled back to it.
    const clip = await clips.request({
      ...request,
      startMs: 7_150_000,
      endMs: 7_205_000,
    });
    expect(clip.endMs).toBe(7_200_000);
    expect(clip.titleDurationMs).toBe(7_200_000);
  });

  it("keeps a caption to one printable line", async () => {
    const clips = service();
    const clip = await clips.request({
      ...request,
      caption: "  Şu sahne\n\tefsane  ",
    });
    expect(clip.caption).toBe("Şu sahne efsane");
    await expect(
      clips.request({ ...request, caption: "x".repeat(141) }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("gives everyone's link a week, and only an administrator longer", async () => {
    const clips = service();
    const week = await clips.request(request);
    const days = (week.expiresAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);
    await expect(
      clips.request({ ...request, lifetime: "never" }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      clips.request({ ...request, lifetime: "30d" }),
    ).rejects.toMatchObject({ statusCode: 403 });

    const forGood = await clips.request({
      ...request,
      lifetime: "never",
      isAdministrator: true,
    });
    expect(forGood.expiresAt).toBeNull();
  });

  it("lets one person queue only a couple at a time", async () => {
    const clips = service();
    await clips.request(request);
    await clips.request(request);
    await expect(clips.request(request)).rejects.toMatchObject({
      statusCode: 429,
    });
  });

  it("never spends the site's disk reserve", async () => {
    const clips = service({ freeBytes: async () => 30 * 1024 ** 3 });
    await expect(clips.request(request)).rejects.toMatchObject({
      statusCode: 507,
    });
  });
});

describe("encoding clips", () => {
  it("encodes a queued clip into place, with its subtitles burned in", async () => {
    const seen: string[][] = [];
    const clips = service({
      runner: async (ffmpeg, args, options) => {
        seen.push([...args]);
        if (options.cwd && args.join(" ").includes("subtitles=")) {
          seen.push([readFileSync(path.join(options.cwd, "clip.ass"), "utf8")]);
        }
        return writingRunner(ffmpeg, args, options);
      },
    });
    await clips.start();
    const clip = await clips.request({ ...request, subtitleStreamIndex: 4 });
    await settle(() => repository.rows.get(clip.id)?.status === "ready");

    expect(repository.rows.get(clip.id)).toMatchObject({
      status: "ready",
      sizeBytes: "clip-bytes".length,
    });
    expect(readFileSync(clips.filesOf(clip.id).video, "utf8")).toBe(
      "clip-bytes",
    );
    expect(existsSync(clips.filesOf(clip.id).poster)).toBe(true);
    await clips.stop();
    // Only the finished files are left; the work folder is gone.
    expect(readdirSync(storageDir).sort()).toEqual(
      [`${clip.id}.jpg`, `${clip.id}.mp4`].sort(),
    );
    expect(seen[1]?.[0]).toContain("Dialogue: 1,0:00:01.00,0:00:02.00");
    expect(seen[1]?.[0]?.match(/}Merhaba/g)).toHaveLength(2);
    expect(releases.sort()).toEqual(["picture", "sound"]);
  });

  it("says why a clip did not come out, and leaves no files", async () => {
    const clips = service({
      runner: async () => {
        throw new Error("Clip encode failed.");
      },
    });
    await clips.start();
    const clip = await clips.request(request);
    await settle(() => repository.rows.get(clip.id)?.status === "failed");
    expect(repository.rows.get(clip.id)?.failure).toBe("encode-failed");
    expect(readdirSync(storageDir)).toEqual([]);
    await clips.stop();
  });

  it("fails a clip whose title can no longer be read", async () => {
    const clips = service({
      mediaInputs: mediaInputs({ openPicture: async () => null }),
    });
    await clips.start();
    const clip = await clips.request(request);
    await settle(() => repository.rows.get(clip.id)?.status === "failed");
    expect(repository.rows.get(clip.id)?.failure).toBe("source-unavailable");
    await clips.stop();
  });

  it("stops encoding a clip its maker deletes, and removes it", async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const clips = service({
      runner: (_ffmpeg, _args, options) =>
        new Promise((_resolve, reject) => {
          started();
          options.signal?.addEventListener("abort", () =>
            reject(new Error("stopped")),
          );
        }),
    });
    await clips.start();
    const clip = await clips.request(request);
    await running;

    expect(await clips.remove(clip.id, STRANGER)).toBe(false);
    expect(await clips.remove(clip.id, VIEWER)).toBe(true);
    expect(repository.rows.has(clip.id)).toBe(false);
    await clips.stop();
    expect(readdirSync(storageDir)).toEqual([]);
  });

  it("lets an administrator remove any clip, restart its link, and see the space", async () => {
    const clips = service();
    const made = await clips.request(request);
    writeFileSync(clips.filesOf(made.id).video, "clip");
    expect(await clips.setLifetime(made.id, "never", VIEWER)).toBe(true);
    expect(repository.rows.get(made.id)?.expiresAt).toBeNull();
    expect(await clips.setLifetime(made.id, "30d", VIEWER)).toBe(true);
    const days =
      (repository.rows.get(made.id)!.expiresAt!.getTime() - Date.now()) /
      86_400_000;
    expect(days).toBeGreaterThan(29.99);
    expect((await clips.storage(VIEWER)).capBytes).toBeGreaterThan(0);

    expect(await clips.removeAny(made.id, VIEWER)).toBe(true);
    expect(repository.rows.has(made.id)).toBe(false);
    expect(existsSync(clips.filesOf(made.id).video)).toBe(false);
    expect(await clips.removeAny(made.id, VIEWER)).toBe(false);
    expect(await clips.setLifetime(made.id, "7d", VIEWER)).toBe(false);
  });

  it("removes a clip whose link ran out, files and all", async () => {
    const ran = await repository.create({
      ...request,
      id: "77777777-7777-4777-8777-777777777777",
      createdBy: VIEWER,
      itemId: ITEM,
      mediaFileId: FILE,
      titleDurationMs: null,
      expiresAt: new Date(Date.now() - 1_000),
    });
    repository.rows.get(ran.id)!.status = "ready";
    const clips = service();
    writeFileSync(clips.filesOf(ran.id).video, "old");
    await clips.start();
    expect(repository.rows.has(ran.id)).toBe(false);
    expect(existsSync(clips.filesOf(ran.id).video)).toBe(false);
    await clips.stop();
  });

  it("picks up what a restart interrupted, and sweeps what a crash left", async () => {
    const interrupted = await repository.create({
      ...request,
      id: "55555555-5555-4555-8555-555555555555",
      createdBy: VIEWER,
      itemId: ITEM,
      mediaFileId: FILE,
      titleDurationMs: null,
      expiresAt: null,
    });
    repository.rows.get(interrupted.id)!.status = "encoding";
    const orphan = "66666666-6666-4666-8666-666666666666";
    writeFileSync(path.join(storageDir, `${orphan}.mp4`), "old");
    writeFileSync(path.join(storageDir, "notes.txt"), "kept");

    const clips = service();
    await clips.start();
    await settle(() => repository.rows.get(interrupted.id)?.status === "ready");
    expect(existsSync(path.join(storageDir, `${orphan}.mp4`))).toBe(false);
    expect(existsSync(path.join(storageDir, "notes.txt"))).toBe(true);
    await clips.stop();
  });
});
