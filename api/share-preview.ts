import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * The page a link-preview crawler sees for a title's address.
 *
 * WhatsApp, iMessage, Telegram and the like read a link's `og:` tags without
 * running any script, so to them every address on `www` is the same
 * `index.html` and every shared title looks like the Seyirlik home page.
 * `vercel.json` sends those crawlers — and only them — here, for title
 * addresses only; this asks the home server what the title is and answers with
 * its name, its description and its card.
 *
 * Everything degrades to the site's own preview: an address that is not a
 * title, a title without a card, or a home server that is down still gets a
 * page with the rainbow `seyirlik-preview.png`, exactly as links looked before.
 */

const SITE_ORIGIN = "https://www.seyirlik.org";
const DEFAULT_API_ORIGIN = "https://playback.seyirlik.org";
const SITE_TITLE = "Seyirlik";
const SITE_DESCRIPTION =
  "Seyirlik, film ve dizileri modern, sinematik ve kişisel bir arayüzle keşfetmek ve izlemek için geliştirilen bir medya deneyimi uygulamasıdır.";
const SITE_IMAGE = {
  url: `${SITE_ORIGIN}/seyirlik-preview.png`,
  width: 1024,
  height: 1024,
  type: "image/png",
};
/** Crawlers give up after a few seconds; a first draw can take two. */
const LOOKUP_TIMEOUT_MS = 5_000;

const TITLE_SECTIONS = new Set([
  "movies",
  "shows",
  "series",
  "season",
  "library",
  "watch",
  "read",
]);
const UUID_SEGMENT =
  /^([0-9a-f]{8})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{4})-?([0-9a-f]{12})$/i;

export interface SharePreviewCard {
  kind: string;
  title: string;
  description: string | null;
  image: { path: string; width: number; height: number; type: string } | null;
  /** A clip's own MP4, for the apps that play a link's video in place. */
  video?: { path: string; width: number; height: number; type: string } | null;
}

/**
 * The title an address is about: its last id, so a season's address
 * (`/shows/<series>/season/<season>`) names the season. Ids are written either
 * way the site has used, with or without dashes.
 */
export function titleIdFromPath(pathname: string): string | null {
  const segments = pathname.split("/").filter(Boolean);
  if (!TITLE_SECTIONS.has(segments[0] ?? "")) return null;
  for (const segment of segments.slice(1).reverse()) {
    const match = UUID_SEGMENT.exec(decodeURIComponent(segment));
    if (match) return match.slice(1).join("-").toLowerCase();
  }
  return null;
}

/** The clip a `/clip/<id>` address is about. */
export function clipIdFromPath(pathname: string): string | null {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length !== 2 || segments[0] !== "clip") return null;
  const match = UUID_SEGMENT.exec(decodeURIComponent(segments[1]));
  return match ? match.slice(1).join("-").toLowerCase() : null;
}

