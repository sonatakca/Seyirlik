import { OWN_API_V1_BASE_PATH, OwnApiError } from "../ownApiHandler";
import type {
  RouteDefinition,
  RouteContext,
  RouteSessionResolver,
} from "../api/router";
import { serveFile } from "../api/fileDelivery";
import { sendCreated, sendData, sendNoContent } from "../api/envelope";
import {
  asObjectBody,
  optionalBodyInteger,
  requireBodyInteger,
  requireBodyString,
  requireUuid,
  validationError,
} from "../api/validation";
import type { ClipRepository, PublicClipRow } from "./clipRepository";
import {
  CLIP_CAPTION_MAX,
  CLIP_LIFETIMES,
  type ClipLifetime,
  type ClipService,
} from "./clipService";

/** A day of milliseconds times two: comfortably past the longest title. */
const MAX_TIME_MS = 2 * 86_400_000;
// Downloaded subtitles are numbered from 10,000, past every embedded stream;
// the same ceiling as playback.
const MAX_STREAM_INDEX = 100_000;

// Even shared clips can be made private later. Recheck every request.
const CLIP_MEDIA_CACHE = "private, no-store";

function clipNotFound(): OwnApiError {
  return new OwnApiError("CLIP_NOT_FOUND", "The clip could not be found.", 404);
}

export function clipVideoPath(clipId: string): string {
  return `${OWN_API_V1_BASE_PATH}/share/clips/${clipId}/video.mp4`;
}

export function clipPosterPath(clipId: string): string {
  return `${OWN_API_V1_BASE_PATH}/share/clips/${clipId}/poster.jpg`;
}

