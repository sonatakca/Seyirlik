import { describe, expect, it } from "vitest";
import type { RouteContext, RouteDefinition } from "../api/router";
import type { PublicClipRow } from "./clipRepository";
import type { ClipLifetime, ClipRequest, ClipService } from "./clipService";
import { createClipRoutes } from "./clipRoutes";

const SESSION = "11111111-1111-4111-8111-111111111111";
const CLIP = "22222222-2222-4222-8222-222222222222";

type Outcome = {
  body: unknown;
  error?: { code?: string; statusCode?: number; message: string };
};

function setup(rows: PublicClipRow[] = [], viewerId?: string) {
  const received: ClipRequest[] = [];
  const lifetimes: Array<[string, ClipLifetime]> = [];
  const listed: Array<{ createdBy?: string }> = [];
  const posters: number[] = [];
  const service = {
    frameTimes: async () => [0, 0.04],
    setPoster: async (_id: string, frame: number) => {
      posters.push(frame);
    },
    request: async (input: ClipRequest) => {
      received.push(input);
      throw new Error("stop");
    },
    setLifetime: async (clipId: string, lifetime: ClipLifetime) => {
      lifetimes.push([clipId, lifetime]);
      return rows.some((row) => row.id === clipId);
    },
    removeAny: async (clipId: string) => rows.some((row) => row.id === clipId),
    storage: async () => ({ usedBytes: 5, capBytes: 10 }),
  } as unknown as ClipService;
  const routes = createClipRoutes(
    service,
    {
      setVisibility: async (id, makerId, visibility) => {
        const clip = rows.find(
          (row) => row.id === id && row.createdBy === makerId,
        );
        if (!clip) return false;
        clip.visibility = visibility;
        return true;
      },
      getPublic: async (id, viewer) =>
        rows.find(
          (row) =>
            row.id === id &&
            (row.visibility !== "private" || row.createdBy === viewer),
        ) ?? null,
      listPublic: async (filter) => {
        listed.push(filter);
        return rows.filter(
          (row) => !filter.createdBy || row.createdBy === filter.createdBy,
        );
      },
    },
    async () =>
      viewerId
        ? {
            userId: viewerId,
            username: "test",
            displayName: "Test",
            isAdministrator: true,
            sessionId: SESSION,
            sessionTokenHash: Buffer.alloc(32),
          }
        : null,
  );

  async function call(
    method: string,
    path: string,
    options: {
      query?: string;
      body?: unknown;
      params?: Record<string, string>;
      isAdministrator?: boolean;
    } = {},
  ): Promise<Outcome> {
    const route = routes.find(
      (entry) => entry.method === method && entry.path === path,
    ) as RouteDefinition;
    let body: unknown = null;
    const context = {
      request: { headers: {} },
      response: {
        setHeader: () => undefined,
        end: (chunk?: string) => {
          body = chunk ? JSON.parse(chunk) : null;
        },
        statusCode: 200,
      },
      requestId: "req",
      url: new URL(`http://localhost/ownAPI/v1${path}${options.query ?? ""}`),
      params: options.params ?? {},
      method,
      requirePrincipal: () => ({
        userId: "maker",
        isAdministrator: options.isAdministrator ?? false,
      }),
      readJson: async () => options.body,
    } as unknown as RouteContext;
    try {
      await route.handle(context);
      return { body };
    } catch (error) {
      return { body, error: error as Outcome["error"] };
    }
  }

  return { posters, call, received, lifetimes, listed, routes };
}

function row(id: string, createdBy: string): PublicClipRow {
  return {
    id,
    createdBy,
    canEditClip: true,
    visibility: "public",
    itemId: "item",
    mediaFileId: null,
    startMs: 0,
    endMs: 10_000,
    titleDurationMs: null,
    caption: null,
    audioStreamIndex: null,
    subtitleStreamIndex: null,
    status: "ready",
    progress: 1,
    failure: null,
    width: 1920,
    height: 1080,
    sizeBytes: 5,
    createdAt: new Date(0),
    readyAt: new Date(0),
    expiresAt: null,
    sharedBy: createdBy,
    kind: "movie",
    title: "Film",
    productionYear: null,
    seriesTitle: null,
    seasonNumber: null,
    episodeNumber: null,
    watchItemId: "item",
  };
}

