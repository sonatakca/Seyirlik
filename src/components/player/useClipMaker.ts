import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { OwnApiClientError } from "../../api/ownApi/client";
import {
  MAX_CLIP_SECONDS,
  MIN_CLIP_SECONDS,
  createClip,
  deleteClip,
  getOwnClip,
  type ClipDto,
  type ClipLifetime,
  type ClipVisibility,
} from "../../lib/clipsApi";
import { isAdministrator } from "../../lib/authStorage";
import type { TranslationKey } from "../../i18n/translations";

/** A clip opens on the next half minute from wherever the film is. */
const DEFAULT_CLIP_SECONDS = 30;
const POLL_MS = 1_500;

export interface ClipRange {
  start: number;
  end: number;
}

export type ClipMakerPhase =
  | { phase: "editing" }
  | { phase: "submitting" }
  | { phase: "encoding"; clip: ClipDto }
  | { phase: "ready"; clip: ClipDto }
  | { phase: "failed"; reason: TranslationKey };

/**
 * Holds the window inside the title and to the clip limits. `moved` says which
 * edge the viewer is moving. A dragged edge stops at the longest clip; only an
 * edge set outright (`push`, from the playhead buttons) pushes the other along.
 */
export function clampClipRange(
  range: ClipRange,
  duration: number,
  moved: "start" | "end" | "both",
  push = false,
): ClipRange {
  const length = duration > 0 ? duration : Number.POSITIVE_INFINITY;
  let { start, end } = range;
  if (moved === "both") {
    const span = Math.min(
      Math.max(end - start, MIN_CLIP_SECONDS),
      MAX_CLIP_SECONDS,
    );
    start = Math.min(Math.max(0, start), Math.max(0, length - span));
    return { start, end: Math.min(length, start + span) };
  }
  start = Math.max(0, Math.min(start, length));
  end = Math.max(0, Math.min(end, length));
  if (moved === "start") {
    start = Math.min(start, Math.max(0, end - MIN_CLIP_SECONDS));
    if (end - start > MAX_CLIP_SECONDS) {
      if (push) end = start + MAX_CLIP_SECONDS;
      else start = end - MAX_CLIP_SECONDS;
    }
  } else {
    end = Math.max(end, Math.min(length, start + MIN_CLIP_SECONDS));
    if (end - start > MAX_CLIP_SECONDS) {
      if (push) start = end - MAX_CLIP_SECONDS;
      else end = start + MAX_CLIP_SECONDS;
    }
  }
  return { start, end };
}

/** The window a clip opens with: the next half minute, or the last one. */
export function initialClipRange(at: number, duration: number): ClipRange {
  const start = Math.max(0, Math.floor(at));
  if (duration > 0 && start + DEFAULT_CLIP_SECONDS > duration) {
    const end = Math.floor(duration);
    return { start: Math.max(0, end - DEFAULT_CLIP_SECONDS), end };
  }
  return { start, end: start + DEFAULT_CLIP_SECONDS };
}

function failureReason(clip: ClipDto): TranslationKey {
  switch (clip.failure) {
    case "source-unavailable":
      return "clips.failedSource";
    case "low-disk":
      return "clips.failedSpace";
    default:
      return "clips.failedEncode";
  }
}

function requestFailureReason(error: unknown): TranslationKey {
  if (error instanceof OwnApiClientError) {
    if (error.code === "CLIP_QUEUE_FULL") return "clips.errorQueueFull";
    if (error.code === "CLIP_STORAGE_FULL") return "clips.failedSpace";
    if (error.status === 404) return "clips.failedSource";
  }
  return "clips.errorGeneric";
}

interface ClipMakerOptions {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** Held by the player, which keeps its chrome up while the panel is open. */
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  playSessionId: string | undefined;
  duration: number;
  audioStreamIndex: number | null;
  subtitleStreamIndex: number | null;
  seekTo: (seconds: number) => void;
  togglePlay: () => void;
}

/**
 * Cutting a scene from what is playing: the window, the encode the server
 * does, and following it until there is a file and a link.
 *
 * Lives with the player rather than the panel, so closing the panel while a
 * clip encodes and opening it again finds the same clip.
 */
