import { ownApiClient, ownApiUrl } from "../api/ownApi/client";

/** The longest scene a clip may hold, and the shortest; the server holds the same. */
export const MAX_CLIP_SECONDS = 120;
export const MIN_CLIP_SECONDS = 1;
export const CLIP_CAPTION_MAX = 140;

export type ClipVisibility = "public" | "unlisted" | "private";
export type ClipStatus = "queued" | "encoding" | "ready" | "failed";
/** How long a link works; anything but a week is an administrator's choice. */
export type ClipLifetime = "7d" | "30d" | "never";
export type ClipFailure =
  | "source-unavailable"
  | "low-disk"
  | "encode-failed"
  | "removed";

/** What `/clips/:id` and `/share/clips/:id` answer: one shape for both. */
export interface ClipDto {
  visibility: ClipVisibility;
  isMine: boolean;
  canEditClip: boolean;
  id: string;
  status: ClipStatus;
  progress: number;
  failure: ClipFailure | string | null;
  startMs: number;
  endMs: number;
  durationMs: number;
  titleDurationMs: number | null;
  caption: string | null;
  sharedBy: string;
  createdAt: string;
  /** Null: the link never expires. */
  expiresAt: string | null;
  title: {
    itemId: string;
    kind: string;
    name: string;
    seriesName: string | null;
    seasonNumber: number | null;
    episodeNumber: number | null;
    year: number | null;
  };
  video: {
    path: string;
    downloadPath: string;
    width: number | null;
    height: number | null;
    sizeBytes: number | null;
    type: string;
  } | null;
  poster: { path: string } | null;
}

export interface NewClipInput {
  visibility: ClipVisibility;
  sessionId: string;
  startMs: number;
  endMs: number;
  caption: string | null;
  audioStreamIndex: number | null;
  subtitleStreamIndex: number | null;
  lifetime: ClipLifetime;
}

export function createClip(input: NewClipInput): Promise<ClipDto> {
  return ownApiClient.request<ClipDto>("/clips", {
    method: "POST",
    body: input,
  });
}

/** The maker's view, for following an encode they started. */
export function getOwnClip(clipId: string): Promise<ClipDto> {
  return ownApiClient.request<ClipDto>(`/clips/${encodeURIComponent(clipId)}`, {
    background: true,
  });
}

/** Anyone's view, by link. */
export function getSharedClip(clipId: string): Promise<ClipDto> {
  return ownApiClient.request<ClipDto>(
    `/share/clips/${encodeURIComponent(clipId)}`,
    { background: true },
  );
}

export async function deleteClip(clipId: string): Promise<void> {
  await ownApiClient.request<void>(`/clips/${encodeURIComponent(clipId)}`, {
    method: "DELETE",
  });
}

/** The signed-in person's own clips, newest first. */
export function listOwnClips(): Promise<ClipDto[]> {
  return ownApiClient.request<ClipDto[]>("/clips", { background: true });
}

export function listPublicClips(): Promise<ClipDto[]> {
  return ownApiClient.request("/clips?scope=public", { background: true });
}

export function setClipVisibility(
  clipId: string,
  visibility: ClipVisibility,
): Promise<ClipDto> {
  return ownApiClient.request(`/clips/${encodeURIComponent(clipId)}`, {
    method: "PATCH",
    body: { visibility },
  });
}

export interface ClipStorage {
  usedBytes: number;
  capBytes: number;
}

/** Everyone's clips, for an administrator. */
export function listAllClips(): Promise<{
  clips: ClipDto[];
  storage: ClipStorage;
}> {
  return ownApiClient.request("/admin/clips", { background: true });
}

/** An administrator restarts a clip's link for `lifetime`, counted from now. */
export function setClipLifetime(
  clipId: string,
  lifetime: ClipLifetime,
): Promise<ClipDto> {
  return ownApiClient.request<ClipDto>(
    `/admin/clips/${encodeURIComponent(clipId)}`,
    { method: "PATCH", body: { lifetime } },
  );
}

/** An administrator deletes anyone's clip. */
export async function deleteAnyClip(clipId: string): Promise<void> {
  await ownApiClient.request<void>(
    `/admin/clips/${encodeURIComponent(clipId)}`,
    { method: "DELETE" },
  );
}

/** The address a clip is shared at: the site's own page, never the API's. */
export function clipShareUrl(clipId: string): string {
  return `${window.location.origin}/clip/${encodeURIComponent(clipId)}`;
}

export function clipMediaUrl(path: string): string {
  return ownApiUrl(path);
}

/** "Link works until 21 December 2026", or that it never expires. */
export function clipExpiryLine(
  clip: Pick<ClipDto, "expiresAt">,
  language: string,
  t: (key: "clips.expiresOn" | "clips.neverExpires") => string,
): string {
  if (!clip.expiresAt) return t("clips.neverExpires");
  const date = new Date(clip.expiresAt).toLocaleDateString(
    language === "tr" ? "tr-TR" : "en-GB",
    { day: "numeric", month: "long", year: "numeric" },
  );
  return t("clips.expiresOn").replace("{date}", date);
}

/** "Arcane S01E07" or "Dune (2021)": what a clip is from, in one line. */
export function clipTitleLine(clip: Pick<ClipDto, "title">): string {
  const { name, seriesName, seasonNumber, episodeNumber, year } = clip.title;
  if (seriesName) {
    const code =
      seasonNumber !== null && episodeNumber !== null
        ? ` S${String(seasonNumber).padStart(2, "0")}E${String(episodeNumber).padStart(2, "0")}`
        : "";
    return `${seriesName}${code}`;
  }
  return year ? `${name} (${year})` : name;
}

export function getClipFrames(id: string): Promise<number[]> {
  return ownApiClient.request(`/clips/${encodeURIComponent(id)}/frames`, {
    background: true,
  });
}

export function saveClipPoster(id: string, frame: number): Promise<void> {
  return ownApiClient.request(`/clips/${encodeURIComponent(id)}/poster`, {
    method: "PUT",
    body: { frame },
  });
}