describe("POST /clips", () => {
  it("accepts a downloaded subtitle, numbered past the embedded streams", async () => {
    const { call, received } = setup();
    await call("POST", "/clips", {
      body: {
        sessionId: SESSION,
        startMs: 0,
        endMs: 10_000,
        subtitleStreamIndex: 10_000,
      },
    });
    expect(received[0]?.subtitleStreamIndex).toBe(10_000);
  });

  it("passes the lifetime and who is asking on to the service", async () => {
    const { call, received } = setup();
    await call("POST", "/clips", {
      body: {
        sessionId: SESSION,
        startMs: 0,
        endMs: 10_000,
        lifetime: "never",
      },
      isAdministrator: true,
    });
    expect(received[0]).toMatchObject({
      lifetime: "never",
      isAdministrator: true,
    });
  });

  it("refuses a lifetime it does not know", async () => {
    const { call, received } = setup();
    const { error } = await call("POST", "/clips", {
      body: { sessionId: SESSION, startMs: 0, endMs: 10_000, lifetime: "1y" },
    });
    expect(error).toMatchObject({ code: "VALIDATION_FAILED", statusCode: 422 });
    expect(received).toHaveLength(0);
  });
});

describe("clip lists", () => {
  it("lists only the asker's own clips", async () => {
    const { call, listed } = setup([row(CLIP, "maker"), row(SESSION, "other")]);
    const { body } = await call("GET", "/clips");
    expect(listed).toEqual([{ createdBy: "maker" }]);
    expect((body as { data: Array<{ id: string }> }).data).toEqual([
      expect.objectContaining({ id: CLIP, sharedBy: "maker" }),
    ]);
  });

  it("gives administrators everyone's clips and the storage they hold", async () => {
    const { call, routes } = setup([row(CLIP, "maker"), row(SESSION, "other")]);
    const { body } = await call("GET", "/admin/clips");
    const data = (body as { data: { clips: unknown[]; storage: unknown } })
      .data;
    expect(data.clips).toHaveLength(2);
    expect(data.storage).toEqual({ usedBytes: 5, capBytes: 10 });
    expect(
      routes
        .filter((route) => route.path.startsWith("/admin/"))
        .map((route) => route.access),
    ).toEqual(["admin", "admin", "admin"]);
  });
});

describe("an administrator's changes", () => {
  it("restarts a clip's link for the lifetime chosen", async () => {
    const { call, lifetimes } = setup([row(CLIP, "maker")]);
    const { body, error } = await call("PATCH", "/admin/clips/:clipId", {
      params: { clipId: CLIP },
      body: { lifetime: "30d" },
    });
    expect(error).toBeUndefined();
    expect(lifetimes).toEqual([[CLIP, "30d"]]);
    expect((body as { data: { id: string } }).data.id).toBe(CLIP);
  });

  it("refuses an unknown lifetime and a clip that is not there", async () => {
    const { call, lifetimes } = setup([row(CLIP, "maker")]);
    expect(
      (
        await call("PATCH", "/admin/clips/:clipId", {
          params: { clipId: CLIP },
          body: { lifetime: "forever" },
        })
      ).error,
    ).toMatchObject({ statusCode: 422 });
    expect(lifetimes).toHaveLength(0);
    expect(
      (
        await call("DELETE", "/admin/clips/:clipId", {
          params: { clipId: SESSION },
        })
      ).error,
    ).toMatchObject({ statusCode: 404 });
  });
});

