import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Check,
  Clapperboard,
  Clock,
  Download,
  Link2,
  Trash2,
} from "lucide-react";
import { ClipVisibilityControl } from "../components/ClipVisibility";
import { ErrorMessage } from "../components/ErrorMessage";
import { LoadingRing } from "../components/LoadingRing";
import { formatTime } from "../components/player/PlayerControls";
import { useLanguage } from "../i18n/LanguageContext";
import type { TranslationKey } from "../i18n/translations";
import { isAdministrator } from "../lib/authStorage";
import {
  clipExpiryLine,
  clipMediaUrl,
  clipShareUrl,
  clipTitleLine,
  deleteAnyClip,
  deleteClip,
  listAllClips,
  listOwnClips,
  listPublicClips,
  setClipLifetime,
  type ClipDto,
  type ClipLifetime,
  type ClipStorage,
} from "../lib/clipsApi";
import { formatBytes } from "../lib/offline/formatBytes";
import { setPageTitle } from "../lib/pageTitle";
import { describeErrorDetail } from "../lib/userFacingError";

type Scope = "mine" | "all";

const ACTION =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.06] px-3 text-[0.8125rem] font-bold text-white transition-colors duration-200 hover:border-white/25 hover:bg-white/[0.12] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50";

const LIFETIMES: ReadonlyArray<[ClipLifetime, TranslationKey]> = [
  ["7d", "clips.lifetime7d"],
  ["30d", "clips.lifetime30d"],
  ["never", "clips.lifetimeNever"],
];

/** Clips still being made are asked about again this often. */
const POLL_MS = 3000;

/**
 * Every clip someone has made, so a lost link can be found again; an
 * administrator can also see everyone's, delete any, and change how long a
 * link works.
 */