/** Only a path on this site; anything else is the home page. */
export function sitePath(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "/";
  const pathname = new URL(
    value.startsWith("/") ? value : `/${value}`,
    SITE_ORIGIN,
  ).pathname;
  return pathname.startsWith("//") ? "/" : pathname;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const OG_TYPES: Record<string, string> = {
  movie: "video.movie",
  series: "video.tv_show",
  season: "video.tv_show",
  episode: "video.episode",
  book: "book",
  clip: "video.other",
};

export function renderSharePreview(
  pathname: string,
  card: SharePreviewCard | null,
  apiOrigin: string,
  userAgent = "",
): string {
  const url = `${SITE_ORIGIN}${pathname}`;
  const title = card?.title || SITE_TITLE;
  const description = card ? card.description ?? "" : SITE_DESCRIPTION;
  const image = card?.image
    ? { ...card.image, url: new URL(card.image.path, apiOrigin).href }
    : SITE_IMAGE;
  const type = (card && OG_TYPES[card.kind]) || "website";
  const meta: Array<[string, string, string]> = [
    ["name", "description", description],
    ["property", "og:type", type],
    ["property", "og:locale", "tr_TR"],
    ["property", "og:site_name", "Seyirlik"],
    ["property", "og:url", url],
    ["property", "og:title", title],
    ["property", "og:description", description],
    ["property", "og:image", image.url],
    ["property", "og:image:secure_url", image.url],
    ["property", "og:image:type", image.type],
    ["property", "og:image:width", String(image.width)],
    ["property", "og:image:height", String(image.height)],
    ["property", "og:image:alt", title],
    // Give Discord the same image card as movie links, without an inline MP4.
    ...(card?.video && !/discordbot/i.test(userAgent)
      ? ((): Array<[string, string, string]> => {
          const video = new URL(card.video.path, apiOrigin).href;
          return [
            ["property", "og:video", video],
            ["property", "og:video:secure_url", video],
            ["property", "og:video:type", card.video.type],
            ["property", "og:video:width", String(card.video.width)],
            ["property", "og:video:height", String(card.video.height)],
          ];
        })()
      : []),
    ["name", "twitter:card", "summary_large_image"],
    ["name", "twitter:title", title],
    ["name", "twitter:description", description],
    ["name", "twitter:image", image.url],
  ];
  const tags = meta
    .filter(([, , content]) => content !== "")
    .map(
      ([attribute, key, content]) =>
        `    <meta ${attribute}="${key}" content="${escapeHtml(content)}" />`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="tr">
  <head>
    <meta charset="UTF-8" />
    <title>${escapeHtml(title)}</title>
    <meta name="robots" content="noindex, nofollow, noarchive" />
    <link rel="canonical" href="${escapeHtml(url)}" />
${tags}
  </head>
  <body>
    <a href="${escapeHtml(url)}">${escapeHtml(title)}</a>
  </body>
</html>
`;
}

function apiOrigin(): string {
  const configured = process.env.VITE_OWN_API_BASE_URL?.trim();
  try {
    return configured ? new URL(configured).origin : DEFAULT_API_ORIGIN;
  } catch {
    return DEFAULT_API_ORIGIN;
  }
}

function isCard(value: unknown): value is SharePreviewCard {
  if (!value || typeof value !== "object") return false;
  const card = value as Record<string, unknown>;
  const image = card.image as Record<string, unknown> | null;
  return (
    typeof card.kind === "string" &&
    typeof card.title === "string" &&
    (card.description === null || typeof card.description === "string") &&
    (image === null ||
      (typeof image === "object" &&
        typeof image.path === "string" &&
        image.path.startsWith("/ownAPI/") &&
        typeof image.width === "number" &&
        typeof image.height === "number" &&
        typeof image.type === "string"))
  );
}

export async function lookUpCard(
  itemId: string,
  origin: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SharePreviewCard | null> {
  try {
    const response = await fetchImpl(
      `${origin}/ownAPI/v1/share/items/${itemId}`,
      {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: unknown };
    return isCard(body.data) ? body.data : null;
  } catch {
    return null;
  }
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(total % 60)}`
    : `${minutes}:${pad(total % 60)}`;
}

interface SharedClip {
  status: string;
  caption: string | null;
  sharedBy: string;
  startMs: number;
  endMs: number;
  title: {
    name: string;
    seriesName: string | null;
    seasonNumber: number | null;
    episodeNumber: number | null;
    year: number | null;
  };
  video: { path: string; width: number | null; height: number | null } | null;
  poster: { path: string } | null;
}

function isSharedClip(value: unknown): value is SharedClip {
  if (!value || typeof value !== "object") return false;
  const clip = value as Record<string, unknown>;
  const title = clip.title as Record<string, unknown> | null;
  const media = (field: string) => {
    const entry = clip[field] as Record<string, unknown> | null;
    return (
      entry === null ||
      (typeof entry === "object" &&
        typeof entry.path === "string" &&
        entry.path.startsWith("/ownAPI/"))
    );
  };
  return (
    clip.status === "ready" &&
    (clip.visibility === "public" || clip.visibility === "unlisted") &&
    (clip.caption === null || typeof clip.caption === "string") &&
    typeof clip.sharedBy === "string" &&
    typeof clip.startMs === "number" &&
    typeof clip.endMs === "number" &&
    !!title &&
    typeof title === "object" &&
    typeof title.name === "string" &&
    media("video") &&
    media("poster")
  );
}

/**
 * A clip's card: its selected thumbnail, its caption or the title it is from, and
 * who sent it. Written in Turkish, as the site's own preview is.
 */
export function clipCard(clip: SharedClip): SharePreviewCard {
  const { name, seriesName, seasonNumber, episodeNumber, year } = clip.title;
  const titleLine = seriesName
    ? `${seriesName}${
        seasonNumber !== null && episodeNumber !== null
          ? ` S${String(seasonNumber).padStart(2, "0")}E${String(episodeNumber).padStart(2, "0")}`
          : ""
      }`
    : year
      ? `${name} (${year})`
      : name;
  const source = seriesName && name && name !== seriesName ? `${titleLine} · ${name}` : titleLine;
  const width = clip.video?.width ?? 1280;
  const height = clip.video?.height ?? 720;
  // The poster is a frame at most 1280 wide, its height to scale.
  const posterWidth = Math.min(1280, width);
  const posterHeight = Math.round((height * posterWidth) / width / 2) * 2;
  return {
    kind: "clip",
    title: clip.caption ?? `${titleLine} · ${clip.sharedBy}`,
    description: `${clip.sharedBy} bir sahne paylaştı · ${source} · ${formatClock(clip.startMs)}–${formatClock(clip.endMs)}`,
    image: clip.poster
      ? {
          path: clip.poster.path,
          width: posterWidth,
          height: posterHeight,
          type: "image/jpeg",
        }
      : null,
    video: clip.video
      ? { path: clip.video.path, width, height, type: "video/mp4" }
      : null,
  };
}

export async function lookUpClipCard(
  clipId: string,
  origin: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SharePreviewCard | null> {
  try {
    const response = await fetchImpl(
      `${origin}/ownAPI/v1/share/clips/${clipId}`,
      {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: unknown };
    return isSharedClip(body.data) ? clipCard(body.data) : null;
  } catch {
    return null;
  }
}

export default async function sharePreviewHandler(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const requestUrl = new URL(request.url ?? "/", SITE_ORIGIN);
  // The rewrite passes the address the crawler asked for as `route`.
  const pathname = sitePath(
    requestUrl.searchParams.get("route") ?? requestUrl.pathname,
  );
  const itemId = titleIdFromPath(pathname);
  const clipId = clipIdFromPath(pathname);
  const origin = apiOrigin();
  const card = itemId
    ? await lookUpCard(itemId, origin)
    : clipId
      ? await lookUpClipCard(clipId, origin)
      : null;

  response.statusCode = 200;
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  // Short: a saved layout is a new card, and the next share should show it.
  // A miss is kept briefer still, so a server that was down recovers fast.
  response.setHeader(
    "Cache-Control",
    clipId ? "private, no-store" : card
      ? "public, max-age=0, s-maxage=300, stale-while-revalidate=3600"
      : "public, max-age=0, s-maxage=30",
  );
  response.end(
    request.method === "HEAD"
      ? undefined
      : renderSharePreview(pathname, card, origin, request.headers["user-agent"]),
  );
}
