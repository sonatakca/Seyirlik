import { useRef, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight, ImageIcon } from "lucide-react";
import { useLanguage } from "../i18n/LanguageContext";
import { getClipFrames, saveClipPoster } from "../lib/clipsApi";
import { LoadingRing } from "./LoadingRing";

const button =
  "inline-flex min-h-10 items-center justify-center rounded-full bg-white/10 px-4 text-sm font-bold hover:bg-white/15 disabled:opacity-40";

export function ClipThumbnail({
  clipId,
  src,
  player,
  onSaved,
}: {
  clipId: string;
  src: string;
  player: RefObject<HTMLVideoElement | null>;
  onSaved: () => void;
}) {
  const { t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const [times, setTimes] = useState<number[]>([]);
  const [frame, setFrame] = useState(0);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);

  async function open() {
    const token = ++request.current;
    player.current?.pause();
    const time = player.current?.currentTime ?? 0;
    setFailed(false);
    setReady(false);
    setTimes([]);
    dialog.current?.showModal();
    try {
      const frames = await getClipFrames(clipId);
      if (request.current !== token) return;
      const next = frames.findIndex((pts) => pts > time);
      setFrame(next < 0 ? frames.length - 1 : Math.max(0, next - 1));
      setTimes(frames);
    } catch {
      if (request.current === token) setFailed(true);
    }
  }

  function seek(index: number) {
    const video = preview.current;
    const start = times[index];
    if (!video || start === undefined) return;
    setFrame(index);
    setReady(false);
    // Seek inside the selected frame, away from either timestamp boundary.
    const end = times[index + 1] ?? Math.min(video.duration, start + 0.002);
    video.currentTime = start + Math.max(0, end - start) / 2;
  }

  async function save() {
    if (!ready || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await saveClipPoster(clipId, frame);
      dialog.current?.close();
      onSaved();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="inline-flex min-h-9 items-center gap-2 rounded-full px-3 text-xs font-bold text-white/80 hover:bg-white/10"
        onClick={open}
      >
        <ImageIcon size={15} />
        {t("clips.thumbnail")}
      </button>
      <dialog
        ref={dialog}
        aria-label={t("clips.thumbnail")}
        onCancel={(e) => {
          if (saving) e.preventDefault();
        }}
        onClose={() => {
          request.current++;
          setTimes([]);
        }}
        className="m-auto w-[min(92vw,52rem)] space-y-4 rounded-3xl border border-white/10 bg-zinc-950 p-4 text-white backdrop:bg-black/80 sm:p-6"
      >
        <h2 className="text-lg font-bold">{t("clips.thumbnail")}</h2>
        {times.length ? (
          <>
            <video
              ref={preview}
              preload="auto"
              playsInline
              muted
              src={src}
              onLoadedMetadata={() => seek(frame)}
              onSeeked={(e) => {
                if (!e.currentTarget.seeking) setReady(true);
              }}
              onError={() => {
                setFailed(true);
                setReady(false);
              }}
              className="max-h-[52dvh] w-full rounded-xl bg-black object-contain"
            />
            <div className="flex items-center gap-2">
              <button
                className={button}
                type="button"
                aria-label={t("clips.prevFrame")}
                disabled={saving || frame === 0}
                onClick={() => seek(frame - 1)}
              >
                <ChevronLeft size={18} />
              </button>
              <input
                type="range"
                aria-label={t("clips.frame")}
                min={0}
                max={times.length - 1}
                step={1}
                value={frame}
                disabled={saving}
                onChange={(event) => seek(Number(event.target.value))}
                className="min-w-0 flex-1 accent-[var(--accent)]"
              />
              <button
                className={button}
                type="button"
                aria-label={t("clips.nextFrame")}
                disabled={saving || frame >= times.length - 1}
                onClick={() => seek(frame + 1)}
              >
                <ChevronRight size={18} />
              </button>
            </div>
            <p className="text-center text-xs font-semibold tabular-nums text-white/70">
              {t("clips.frame")} {frame + 1} / {times.length} ·{" "}
              {times[frame]?.toFixed(3)} s
            </p>
          </>
        ) : failed ? null : (
          <LoadingRing size={22} />
        )}
        {failed && (
          <p role="alert" className="text-sm text-red-200">
            {t("clips.thumbnailError")}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className={button}
            disabled={saving}
            onClick={() => dialog.current?.close()}
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="min-h-10 rounded-full bg-[var(--accent)] px-5 text-sm font-bold text-black disabled:opacity-40"
            disabled={!ready || saving}
            onClick={save}
          >
            {saving ? <LoadingRing size={18} /> : t("common.save")}
          </button>
        </div>
      </dialog>
    </>
  );
}
