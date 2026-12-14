import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Check,
  Clapperboard,
  Download,
  ExternalLink,
  Link2,
  Play,
  RotateCcw,
  Share2,
  Trash2,
  X,
} from "lucide-react";
import { VisibilityPicker } from "../ClipVisibility";
import { LoadingRing } from "../LoadingRing";
import { formatTime } from "./PlayerControls";
import type { TranslationKey } from "../../i18n/translations";
import {
  CLIP_CAPTION_MAX,
  MAX_CLIP_SECONDS,
  clipMediaUrl,
  clipExpiryLine,
  clipShareUrl,
  type ClipDto,
  type ClipLifetime,
} from "../../lib/clipsApi";
import { useLanguage } from "../../i18n/LanguageContext";
import { getItemTrickplayImageUrl } from "../../lib/mediaApi";
import {
  TRICKPLAY_COLUMNS,
  TRICKPLAY_IMAGES_PER_SHEET,
  TRICKPLAY_INTERVAL_SECONDS,
  TRICKPLAY_ROWS,
} from "./constants";
import { getSpritePositionPercent } from "./mediaGeometry";
import type { ClipMaker, ClipRange } from "./useClipMaker";

const primaryButton =
  "inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-bold text-black transition hover:brightness-110 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:cursor-not-allowed disabled:opacity-55";
const secondaryButton =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.08] px-3 text-sm font-bold text-white transition hover:border-white/20 hover:bg-white/[0.12] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45";
const quietButton =
  "inline-flex min-h-9 items-center justify-center gap-2 rounded-xl px-3 text-xs font-bold text-white/70 transition hover:bg-white/[0.09] hover:text-white active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]";

const LIFETIME_CHOICES: ReadonlyArray<[ClipLifetime, TranslationKey]> = [
  ["7d", "clips.lifetime7d"],
  ["30d", "clips.lifetime30d"],
  ["never", "clips.lifetimeNever"],
];

/** The strip shows four minutes around the clip: room to move it either way. */
const VIEW_SECONDS = 240;

interface View {
  start: number;
  length: number;
}

function viewAround(range: ClipRange, duration: number): View {
  const length = duration > 0 ? Math.min(duration, VIEW_SECONDS) : VIEW_SECONDS;
  const middle = (range.start + range.end) / 2;
  const latest = duration > 0 ? Math.max(0, duration - length) : Infinity;
  return { start: Math.min(Math.max(0, middle - length / 2), latest), length };
}

function seconds(value: number, t: (key: TranslationKey) => string): string {
  return t("clips.seconds").replace("{count}", String(Math.round(value)));
}

type Grip = "start" | "end" | "both";

/**
 * The window on a strip of the film: two edges to drag, the span between them
 * to slide, and the playhead for reference. Arrow keys move an edge by a
 * second, with Shift by five.
 */