export function useClipMaker({
  videoRef,
  isOpen,
  setIsOpen,
  playSessionId,
  duration,
  audioStreamIndex,
  subtitleStreamIndex,
  seekTo,
  togglePlay,
}: ClipMakerOptions) {
  const [range, setRangeState] = useState<ClipRange>({ start: 0, end: 30 });
  const [caption, setCaption] = useState("");
  // A week for everyone; an administrator may choose longer.
  const [lifetime, setLifetime] = useState<ClipLifetime>("7d");
  const [visibility, setVisibility] = useState<ClipVisibility>("unlisted");
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [state, setState] = useState<ClipMakerPhase>({ phase: "editing" });
  const previewStopRef = useRef<(() => void) | null>(null);
  const durationRef = useRef(duration);
  const stateRef = useRef(state);
  // Read by the callbacks below without making them change with every frame.
  useEffect(() => {
    durationRef.current = duration;
    stateRef.current = state;
  });

  const stopPreview = useCallback(() => {
    previewStopRef.current?.();
    previewStopRef.current = null;
  }, []);

  const setRange = useCallback(
    (next: ClipRange, moved: "start" | "end" | "both", push = false) => {
      setRangeState(clampClipRange(next, durationRef.current, moved, push));
    },
    [],
  );

  const open = useCallback(() => {
    setIsOpen(true);
    // A clip being made, made or refused stays up until the viewer starts another.
    if (stateRef.current.phase === "editing") {
      const at = videoRef.current?.currentTime ?? 0;
      setRangeState(initialClipRange(at, durationRef.current));
    }
  }, [setIsOpen, videoRef]);

  const close = useCallback(() => {
    stopPreview();
    setIsOpen(false);
  }, [setIsOpen, stopPreview]);

  const startOver = useCallback(() => {
    stopPreview();
    const at = videoRef.current?.currentTime ?? 0;
    setRangeState(initialClipRange(at, durationRef.current));
    setCaption("");
    setVisibility("unlisted");
    setState({ phase: "editing" });
  }, [stopPreview, videoRef]);

  /** After a refusal: the same window and caption, to try again. */
  const backToEditing = useCallback(() => {
    setState({ phase: "editing" });
  }, []);

  /** Plays the window once, from its start, and pauses at its end. */
  const preview = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    stopPreview();
    const { start, end } = range;
    seekTo(start);
    if (video.paused) togglePlay();
    const onTime = () => {
      if (video.currentTime >= end) {
        stopPreview();
        if (!video.paused) togglePlay();
      } else if (video.currentTime < start - 2) {
        // The viewer went somewhere else: the preview is over.
        stopPreview();
      }
    };
    video.addEventListener("timeupdate", onTime);
    previewStopRef.current = () =>
      video.removeEventListener("timeupdate", onTime);
  }, [range, seekTo, stopPreview, togglePlay, videoRef]);

  const submit = useCallback(async () => {
    if (!playSessionId || state.phase === "submitting") return;
    stopPreview();
    setState({ phase: "submitting" });
    try {
      const clip = await createClip({
        visibility,
        sessionId: playSessionId,
        startMs: Math.round(range.start * 1000),
        endMs: Math.round(range.end * 1000),
        caption: caption.trim() || null,
        audioStreamIndex,
        subtitleStreamIndex: burnSubtitles ? subtitleStreamIndex : null,
        lifetime: isAdministrator() ? lifetime : "7d",
      });
      setState(
        clip.status === "ready"
          ? { phase: "ready", clip }
          : { phase: "encoding", clip },
      );
    } catch (error) {
      console.warn("[Seyirlik Player] Could not cut the clip", error);
      setState({ phase: "failed", reason: requestFailureReason(error) });
    }
  }, [
    audioStreamIndex,
    burnSubtitles,
    caption,
    lifetime,
    visibility,
    playSessionId,
    range,
    state.phase,
    stopPreview,
    subtitleStreamIndex,
  ]);

  const encodingClipId = state.phase === "encoding" ? state.clip.id : null;
  useEffect(() => {
    if (!encodingClipId) return undefined;
    let cancelled = false;
    let timer = 0;
    const poll = async () => {
      try {
        const clip = await getOwnClip(encodingClipId);
        if (cancelled) return;
        if (clip.status === "ready") {
          setState({ phase: "ready", clip });
          return;
        }
        if (clip.status === "failed") {
          setState({ phase: "failed", reason: failureReason(clip) });
          return;
        }
        setState({ phase: "encoding", clip });
      } catch (error) {
        if (cancelled) return;
        if (error instanceof OwnApiClientError && error.status === 404) {
          setState({ phase: "failed", reason: "clips.failedEncode" });
          return;
        }
      }
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    timer = window.setTimeout(() => void poll(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [encodingClipId]);

  const remove = useCallback(async () => {
    if (state.phase !== "ready" && state.phase !== "encoding") return;
    try {
      await deleteClip(state.clip.id);
    } catch (error) {
      console.warn("[Seyirlik Player] Could not delete the clip", error);
    }
    startOver();
  }, [startOver, state]);

  useEffect(() => stopPreview, [stopPreview]);

  return {
    isOpen,
    open,
    close,
    range,
    setRange,
    caption,
    setCaption,
    burnSubtitles,
    setBurnSubtitles,
    canBurnSubtitles: subtitleStreamIndex !== null,
    lifetime,
    setLifetime,
    visibility,
    setVisibility,
    canChooseLifetime: isAdministrator(),
    state,
    preview,
    submit,
    startOver,
    backToEditing,
    remove,
    canCut: Boolean(playSessionId),
  };
}

export type ClipMaker = ReturnType<typeof useClipMaker>;
