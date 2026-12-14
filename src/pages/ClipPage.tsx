import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Check, Download, Link2, Play, Trash2 } from "lucide-react";
import { OwnApiClientError } from "../api/ownApi/client";
import { NavbarWordmark } from "../components/NavbarWordmark";
import { LoadingRing } from "../components/LoadingRing";
import { formatTime } from "../components/player/PlayerControls";
import { useLanguage } from "../i18n/LanguageContext";
import type { TranslationKey } from "../i18n/translations";
import { isAuthenticated } from "../lib/authStorage";
import {
  clipExpiryLine,
  clipMediaUrl,
  clipShareUrl,
  clipTitleLine,
  deleteClip,
  getOwnClip,
  getSharedClip,
  type ClipDto,
} from "../lib/clipsApi";
import { SEO_ROBOTS } from "../lib/seo";
import { setPageTitle } from "../lib/pageTitle";
import { LOGIN_NEXT_PARAM } from "../lib/loginRedirect";

const POLL_MS = 2_000;

const primaryButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-black transition hover:brightness-110 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80";
const secondaryButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.08] px-4 text-sm font-bold text-white transition hover:border-white/20 hover:bg-white/[0.12] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]";

type PageState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "unreachable" }
  | { status: "found"; clip: ClipDto };

function failureKey(clip: ClipDto): TranslationKey {
  return clip.failure === "source-unavailable"
    ? "clips.failedSource"
    : clip.failure === "low-disk"
      ? "clips.failedSpace"
      : "clips.failedEncode";
}

/** Where in the title the scene falls: the whole running time, and the clip on it. */
function TitlePosition({ clip }: { clip: ClipDto }) {
  const total = clip.titleDurationMs;
  if (!total || total <= 0) return null;
  const left = (clip.startMs / total) * 100;
  const width = Math.max(0.6, ((clip.endMs - clip.startMs) / total) * 100);
  return (
    <div className="space-y-1.5" aria-hidden="true">
      <div className="relative h-1.5 overflow-hidden rounded-full bg-white/10">
        <span
          className="absolute inset-y-0 rounded-full bg-[var(--accent)]"
          style={{ left: `${left}%`, width: `${width}%` }}
        />
      </div>
      <div className="flex justify-between text-[0.6875rem] font-semibold tabular-nums text-white/40">
        <span>0:00</span>
        <span>{formatTime(total / 1000)}</span>
      </div>
    </div>
  );
}

/**
 * A shared clip, as anyone holding its link sees it: the scene, who sent it,
 * and what it is from. Needs no account; the maker also gets to delete it.
 */