function ClipRangeStrip({
  range,
  duration,
  currentTime,
  onChange,
  itemId,
  pictureAspect,
  t,
}: {
  range: ClipRange;
  duration: number;
  currentTime: number;
  onChange: (range: ClipRange, moved: Grip) => void;
  itemId: string | null;
  pictureAspect: number;
  t: (key: TranslationKey) => string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(() => viewAround(range, duration));
  const [trackWidth, setTrackWidth] = useState(0);
  // The handle being moved, whose picture shows above the strip.
  const [previewGrip, setPreviewGrip] = useState<"start" | "end" | null>(null);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return undefined;
    const observer = new ResizeObserver(([entry]) =>
      setTrackWidth(entry.contentRect.width),
    );
    observer.observe(track);
    return () => observer.disconnect();
  }, []);
  const dragRef = useRef<{
    grip: Grip;
    pointerX: number;
    range: ClipRange;
  } | null>(null);

  // A window moved off the strip (from the playhead buttons) brings it along.
  useEffect(() => {
    if (dragRef.current) return;
    if (range.start < view.start || range.end > view.start + view.length) {
      setView(viewAround(range, duration));
    }
  }, [duration, range, view]);

  const percent = (value: number) =>
    `${Math.min(100, Math.max(0, ((value - view.start) / view.length) * 100))}%`;

  const beginDrag = (grip: Grip) => (event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { grip, pointerX: event.clientX, range };
    setPreviewGrip(grip === "end" ? "end" : "start");
  };

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    const track = trackRef.current;
    if (!drag || !track) return;
    const width = track.getBoundingClientRect().width || 1;
    const delta = ((event.clientX - drag.pointerX) / width) * view.length;
    const next =
      drag.grip === "start"
        ? { start: drag.range.start + delta, end: drag.range.end }
        : drag.grip === "end"
          ? { start: drag.range.start, end: drag.range.end + delta }
          : { start: drag.range.start + delta, end: drag.range.end + delta };
    onChange(next, drag.grip);
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    event.stopPropagation();
    dragRef.current = null;
    setPreviewGrip(null);
  };

  const nudge =
    (grip: "start" | "end") => (event: ReactKeyboardEvent<HTMLElement>) => {
      const step = event.shiftKey ? 5 : 1;
      const delta =
        event.key === "ArrowLeft" || event.key === "ArrowDown"
          ? -step
          : event.key === "ArrowRight" || event.key === "ArrowUp"
            ? step
            : 0;
      if (!delta) return;
      event.preventDefault();
      event.stopPropagation();
      setPreviewGrip(grip);
      onChange(
        grip === "start"
          ? { start: range.start + delta, end: range.end }
          : { start: range.start, end: range.end + delta },
        grip,
      );
    };

  const handleClass =
    "absolute top-1/2 z-10 flex h-12 w-5 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none items-center justify-center focus:outline-none [&:focus-visible>span]:ring-2 [&:focus-visible>span]:ring-white";
  const showsPlayhead =
    currentTime >= view.start && currentTime <= view.start + view.length;

  // A strip of trickplay pictures as wide as the track holds at the
  // picture's own shape, each the moment at its middle.
  const tileCount =
    itemId && trackWidth > 0
      ? Math.max(1, Math.round(trackWidth / (STRIP_HEIGHT * pictureAspect)))
      : 0;
  const tiles = Array.from({ length: tileCount }, (_, index) =>
    trickplayTile(
      itemId!,
      view.start + ((index + 0.5) * view.length) / tileCount,
    ),
  );
  const previewTile =
    previewGrip && itemId ? trickplayTile(itemId, range[previewGrip]) : null;

  return (
    <div className="space-y-1.5">
      <div
        ref={trackRef}
        className="relative h-12 touch-none select-none rounded-lg bg-white/[0.06]"
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {tiles.length > 0 ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex overflow-hidden rounded-lg"
          >
            {tiles.map((tile, index) => (
              <SpriteTile key={index} tile={tile} className="h-full flex-1" />
            ))}
            {/* Outside the clip is dimmed, so the chosen part reads at once. */}
            <span
              className="absolute inset-y-0 left-0 bg-black/60"
              style={{ width: percent(range.start) }}
            />
            <span
              className="absolute inset-y-0 right-0 bg-black/60"
              style={{ left: percent(range.end) }}
            />
          </div>
        ) : null}
        {previewTile && previewGrip ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-[calc(100%+0.5rem)] z-20 w-40 -translate-x-1/2 overflow-hidden rounded-lg border border-white/15 bg-black shadow-[0_6px_20px_rgba(0,0,0,0.6)]"
            style={{
              left: `clamp(5rem, ${percent(range[previewGrip])}, calc(100% - 5rem))`,
            }}
          >
            <SpriteTile
              tile={previewTile}
              className="w-full"
              style={{ aspectRatio: String(pictureAspect) }}
            />
            <span className="absolute bottom-1 left-1/2 -translate-x-1/2 rounded bg-black/70 px-1.5 text-[0.6875rem] font-bold tabular-nums text-white">
              {formatTime(range[previewGrip])}
            </span>
          </div>
        ) : null}
        {showsPlayhead ? (
          <span
            aria-hidden="true"
            className="absolute inset-y-1 w-px bg-white/55"
            style={{ left: percent(currentTime) }}
          />
        ) : null}
        <div
          className={`absolute inset-y-0 cursor-grab touch-none rounded-md border-2 border-[var(--accent)] active:cursor-grabbing ${
            tiles.length > 0 ? "" : "bg-[var(--accent)]/20"
          }`}
          style={{
            left: percent(range.start),
            right: `calc(100% - ${percent(range.end)})`,
          }}
          onPointerDown={beginDrag("both")}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          aria-hidden="true"
        />
        {(["start", "end"] as const).map((grip) => (
          <div
            key={grip}
            role="slider"
            tabIndex={0}
            aria-label={t(
              grip === "start" ? "clips.startHandle" : "clips.endHandle",
            )}
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(range[grip])}
            aria-valuetext={formatTime(range[grip])}
            className={handleClass}
            style={{ left: percent(range[grip]) }}
            onPointerDown={beginDrag(grip)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={nudge(grip)}
            onBlur={() => setPreviewGrip(null)}
          >
            <span className="h-8 w-1.5 rounded-full bg-[var(--accent)] shadow-[0_1px_4px_rgba(0,0,0,0.6)]" />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-[0.6875rem] font-semibold tabular-nums text-white/40">
        <span>{formatTime(view.start)}</span>
        <span>{formatTime(view.start + view.length)}</span>
      </div>
    </div>
  );
}

const STRIP_HEIGHT = 48;

interface TrickplayTile {
  url: string;
  column: number;
  row: number;
}

/** Where `seconds` sits among a title's trickplay sheets. */
function trickplayTile(itemId: string, seconds: number): TrickplayTile {
  const index = Math.max(0, Math.floor(seconds / TRICKPLAY_INTERVAL_SECONDS));
  const onSheet = index % TRICKPLAY_IMAGES_PER_SHEET;
  return {
    url: getItemTrickplayImageUrl(
      itemId,
      Math.floor(index / TRICKPLAY_IMAGES_PER_SHEET),
    ),
    column: onSheet % TRICKPLAY_COLUMNS,
    row: Math.floor(onSheet / TRICKPLAY_COLUMNS),
  };
}

/**
 * Sheets that loaded, and those that did not: a title without trickplay
 * shows the plain strip rather than broken pictures.
 */
const sheetState = new Map<string, "loaded" | "failed">();
const sheetWaiters = new Map<string, Set<() => void>>();

function useSheetLoaded(url: string): boolean {
  const [, rerender] = useState(0);
  useEffect(() => {
    if (sheetState.has(url)) return undefined;
    const wake = () => rerender((n) => n + 1);
    let waiters = sheetWaiters.get(url);
    if (!waiters) {
      waiters = new Set();
      sheetWaiters.set(url, waiters);
      const image = new Image();
      const settle = (state: "loaded" | "failed") => {
        sheetState.set(url, state);
        sheetWaiters.get(url)?.forEach((notify) => notify());
        sheetWaiters.delete(url);
      };
      image.onload = () => settle("loaded");
      image.onerror = () => settle("failed");
      image.src = url;
    }
    waiters.add(wake);
    return () => {
      sheetWaiters.get(url)?.delete(wake);
    };
  }, [url]);
  return sheetState.get(url) === "loaded";
}

function SpriteTile({
  tile,
  className,
  style,
}: {
  tile: TrickplayTile;
  className: string;
  style?: CSSProperties;
}) {
  const loaded = useSheetLoaded(tile.url);
  return (
    <span
      className={`block bg-white/[0.04] ${className}`}
      style={{
        ...style,
        ...(loaded
          ? {
              backgroundImage: `url("${tile.url}")`,
              backgroundSize: `${TRICKPLAY_COLUMNS * 100}% ${TRICKPLAY_ROWS * 100}%`,
              backgroundPosition: `${getSpritePositionPercent(
                tile.column,
                TRICKPLAY_COLUMNS,
              )}% ${getSpritePositionPercent(tile.row, TRICKPLAY_ROWS)}%`,
            }
          : null),
      }}
    />
  );
}

function ReadyClip({
  clip,
  onNew,
  onDelete,
  t,
}: {
  clip: ClipDto;
  onNew: () => void;
  onDelete: () => void;
  t: (key: TranslationKey) => string;
}) {
  const [copied, setCopied] = useState(false);
  const { language } = useLanguage();
  const url = clipShareUrl(clip.id);
  const canShare =
    clip.visibility !== "private" &&
    typeof navigator !== "undefined" &&
    "share" in navigator;

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 2400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <div className="space-y-3">
      <div className="relative overflow-hidden rounded-xl bg-black">
        {clip.poster ? (
          <img
            src={clipMediaUrl(clip.poster.path)}
            alt=""
            className="aspect-video w-full object-contain"
          />
        ) : (
          <div className="aspect-video w-full" />
        )}
        <span className="absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 text-[0.6875rem] font-bold tabular-nums">
          {formatTime(clip.durationMs / 1000)}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {clip.visibility === "private" ? (
          <span className="self-center text-sm text-white/70">
            {t("clips.private")}
          </span>
        ) : (
          <button
            type="button"
            className={secondaryButton}
            onClick={() => {
              void navigator.clipboard?.writeText(url).then(
                () => setCopied(true),
                () => undefined,
              );
            }}
          >
            {copied ? <Check size={16} /> : <Link2 size={16} />}
            {t(copied ? "clips.linkCopied" : "clips.copyLink")}
          </button>
        )}
        {clip.video ? (
          <a
            href={clipMediaUrl(clip.video.downloadPath)}
            download
            className={secondaryButton}
          >
            <Download size={16} />
            {t("clips.download")}
          </a>
        ) : null}
      </div>
      {canShare ? (
        <button
          type="button"
          className={primaryButton}
          onClick={() => {
            void navigator
              .share({ title: clip.caption ?? clip.title.name, url })
              .catch(() => undefined);
          }}
        >
          <Share2 size={16} />
          {t("clips.share")}
        </button>
      ) : (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className={primaryButton}
        >
          <ExternalLink size={16} />
          {t("clips.openPage")}
        </a>
      )}
      <p className="text-center text-xs font-semibold text-white/50">
        {clipExpiryLine(clip, language, t)}
      </p>
      <div className="flex items-center justify-between">
        <button type="button" className={quietButton} onClick={onNew}>
          <Clapperboard size={14} />
          {t("clips.newClip")}
        </button>
        <button type="button" className={quietButton} onClick={onDelete}>
          <Trash2 size={14} />
          {t("clips.delete")}
        </button>
      </div>
    </div>
  );
}

