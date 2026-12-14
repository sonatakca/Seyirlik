import { useCallback, useEffect, useRef, type PointerEvent } from "react";

/**
 * The centre play/pause disc behaves like jelly: a mouse over it swells it on a
 * spring, a press squashes it flat and wide, and letting go (or a toggle from
 * the keyboard or the picture) sets it wobbling while it keeps its volume.
 *
 * Every motion is a damped spring sampled at 120 samples a second into a Web
 * Animation of a whole transform, so the compositor plays it at full rate and
 * no frame moves more than a few pixels. The three motions live on three
 * nested elements, so a swell, a squash and a wobble compose instead of
 * cancelling each other.
 */

const SAMPLES_PER_SECOND = 120;
const HOVER_SCALE = 1.1;
/** How far a press widens the disc; its height shrinks to keep the volume. */
const PRESS_SQUASH = 0.13;
const TOGGLE_SQUASH = 0.1;
/** A toggle right after a release is the release's own; it already wobbles. */
const RELEASE_OWNS_TOGGLE_MS = 450;

interface Spring {
  stiffness: number;
  damping: number;
}

const HOVER_SPRING: Spring = { stiffness: 340, damping: 13 };
const WOBBLE_SPRING: Spring = { stiffness: 300, damping: 7.5 };

/**
 * Samples a unit-mass damped spring from `from` (at rest velocity) to 0 until
 * it settles, one value per 120th of a second. The last value is exactly 0.
 */
export function springSamples(from: number, { stiffness, damping }: Spring) {
  const steps = 4;
  const dt = 1 / SAMPLES_PER_SECOND / steps;
  const samples = [from];
  let x = from;
  let v = 0;

  for (let frame = 0; frame < 3 * SAMPLES_PER_SECOND; frame += 1) {
    for (let step = 0; step < steps; step += 1) {
      v += (-stiffness * x - damping * v) * dt;
      x += v * dt;
    }

    samples.push(x);

    if (Math.abs(x) < 0.0015 && Math.abs(v) < 0.02) {
      break;
    }
  }

  samples[samples.length - 1] = 0;
  return samples;
}

function squash(amount: number, progress: number) {
  const width = 1 + amount * progress;
  return `scale(${width}, ${1 / width})`;
}

function playSamples(
  element: HTMLElement | null,
  samples: number[],
  toTransform: (sample: number) => string,
): Animation | null {
  if (!element || typeof element.animate !== "function") {
    return null;
  }

  return element.animate(
    samples.map((sample) => ({ transform: toTransform(sample) })),
    {
      duration: ((samples.length - 1) / SAMPLES_PER_SECOND) * 1000,
      easing: "linear",
      fill: "forwards",
    },
  );
}

function renderedScale(element: HTMLElement | null): number | null {
  if (!element || typeof DOMMatrixReadOnly === "undefined") {
    return null;
  }

  return new DOMMatrixReadOnly(getComputedStyle(element).transform).a;
}

export function useCenterToggleJelly({
  isPlaying,
  disabled,
}: {
  isPlaying: boolean;
  disabled: boolean;
}) {
  const swellRef = useRef<HTMLSpanElement>(null);
  const pressRef = useRef<HTMLSpanElement>(null);
  const wobbleRef = useRef<HTMLSpanElement>(null);
  const running = useRef<{
    swell: Animation | null;
    press: Animation | null;
    wobble: Animation | null;
  }>({ swell: null, press: null, wobble: null });
  const swellScale = useRef(1);
  const isPressed = useRef(false);
  const releasedAt = useRef(Number.NEGATIVE_INFINITY);

  const swellTo = useCallback((target: number) => {
    if (swellScale.current === target) {
      return;
    }

    // A swell that turns back halfway starts from where the disc is now.
    const from = renderedScale(swellRef.current) ?? swellScale.current;
    running.current.swell?.cancel();
    running.current.swell = playSamples(
      swellRef.current,
      springSamples(from - target, HOVER_SPRING),
      (offset) => `scale(${target + offset})`,
    );
    swellScale.current = target;
  }, []);

  const release = useCallback(() => {
    if (!isPressed.current) {
      return;
    }

    isPressed.current = false;
    releasedAt.current = performance.now();
    running.current.press?.cancel();
    running.current.press = playSamples(
      pressRef.current,
      springSamples(1, WOBBLE_SPRING),
      (progress) => squash(PRESS_SQUASH, progress),
    );
  }, []);

  const onPointerEnter = useCallback(
    (event: PointerEvent) => {
      // A finger has no hover: swelling under it would only lag the press.
      if (!disabled && event.pointerType === "mouse") {
        swellTo(HOVER_SCALE);
      }
    },
    [disabled, swellTo],
  );

  const onPointerLeave = useCallback(() => {
    swellTo(1);
    release();
  }, [release, swellTo]);

  const onPointerDown = useCallback(
    (event: PointerEvent) => {
      if (disabled || event.button !== 0 || !pressRef.current?.animate) {
        return;
      }

      isPressed.current = true;
      running.current.press?.cancel();
      running.current.press = pressRef.current.animate(
        [
          { transform: squash(PRESS_SQUASH, 0) },
          { transform: squash(PRESS_SQUASH, 1) },
        ],
        {
          duration: 120,
          easing: "cubic-bezier(0.33, 1, 0.68, 1)",
          fill: "forwards",
        },
      );
    },
    [disabled],
  );

  const wasPlaying = useRef(isPlaying);
  useEffect(() => {
    if (wasPlaying.current === isPlaying) {
      return;
    }

    wasPlaying.current = isPlaying;

    if (
      disabled ||
      performance.now() - releasedAt.current < RELEASE_OWNS_TOGGLE_MS
    ) {
      return;
    }

    running.current.wobble?.cancel();
    running.current.wobble = playSamples(
      wobbleRef.current,
      springSamples(0.8, WOBBLE_SPRING),
      (progress) => squash(TOGGLE_SQUASH, progress),
    );
  }, [disabled, isPlaying]);

  useEffect(() => {
    const animations = running.current;

    return () => {
      animations.swell?.cancel();
      animations.press?.cancel();
      animations.wobble?.cancel();
    };
  }, []);

  return {
    swellRef,
    pressRef,
    wobbleRef,
    onPointerEnter,
    onPointerLeave,
    onPointerDown,
    onPointerUp: release,
    onPointerCancel: release,
  };
}