describe("shared clip privacy", () => {
  const hidden = { ...row(CLIP, "maker"), visibility: "private" as const };
  it.each([
    "/share/clips/:clipId",
    "/share/clips/:clipId/video.mp4",
    "/share/clips/:clipId/poster.jpg",
  ])("returns the same 404 as a missing clip at %s", async (path) => {
    for (const viewer of [undefined, "other-admin"]) {
      const { call } = setup([hidden], viewer);
      const result = await call("GET", path, { params: { clipId: CLIP } });
      expect(result.error).toMatchObject({
        statusCode: 404,
        code: "CLIP_NOT_FOUND",
      });
    }
  });
  it("resolves the maker's session on a shared URL", async () => {
    const { call } = setup([hidden], "maker");
    expect(
      (await call("GET", "/share/clips/:clipId", { params: { clipId: CLIP } }))
        .body,
    ).toMatchObject({ data: { visibility: "private" as const } });
  });
});

describe("changing clip privacy", () => {
  it("creates private clips from the start and rejects ambiguous values", async () => {
    const { call, received } = setup();
    const body = {
      sessionId: SESSION,
      startMs: 0,
      endMs: 1000,
      visibility: "private",
    };
    await call("POST", "/clips", { body });
    expect(received[0]?.visibility).toBe("private");
    for (const visibility of ["true", null, 1]) {
      expect(
        (await call("POST", "/clips", { body: { ...body, visibility } })).error
          ?.statusCode,
      ).toBe(422);
    }
    expect(received).toHaveLength(1);
  });
  it("lets the maker toggle access and restores the existing link", async () => {
    const { call } = setup([row(CLIP, "maker"), row(SESSION, "other")]);
    const update = (clipId: string, visibility: unknown) =>
      call("PATCH", "/clips/:clipId", {
        params: { clipId },
        body: { visibility },
        isAdministrator: true,
      });
    const read = () =>
      call("GET", "/share/clips/:clipId", { params: { clipId: CLIP } });
    expect((await update(SESSION, "private")).error?.statusCode).toBe(404);
    expect((await update(CLIP, "false")).error?.statusCode).toBe(422);
    expect((await update(CLIP, "private")).body).toMatchObject({
      data: { visibility: "private", isMine: true },
    });
    expect((await read()).error?.statusCode).toBe(404);
    await update(CLIP, "unlisted");
    expect((await read()).body).toMatchObject({
      data: { visibility: "unlisted", isMine: false },
    });
  });
});

it("requires sign-in to browse public clips", async () => {
  const { routes, call, listed } = setup();
  expect(
    routes.find((r) => r.path === "/clips" && r.method === "GET")?.access,
  ).toBe("authenticated");
  await call("GET", "/clips", { query: "?scope=public" });
  expect(listed).toEqual([{ viewerId: "maker", publicOnly: true }]);
});

describe("clip thumbnails", () => {
  const params = { clipId: CLIP };
  it("blocks other administrators from reading frames or saving a poster", async () => {
    const { call, posters } = setup([
      { ...row(CLIP, "other"), canEditClip: false },
    ]);
    const options = { params, isAdministrator: true, body: { frame: 1 } };
    expect(
      (await call("GET", "/clips/:clipId/frames", options)).error?.statusCode,
    ).toBe(404);
    expect(
      (await call("PUT", "/clips/:clipId/poster", options)).error?.statusCode,
    ).toBe(404);
    expect(posters).toEqual([]);
  });
  it.each(["maker", "other"])(
    "allows an authorized editor to select a frame for %s",
    async (creator) => {
      const { call, posters } = setup([row(CLIP, creator)]);
      expect(
        (await call("GET", "/clips/:clipId/frames", { params })).body,
      ).toMatchObject({ data: [0, 0.04] });
      const save = (frame: number) =>
        call("PUT", "/clips/:clipId/poster", { params, body: { frame } });
      for (const invalid of [-1, 0.5, 100001])
        expect((await save(invalid)).error?.statusCode).toBe(422);
      expect((await save(1)).error).toBeUndefined();
      expect(posters).toEqual([1]);
    },
  );
});