/**
 * Cutting a scene of up to two minutes from what is playing, and handing it
 * on: a file to keep and a link to send.
 */
export function ClipMakerPanel({
  maker,
  duration,
  currentTime,
  itemId,
  pictureAspect,
  t,
}: {
  maker: ClipMaker;
  duration: number;
  currentTime: number;
  /** For the strip's trickplay pictures; null shows a plain strip. */
  itemId: string | null;
  pictureAspect: number;
  t: (key: TranslationKey) => string;
}) {
  const { range, state } = maker;
  const length = range.end - range.start;

  let body;
  switch (state.phase) {
    case "editing":
    case "submitting":
      body = (
        <div className="space-y-3">
          <ClipRangeStrip
            range={range}
            duration={duration}
            currentTime={currentTime}
            onChange={maker.setRange}
            itemId={itemId}
            pictureAspect={pictureAspect}
            t={t}
          />
          <p className="flex items-baseline justify-between text-sm font-bold tabular-nums">
            <span>
              {formatTime(range.start)}
              <span className="px-1.5 text-white/40">–</span>
              {formatTime(range.end)}
            </span>
            <span
              className={
                length >= MAX_CLIP_SECONDS - 0.5
                  ? "text-[var(--accent)]"
                  : "text-white/60"
              }
            >
              {seconds(length, t)}
            </span>
          </p>
          <div className="grid grid-cols-[1fr_auto_1fr] gap-2">
            <button
              type="button"
              className={secondaryButton}
              onClick={() =>
                maker.setRange(
                  { start: currentTime, end: range.end },
                  "start",
                  true,
                )
              }
            >
              {t("clips.startHere")}
            </button>
            <button
              type="button"
              className={`${secondaryButton} w-10 px-0`}
              onClick={maker.preview}
              aria-label={t("clips.preview")}
              title={t("clips.preview")}
            >
              <Play size={14} fill="currentColor" />
            </button>
            <button
              type="button"
              className={secondaryButton}
              onClick={() =>
                maker.setRange(
                  { start: range.start, end: currentTime },
                  "end",
                  true,
                )
              }
            >
              {t("clips.endHere")}
            </button>
          </div>
          <input
            type="text"
            value={maker.caption}
            maxLength={CLIP_CAPTION_MAX}
            onChange={(event) => maker.setCaption(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void maker.submit();
            }}
            placeholder={t("clips.captionPlaceholder")}
            aria-label={t("clips.caption")}
            className="min-h-10 w-full rounded-xl border border-white/10 bg-white/[0.06] px-3 text-sm font-semibold text-white placeholder:text-white/40 focus:border-[var(--accent)] focus:outline-none"
          />
          <VisibilityPicker
            value={maker.visibility}
            onChange={maker.setVisibility}
            disabled={state.phase === "submitting"}
          />
          {maker.canChooseLifetime ? (
            <div
              role="radiogroup"
              aria-label={t("clips.lifetime")}
              className="flex items-center gap-2"
            >
              <span className="mr-auto text-sm font-semibold text-white/80">
                {t("clips.lifetime")}
              </span>
              {LIFETIME_CHOICES.map(([value, key]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={maker.lifetime === value}
                  onClick={() => maker.setLifetime(value)}
                  className={`min-h-8 rounded-lg px-2.5 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    maker.lifetime === value
                      ? "bg-white text-black"
                      : "bg-white/[0.08] text-white/75 hover:bg-white/[0.14] hover:text-white"
                  }`}
                >
                  {t(key)}
                </button>
              ))}
            </div>
          ) : (
            <p className="text-xs font-semibold text-white/55">
              {t("clips.lifetimeUserNote")}
            </p>
          )}
          {maker.canBurnSubtitles ? (
            <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold text-white/80">
              <input
                type="checkbox"
                checked={maker.burnSubtitles}
                onChange={(event) =>
                  maker.setBurnSubtitles(event.target.checked)
                }
                className="h-4 w-4 accent-[var(--accent)]"
              />
              {t("clips.burnSubtitles")}
            </label>
          ) : null}
          <button
            type="button"
            className={primaryButton}
            disabled={state.phase === "submitting" || !maker.canCut}
            onClick={() => void maker.submit()}
          >
            {state.phase === "submitting" ? (
              <LoadingRing size={16} stroke={2} />
            ) : (
              <Clapperboard size={16} />
            )}
            {t("clips.create")}
          </button>
        </div>
      );
      break;
    case "encoding": {
      const percent = Math.round(state.clip.progress * 100);
      body = (
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <span className="text-[var(--accent)]">
              <LoadingRing size={22} stroke={2.4} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold">
                {t(
                  state.clip.status === "queued"
                    ? "clips.waiting"
                    : "clips.encoding",
                )}
              </span>
              <span className="block text-xs font-semibold text-white/55">
                {t("clips.keepWatching")}
              </span>
            </span>
            <span className="text-sm font-bold tabular-nums text-white/70">
              {percent}%
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full origin-left rounded-full bg-[var(--accent)] transition-transform duration-700 ease-out"
              style={{
                transform: `scaleX(${Math.max(0.02, state.clip.progress)})`,
              }}
            />
          </div>
          <button
            type="button"
            className={quietButton}
            onClick={() => void maker.remove()}
          >
            <X size={14} />
            {t("clips.cancel")}
          </button>
        </div>
      );
      break;
    }
    case "ready":
      body = (
        <ReadyClip
          clip={state.clip}
          onNew={maker.startOver}
          onDelete={() => void maker.remove()}
          t={t}
        />
      );
      break;
    case "failed":
      body = (
        <div className="space-y-3">
          <p className="rounded-xl bg-red-400/10 px-3 py-2.5 text-[0.8125rem] font-semibold leading-snug text-red-200">
            {t(state.reason)}
          </p>
          <button
            type="button"
            className={secondaryButton + " w-full"}
            onClick={maker.backToEditing}
          >
            <RotateCcw size={15} />
            {t("clips.tryAgain")}
          </button>
        </div>
      );
      break;
  }

  return (
    <section
      role="dialog"
      aria-label={t("clips.title")}
      className="seyirlik-clip-panel w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-white/10 bg-[rgba(18,18,20,0.96)] text-white shadow-[0_24px_90px_rgba(0,0,0,0.72)] backdrop-blur-2xl"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          maker.close();
        }
      }}
    >
      <header className="flex items-center justify-between border-b border-white/10 py-2 pl-4 pr-2">
        <span>
          <h2 className="text-base font-black">{t("clips.title")}</h2>
          <p className="text-xs font-semibold text-white/55">
            {t("clips.subtitle")}
          </p>
        </span>
        <button
          type="button"
          className="flex h-9 w-9 items-center justify-center rounded-full text-white/70 transition hover:bg-white/[0.1] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          onClick={maker.close}
          aria-label={t("clips.close")}
        >
          <X size={18} />
        </button>
      </header>
      <div className="p-3">{body}</div>
    </section>
  );
}