export default function ClipsPage() {
  const { t } = useLanguage();
  const admin = isAdministrator();
  const [params, setParams] = useSearchParams();
  const scope: Scope = params.get("scope") === "all" ? "all" : "mine";
  const [clips, setClips] = useState<ClipDto[] | null>(null);
  const [storage, setStorage] = useState<ClipStorage | null>(null);
  const [error, setError] = useState<{ reason: unknown } | null>(null);

  const load = useCallback(async () => {
    try {
      if (scope === "all" && admin) {
        const result = await listAllClips();
        setClips(result.clips);
        setStorage(result.storage);
      } else {
        setClips(await (scope === "all" ? listPublicClips() : listOwnClips()));
      }
      setError(null);
    } catch (reason) {
      setError({ reason });
    }
  }, [scope, admin]);

  useEffect(() => {
    setPageTitle(t("clips.libraryTitle"), { robots: "noindex, nofollow" });
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const unfinished = clips?.some(
    (clip) => clip.status === "queued" || clip.status === "encoding",
  );
  useEffect(() => {
    if (!unfinished) return undefined;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [load, unfinished]);

  const replace = (next: ClipDto) =>
    setClips(
      (current) =>
        current?.map((clip) => (clip.id === next.id ? next : clip)) ?? null,
    );
  const drop = (clipId: string) =>
    setClips(
      (current) => current?.filter((clip) => clip.id !== clipId) ?? null,
    );

  return (
    <div className="pb-16 text-white">
      <h1 className="sr-only">
        {t(scope === "all" ? "clips.libraryAll" : "clips.libraryTitle")}
      </h1>
      <div className="mb-6 flex flex-wrap items-center justify-end gap-3 pt-4">
        {scope === "all" && storage ? (
          <p className="text-xs font-bold uppercase tracking-[0.12em] text-white/40">
            {t("clips.libraryStorage")
              .replace("{used}", formatBytes(storage.usedBytes))
              .replace("{cap}", formatBytes(storage.capBytes))}
          </p>
        ) : null}
        <div
          role="tablist"
          className="flex rounded-full border border-white/10 bg-white/[0.04] p-1"
        >
          {(["mine", "all"] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={scope === value}
              onClick={() => {
                if (value === scope) return;
                setClips(null);
                setStorage(null);
                setParams(value === "all" ? { scope: "all" } : {}, {
                  replace: true,
                });
              }}
              className={`h-8 rounded-full px-3.5 text-[0.8125rem] font-bold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                scope === value
                  ? "bg-white text-zinc-950"
                  : "text-white/70 hover:text-white"
              }`}
            >
              {t(value === "all" ? "clips.libraryAll" : "clips.libraryTitle")}
            </button>
          ))}
        </div>
      </div>

      {error && clips === null ? (
        <ErrorMessage
          title={t("clips.libraryCouldNotLoad")}
          message={
            describeErrorDetail(error.reason, t) ||
            t("common.somethingWentWrong")
          }
        />
      ) : clips === null ? (
        <div className="flex justify-center py-20">
          <LoadingRing size={28} />
        </div>
      ) : clips.length === 0 ? (
        <div className="mt-14 flex flex-col items-center text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.05] text-white/60">
            <Clapperboard size={24} />
          </span>
          <p className="mt-4 max-w-sm text-sm font-semibold leading-6 text-white/55">
            {t(
              scope === "all" ? "clips.libraryAllEmpty" : "clips.libraryEmpty",
            )}
          </p>
        </div>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {clips.map((clip) => (
            <ClipCard
              key={clip.id}
              clip={clip}
              all={scope === "all"}
              admin={admin}
              onChanged={(next) => {
                if (scope === "all" && !admin && next.visibility !== "public")
                  drop(next.id);
                else replace(next);
              }}
              onRemoved={(clipId) => {
                drop(clipId);
                // The storage line counts what is left.
                if (scope === "all") void load();
              }}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function ClipCard({
  clip,
  all,
  admin,
  onChanged,
  onRemoved,
}: {
  clip: ClipDto;
  all: boolean;
  admin: boolean;
  onChanged: (clip: ClipDto) => void;
  onRemoved: (clipId: string) => void;
}) {
  const { t, language } = useLanguage();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const asAdmin = admin && all;
  const ready = clip.status === "ready";
  const making = clip.status === "queued" || clip.status === "encoding";

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 2400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const remove = async () => {
    if (!window.confirm(t("clips.deleteConfirm"))) return;
    setBusy(true);
    try {
      await (asAdmin ? deleteAnyClip(clip.id) : deleteClip(clip.id));
      onRemoved(clip.id);
    } catch {
      setBusy(false);
    }
  };

  const changeLifetime = async (lifetime: ClipLifetime) => {
    setBusy(true);
    try {
      onChanged(await setClipLifetime(clip.id, lifetime));
    } finally {
      setBusy(false);
    }
  };

  const heading = clip.caption || clipTitleLine(clip);
  const facts = [
    clip.caption ? clipTitleLine(clip) : null,
    clip.title.seriesName && clip.title.name !== clip.title.seriesName
      ? clip.title.name
      : null,
    `${formatTime(clip.startMs / 1000)}–${formatTime(clip.endMs / 1000)}`,
    t("clips.seconds").replace(
      "{count}",
      String(Math.round(clip.durationMs / 1000)),
    ),
  ].filter(Boolean);

  return (
    <li className="flex flex-col overflow-hidden rounded-3xl border border-white/10 bg-white/[0.045]">
      <Link
        to={`/clip/${encodeURIComponent(clip.id)}`}
        state={{ clipScope: all ? "all" : "mine" }}
        className="relative block aspect-video bg-black focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]"
      >
        {clip.poster ? (
          <img
            src={clipMediaUrl(clip.poster.path)}
            alt=""
            loading="lazy"
            className="h-full w-full object-cover"
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-white/30">
            {making ? <LoadingRing size={24} /> : <Clapperboard size={28} />}
          </span>
        )}
        {!ready ? (
          <span className="absolute left-3 top-3 rounded-full bg-black/70 px-2.5 py-1 text-[0.6875rem] font-bold text-white">
            {making
              ? `${t("clips.statusMaking")} · ${Math.round(clip.progress * 100)}%`
              : t("clips.statusFailed")}
          </span>
        ) : null}
      </Link>
      <div className="flex flex-1 flex-col gap-1 p-4">
        <p className="break-words text-base font-black">{heading}</p>
        <p className="break-words text-sm font-semibold text-white/55">
          {facts.join(" · ")}
        </p>
        <p className="text-xs font-semibold text-white/40 empty:hidden">
          {[
            all && clip.sharedBy,
            all && clip.video?.sizeBytes
              ? formatBytes(clip.video.sizeBytes)
              : null,
            !admin && clipExpiryLine(clip, language, t),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <ClipVisibilityControl
          clip={clip}
          onChanged={onChanged}
          disabled={busy}
        />
        {admin ? (
          <label className="flex min-h-9 items-center justify-between gap-2 text-white/80">
            <Clock size={15} aria-hidden="true" />
            <span className="sr-only">{t("clips.lifetime")}</span>
            <select
              disabled={busy}
              value={clip.expiresAt ? "current" : "never"}
              onChange={(event) =>
                void changeLifetime(event.target.value as ClipLifetime)
              }
              className="h-9 rounded-full border border-white/[0.12] bg-zinc-900 px-3 text-xs font-bold text-white transition-colors hover:border-white/25 focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50"
            >
              {clip.expiresAt && (
                <option value="current" disabled>
                  {new Date(clip.expiresAt).toLocaleDateString(
                    language === "tr" ? "tr-TR" : "en-GB",
                    { day: "numeric", month: "short", year: "numeric" },
                  )}
                </option>
              )}
              {LIFETIMES.map(([value, key]) => (
                <option key={value} value={value}>
                  {t(key)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {ready ? (
            <>
              {clip.visibility !== "private" && (
                <button
                  type="button"
                  className={ACTION}
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(clipShareUrl(clip.id))
                      .then(
                        () => setCopied(true),
                        () => undefined,
                      );
                  }}
                >
                  {copied ? <Check size={15} /> : <Link2 size={15} />}
                  {t(copied ? "clips.linkCopied" : "clips.copyLink")}
                </button>
              )}
              {clip.video ? (
                <a
                  href={clipMediaUrl(clip.video.downloadPath)}
                  download
                  className={ACTION}
                >
                  <Download size={15} />
                  {t("clips.download")}
                </a>
              ) : null}
            </>
          ) : null}
          {(asAdmin || clip.isMine) && (
            <button
              type="button"
              disabled={busy}
              aria-label={t("clips.delete")}
              className={`${ACTION} ml-auto`}
              onClick={() => void remove()}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