export default function ClipPage() {
  const { clipId = "" } = useParams<{ clipId: string }>();
  const { t, language } = useLanguage();
  const navigate = useNavigate();
  const [state, setState] = useState<PageState>({ status: "loading" });
  const [isOwner, setIsOwner] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const signedIn = isAuthenticated();

  const clip = state.status === "found" ? state.clip : null;
  const pending =
    clip !== null && (clip.status === "queued" || clip.status === "encoding");

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const load = async () => {
      try {
        const next = await getSharedClip(clipId);
        if (cancelled) return;
        setState({ status: "found", clip: next });
        if (next.status === "queued" || next.status === "encoding") {
          timer = window.setTimeout(() => void load(), POLL_MS);
        }
      } catch (error) {
        if (cancelled) return;
        setState(
          error instanceof OwnApiClientError &&
            (error.status === 404 || error.status === 422)
            ? { status: "missing" }
            : { status: "unreachable" },
        );
      }
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [clipId]);

  // Only its maker can open the private view, so it answering says whose it is.
  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    getOwnClip(clipId).then(
      () => !cancelled && setIsOwner(true),
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [clipId, signedIn]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 2400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    setPageTitle(
      clip
        ? `${clip.caption ?? clipTitleLine(clip)} · ${t("clips.pageTitle")}`
        : t("clips.pageTitle"),
      { robots: SEO_ROBOTS.noindex },
    );
  }, [clip, t]);

  const sharedOn = clip
    ? new Date(clip.createdAt).toLocaleDateString(
        language === "tr" ? "tr-TR" : "en-GB",
        { day: "numeric", month: "long", year: "numeric" },
      )
    : "";
  // Signing in from here returns to the title, not to the home page.
  const watchPath = clip
    ? `/watch/${encodeURIComponent(clip.title.itemId)}`
    : "/home";

  let content;
  if (state.status === "loading") {
    content = (
      <div className="flex justify-center py-32 text-[var(--accent)]">
        <LoadingRing size={32} stroke={3} />
      </div>
    );
  } else if (state.status !== "found" || !clip) {
    content = (
      <div className="mx-auto max-w-md py-32 text-center">
        <h1 className="text-2xl font-black">
          {t(
            state.status === "missing"
              ? "clips.missingTitle"
              : "clips.unreachableTitle",
          )}
        </h1>
        <p className="mt-2 text-sm font-semibold text-white/60">
          {t(
            state.status === "missing"
              ? "clips.missingBody"
              : "clips.unreachableBody",
          )}
        </p>
        <Link to="/" className={`${secondaryButton} mt-6`}>
          {t("clips.goHome")}
        </Link>
      </div>
    );
  } else {
    const initial = clip.sharedBy.trim().charAt(0).toLocaleUpperCase() || "?";
    content = (
      <article className="space-y-6">
        <div className="relative overflow-hidden rounded-2xl bg-black shadow-[0_24px_90px_rgba(0,0,0,0.72)]">
          {clip.video ? (
            <video
              className="aspect-video w-full bg-black"
              src={clipMediaUrl(clip.video.path)}
              poster={clip.poster ? clipMediaUrl(clip.poster.path) : undefined}
              controls
              playsInline
              preload="metadata"
            />
          ) : (
            <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-white/[0.04] px-6 text-center">
              {pending ? (
                <>
                  <span className="text-[var(--accent)]">
                    <LoadingRing size={30} stroke={3} />
                  </span>
                  <span className="text-base font-bold">
                    {t(
                      clip.status === "queued"
                        ? "clips.waiting"
                        : "clips.encoding",
                    )}
                  </span>
                  <span className="text-sm font-semibold tabular-nums text-white/55">
                    {Math.round(clip.progress * 100)}%
                  </span>
                </>
              ) : (
                <span className="max-w-sm text-sm font-semibold text-red-200">
                  {t(failureKey(clip))}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_17rem]">
          <div className="min-w-0 space-y-4">
            {clip.caption ? (
              <h1 className="text-2xl font-black leading-tight sm:text-3xl">
                {clip.caption}
              </h1>
            ) : null}
            <p className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-base font-black text-black">
                {initial}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-bold">
                  {t("clips.sharedBy").replace("{name}", clip.sharedBy)}
                </span>
                <span className="block text-xs font-semibold text-white/50">
                  {sharedOn} · {clipExpiryLine(clip, language, t)}
                </span>
              </span>
            </p>
            <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.04] p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-white/45">
                {t("clips.from")}
              </p>
              <p className="text-lg font-black leading-snug">
                {clipTitleLine(clip)}
                {clip.title.seriesName ? (
                  <span className="block text-sm font-semibold text-white/60">
                    {clip.title.name}
                  </span>
                ) : null}
              </p>
              <p className="text-sm font-bold tabular-nums text-white/75">
                {formatTime(clip.startMs / 1000)}
                <span className="px-1.5 text-white/40">–</span>
                {formatTime(clip.endMs / 1000)}
                <span className="pl-2 text-white/45">
                  {t("clips.seconds").replace(
                    "{count}",
                    String(Math.round(clip.durationMs / 1000)),
                  )}
                </span>
              </p>
              <TitlePosition clip={clip} />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            {clip.video ? (
              <a
                href={clipMediaUrl(clip.video.downloadPath)}
                download
                className={primaryButton}
              >
                <Download size={17} />
                {t("clips.download")}
              </a>
            ) : null}
            <button
              type="button"
              className={secondaryButton}
              onClick={() => {
                void navigator.clipboard?.writeText(clipShareUrl(clip.id)).then(
                  () => setCopied(true),
                  () => undefined,
                );
              }}
            >
              {copied ? <Check size={17} /> : <Link2 size={17} />}
              {t(copied ? "clips.linkCopied" : "clips.copyLink")}
            </button>
            {signedIn ? (
              <Link to={watchPath} className={secondaryButton}>
                <Play size={15} fill="currentColor" />
                {t("clips.watchTitle")}
              </Link>
            ) : (
              <Link
                to={`/login?${LOGIN_NEXT_PARAM}=${encodeURIComponent(watchPath)}`}
                className={secondaryButton}
              >
                {t("clips.signInToWatch")}
              </Link>
            )}
            {isOwner ? (
              <button
                type="button"
                disabled={isDeleting}
                className="mt-2 inline-flex min-h-9 items-center justify-center gap-2 rounded-xl px-3 text-xs font-bold text-white/60 transition hover:bg-white/[0.08] hover:text-red-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50"
                onClick={() => {
                  if (!window.confirm(t("clips.deleteConfirm"))) return;
                  setIsDeleting(true);
                  deleteClip(clip.id).then(
                    () => navigate("/", { replace: true }),
                    () => setIsDeleting(false),
                  );
                }}
              >
                <Trash2 size={14} />
                {t("clips.delete")}
              </button>
            ) : null}
          </div>
        </div>
      </article>
    );
  }

  return (
    <main className="min-h-[100dvh] bg-[#08080a] text-white">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-5 py-5">
        <Link to="/" aria-label="Seyirlik">
          <NavbarWordmark className="h-8" />
        </Link>
      </header>
      <div className="mx-auto max-w-5xl px-4 pb-20 sm:px-5">{content}</div>
    </main>
  );
}