/** `1-04-44`, safe in every file system's names. */
function fileTimestamp(ms: number): string {
  const total = Math.floor(ms / 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${Math.floor(total / 3600)}-${pad(Math.floor((total % 3600) / 60))}-${pad(total % 60)}`;
}

/** The name a downloaded clip is saved under: the title and where it starts. */
export function clipFileName(clip: PublicClipRow): string {
  const episode =
    clip.seasonNumber !== null && clip.episodeNumber !== null
      ? ` S${String(clip.seasonNumber).padStart(2, "0")}E${String(clip.episodeNumber).padStart(2, "0")}`
      : "";
  const title = `${clip.seriesTitle ?? clip.title}${episode}`
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${title || "Seyirlik"} ${fileTimestamp(clip.startMs)}.mp4`;
}

/** RFC 6266: an ASCII fallback, and the real name in UTF-8. */
function attachmentDisposition(fileName: string): string {
  const ascii = fileName
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/["\\]/g, "");
  return `attachment; filename="${ascii || "clip.mp4"}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/**
 * What a clip's page shows. The same shape for the public link and for its
 * maker, so the page has one thing to read.
 */
export function toClipDto(clip: PublicClipRow, viewerId?: string) {
  const ready = clip.status === "ready";
  return {
    id: clip.id,
    visibility: clip.visibility,
    canEditClip: clip.canEditClip,
    isMine: clip.createdBy === viewerId,
    status: clip.status,
    progress: ready ? 1 : clip.progress,
    failure: clip.status === "failed" ? clip.failure : null,
    startMs: clip.startMs,
    endMs: clip.endMs,
    durationMs: clip.endMs - clip.startMs,
    titleDurationMs: clip.titleDurationMs,
    caption: clip.caption,
    sharedBy: clip.sharedBy,
    createdAt: clip.createdAt.toISOString(),
    expiresAt: clip.expiresAt?.toISOString() ?? null,
    title: {
      itemId: clip.watchItemId,
      kind: clip.kind,
      name: clip.title,
      seriesName: clip.seriesTitle,
      seasonNumber: clip.seasonNumber,
      episodeNumber: clip.episodeNumber,
      year: clip.productionYear,
    },
    video: ready
      ? {
          path: clipVideoPath(clip.id),
          downloadPath: `${clipVideoPath(clip.id)}?download=1`,
          width: clip.width,
          height: clip.height,
          sizeBytes: clip.sizeBytes,
          type: "video/mp4",
        }
      : null,
    poster: ready ? { path: clipPosterPath(clip.id) } : null,
  };
}

export type ClipDto = ReturnType<typeof toClipDto>;

/** Public links accept anonymous viewers. Private clips require the maker
 * or the site owner, including on the poster and every video range request. */
export function createClipRoutes(
  service: ClipService,
  repository: Pick<
    ClipRepository,
    "getPublic" | "listPublic" | "setVisibility"
  >,
  resolveSession: RouteSessionResolver,
): RouteDefinition[] {
  function visibilityOf(value: unknown) {
    if (value === "public" || value === "unlisted" || value === "private")
      return value;
    throw validationError("visibility is invalid.");
  }

  const lifetimeOf = (value: unknown): ClipLifetime => {
    if (!CLIP_LIFETIMES.includes(value as ClipLifetime)) {
      throw validationError("lifetime is invalid.");
    }
    return value as ClipLifetime;
  };

  async function editableVideo(context: RouteContext) {
    const id = requireUuid(context.params.clipId, "clipId");
    const clip = await repository.getPublic(
      id,
      context.requirePrincipal().userId,
    );
    if (!clip?.canEditClip || clip.status !== "ready") throw clipNotFound();
    return clip;
  }

  async function sharedClip(context: RouteContext) {
    context.response.setHeader("Cache-Control", CLIP_MEDIA_CACHE);
    const id = requireUuid(context.params.clipId, "clipId");
    const viewer = await resolveSession(context.request);
    const clip = await repository.getPublic(id, viewer?.userId);
    if (!clip) throw clipNotFound();
    return { clip, viewerId: viewer?.userId };
  }

  async function readyClip(context: RouteContext) {
    const { clip } = await sharedClip(context);
    if (clip.status !== "ready") throw clipNotFound();
    return clip;
  }

  return [
    {
      method: "POST",
      path: "/clips",
      access: "authenticated",
      handle: async (context) => {
        const principal = context.requirePrincipal();
        const body = asObjectBody(await context.readJson(16 * 1024), [
          "sessionId",
          "startMs",
          "endMs",
          "caption",
          "audioStreamIndex",
          "subtitleStreamIndex",
          "lifetime",
          "visibility",
        ]);
        const sessionId = requireUuid(
          requireBodyString(body, "sessionId", { maxLength: 64 }),
          "sessionId",
        );
        const startMs = requireBodyInteger(body, "startMs", {
          min: 0,
          max: MAX_TIME_MS,
        });
        const endMs = requireBodyInteger(body, "endMs", {
          min: 1,
          max: MAX_TIME_MS,
        });
        const rawCaption = body.caption;
        if (
          rawCaption !== undefined &&
          rawCaption !== null &&
          (typeof rawCaption !== "string" ||
            rawCaption.length > CLIP_CAPTION_MAX * 4)
        ) {
          throw validationError("caption is invalid.");
        }

        const rawLifetime = body.lifetime;
        if (
          rawLifetime !== undefined &&
          rawLifetime !== null &&
          !CLIP_LIFETIMES.includes(rawLifetime as ClipLifetime)
        ) {
          throw validationError("lifetime is invalid.");
        }
        const streamIndex = (field: string) =>
          body[field] === null
            ? null
            : (optionalBodyInteger(body, field, {
                min: 0,
                max: MAX_STREAM_INDEX,
              }) ?? null);

        const clip = await service.request({
          userId: principal.userId,
          visibility:
            body.visibility === undefined
              ? "unlisted"
              : visibilityOf(body.visibility),
          sessionId,
          startMs,
          endMs,
          caption: typeof rawCaption === "string" ? rawCaption : null,
          audioStreamIndex: streamIndex("audioStreamIndex"),
          subtitleStreamIndex: streamIndex("subtitleStreamIndex"),
          lifetime: (rawLifetime as ClipLifetime | undefined) ?? null,
          isAdministrator: principal.isAdministrator,
        });
        const created = await repository.getPublic(clip.id, principal.userId);
        if (!created) throw clipNotFound();
        sendCreated(
          context.response,
          context.requestId,
          toClipDto(created, principal.userId),
          `${OWN_API_V1_BASE_PATH}/clips/${clip.id}`,
        );
      },
    },

    {
      // The maker's own clips, so a lost link can be found again.
      method: "GET",
      path: "/clips",
      access: "authenticated",
      handle: async (context) => {
        const principal = context.requirePrincipal();
        const clips = await repository.listPublic(
          context.url.searchParams.get("scope") === "public"
            ? { viewerId: principal.userId, publicOnly: true }
            : { createdBy: principal.userId },
        );
        context.response.setHeader("Cache-Control", "private, no-store");
        sendData(
          context.response,
          context.requestId,
          clips.map((clip) => toClipDto(clip, principal.userId)),
        );
      },
    },

    {
      // Everyone's clips, and what they hold against the storage cap.
      method: "GET",
      path: "/admin/clips",
      access: "admin",
      handle: async (context) => {
        const viewerId = context.requirePrincipal().userId;
        const [clips, storage] = await Promise.all([
          repository.listPublic({ viewerId }),
          service.storage(viewerId),
        ]);
        context.response.setHeader("Cache-Control", "private, no-store");
        sendData(context.response, context.requestId, {
          clips: clips.map((clip) => toClipDto(clip, viewerId)),
          storage,
        });
      },
    },

    {
      // Restarts a clip's link for 7 days, 30 days, or for good.
      method: "PATCH",
      path: "/admin/clips/:clipId",
      access: "admin",
      handle: async (context) => {
        const clipId = requireUuid(context.params.clipId, "clipId");
        const body = asObjectBody(await context.readJson(1024), ["lifetime"]);
        const viewerId = context.requirePrincipal().userId;
        const changed = await service.setLifetime(
          clipId,
          lifetimeOf(body.lifetime),
          viewerId,
        );
        const clip = changed
          ? await repository.getPublic(clipId, viewerId)
          : null;
        if (!clip) throw clipNotFound();
        sendData(
          context.response,
          context.requestId,
          toClipDto(clip, viewerId),
        );
      },
    },

    {
      method: "DELETE",
      path: "/admin/clips/:clipId",
      access: "admin",
      handle: async (context) => {
        const removed = await service.removeAny(
          requireUuid(context.params.clipId, "clipId"),
          context.requirePrincipal().userId,
        );
        if (!removed) throw clipNotFound();
        sendNoContent(context.response);
      },
    },

    {
      method: "GET",
      path: "/clips/:clipId/frames",
      access: "authenticated",
      handle: async (context) => {
        const clip = await editableVideo(context);
        context.response.setHeader("Cache-Control", "private, no-store");
        sendData(
          context.response,
          context.requestId,
          await service.frameTimes(clip.id),
        );
      },
    },
    {
      method: "PUT",
      path: "/clips/:clipId/poster",
      access: "authenticated",
      handle: async (context) => {
        const clip = await editableVideo(context);
        const body = asObjectBody(await context.readJson(1024), ["frame"]);
        const frame = requireBodyInteger(body, "frame", {
          min: 0,
          max: 100000,
        });
        await service.setPoster(clip.id, frame);
        sendNoContent(context.response);
      },
    },

    {
      method: "PATCH",
      path: "/clips/:clipId",
      access: "authenticated",
      handle: async (context) => {
        const id = requireUuid(context.params.clipId, "clipId");
        const { userId } = context.requirePrincipal();
        const { visibility } = asObjectBody(await context.readJson(1024), [
          "visibility",
        ]);

        if (
          !(await repository.setVisibility(
            id,
            userId,
            visibilityOf(visibility),
          ))
        )
          throw clipNotFound();
        const clip = await repository.getPublic(id, userId);
        if (!clip) throw clipNotFound();
        context.response.setHeader("Cache-Control", "private, no-store");
        sendData(context.response, context.requestId, toClipDto(clip, userId));
      },
    },

    {
      // The maker's view: the same as the link's, and it says the clip is theirs.
      method: "GET",
      path: "/clips/:clipId",
      access: "authenticated",
      handle: async (context) => {
        const principal = context.requirePrincipal();
        const clip = await repository.getPublic(
          requireUuid(context.params.clipId, "clipId"),
          principal.userId,
        );
        if (!clip || clip.createdBy !== principal.userId) throw clipNotFound();
        context.response.setHeader("Cache-Control", "private, no-store");
        sendData(
          context.response,
          context.requestId,
          toClipDto(clip, principal.userId),
        );
      },
    },

    {
      method: "DELETE",
      path: "/clips/:clipId",
      access: "authenticated",
      handle: async (context) => {
        const principal = context.requirePrincipal();
        const removed = await service.remove(
          requireUuid(context.params.clipId, "clipId"),
          principal.userId,
        );
        if (!removed) throw clipNotFound();
        sendNoContent(context.response);
      },
    },

    {
      method: "GET",
      path: "/share/clips/:clipId",
      access: "public",
      handle: async (context) => {
        const { clip, viewerId } = await sharedClip(context);
        sendData(
          context.response,
          context.requestId,
          toClipDto(clip, viewerId),
        );
      },
    },

    {
      method: "GET",
      path: "/share/clips/:clipId/video.mp4",
      access: "public",
      skipCsrf: true,
      handle: async (context) => {
        const clip = await readyClip(context);
        if (context.url.searchParams.get("download") === "1") {
          context.response.setHeader(
            "Content-Disposition",
            attachmentDisposition(clipFileName(clip)),
          );
        }
        await serveFile(
          context.response,
          service.filesOf(clip.id).video,
          context.request.headers.range,
          context.method === "HEAD",
          CLIP_MEDIA_CACHE,
        );
      },
    },

    {
      method: "GET",
      path: "/share/clips/:clipId/poster.jpg",
      access: "public",
      skipCsrf: true,
      handle: async (context) => {
        const clip = await readyClip(context);
        await serveFile(
          context.response,
          service.filesOf(clip.id).poster,
          undefined,
          context.method === "HEAD",
          CLIP_MEDIA_CACHE,
        );
      },
    },
  ];
}
