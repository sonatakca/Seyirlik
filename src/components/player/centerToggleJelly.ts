import { useCallback, useEffect, useRef, type PointerEvent } from "react";

/**
 * The centre play/pause disc behaves like jelly: it inflates into place like a
 * blown bubble (its height a moment behind its width) and deflates to leave; a
 * mouse over it swells it on a spring, a press sinks it evenly smaller for as
 * long as the finger stays, and letting go springs it back out with a wobble
 * (a toggle from the keyboard or the picture wobbles it too, keeping its
 * volume). Holding never distorts the icon: the jelly only shows once let go.
 *
 * Every motion is a damped spring sampled at 120 samples a second into a Web
 * Animation of a whole transform, so the compositor plays it at full rate and
 * no frame moves more than a few pixels. The four motions live on four nested
 * elements, so they compose instead of cancelling each other.
 *
 * None of them touches opacity: the disc's layers fade one by one in
 * PlayerOverlay, because an ancestor below full opacity cuts their backdrop
 * filter off from the picture until the fade ends.
 */

const SAMPLES_PER_SECOND = 120;
const HOVER_SCALE = 1.1;
/** How far a press sinks the disc; it stays there while held. */
export const PRESS_SINK = 0.9;
export const PRESS_SINK_MS = 140;
/** The wobble a release springs back out with, fading as the spring settles. */
const RELEASE_WOBBLE = 0.06;
const RELEASE_WOBBLE_RADIANS_PER_SECOND = 18;
const TOGGLE_SQUASH = 0.1;
/** A toggle right after a release is the release's own; it already wobbles. */
const RELEASE_OWNS_TOGGLE_MS = 450;

export interface Spring {
  stiffness: number;
  damping: number;
}

const HOVER_SPRING: Spring = { stiffness: 340, damping: 13 };
export const INFLATE_SPRING: Spring = { stiffness: 260, damping: 12 };
/** Where an entry starts: about a third of the disc's width, less of its height. */
export const INFLATE_FROM = -0.68;
const DEFLATED = "scale(0.52, 0.44)";
export const DEFLATE_MS = 230;
const WOBBLE_SPRING: Spring = { stiffness: 300, damping: 7.5 };
export const RELEASE_SPRING: Spring = { stiffness: 300, damping: 8 };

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

/** Width leads, height lags: a bubble being blown rather than a coin growing. */
export function inflated(progress: number) {
  return `scale(${1 + progress * 0.92}, ${1 + progress * 1.06})`;
}

export function squash(amount: number, progress: number) {
  const width = 1 + amount * progress;
  return `scale(${width}, ${1 / width})`;
}

export function playSamples(
  element: HTMLElement | null,
  samples: number[],
  toTransform: (sample: number, index: number, count: number) => string,
): Animation | null {
  if (!element || typeof element.animate !== "function") {
    return null;
  }

  return element.animate(
    samples.map((sample, index) => ({
      transform: toTransform(sample, index, samples.length),
    })),
    {
      duration: ((samples.length - 1) / SAMPLES_PER_SECOND) * 1000,
      easing: "linear",
      fill: "forwards",
    },
  );
}

export function renderedScale(element: HTMLElement | null): number | null {
  if (!element || typeof DOMMatrixReadOnly === "undefined") {
    return null;
  }

  return new DOMMatrixReadOnly(getComputedStyle(element).transform).a;
}

/** Shrinks a disc from wherever it is now to the size it inflates from. */
export function deflateElement(
  element: HTMLElement,
  durationMs: number,
): Animation | null {
  if (typeof element.animate !== "function") {
    return null;
  }

  const from = getComputedStyle(element).transform;
  return element.animate(
    [
      { transform: from === "none" ? "scale(1, 1)" : from },
      { transform: DEFLATED },
    ],
    {
      duration: durationMs,
      easing: "cubic-bezier(0.45, 0, 0.8, 0.3)",
      fill: "forwards",
    },
  );
}

export function useCenterToggleJelly({
  isPlaying,
  shown,
  disabled,
}: {
  isPlaying: boolean;
  /** Whether the disc is on screen; it inflates and deflates on a change. */
  shown: boolean;
  disabled: boolean;
}) {
  const swellRef = useRef<HTMLSpanElement>(null);
  const pressRef = useRef<HTMLSpanElement>(null);
  const wobbleRef = useRef<HTMLSpanElement>(null);
  const inflateElement = useRef<HTMLSpanElement | null>(null);
  const running = useRef<{
    inflate: Animation | null;
    swell: Animation | null;
    press: Animation | null;
    wobble: Animation | null;
  }>({ inflate: null, swell: null, press: null, wobble: null });
  const shownRef = useRef(shown);
  const disabledRef = useRef(disabled);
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

  const inflateFrom = useCallback((element: HTMLElement, progress: number) => {
    running.current.inflate?.cancel();
    running.current.inflate = playSamples(
      element,
      springSamples(progress, INFLATE_SPRING),
      inflated,
    );
  }, []);

  const deflate = useCallback((element: HTMLElement, durationMs: number) => {
    running.current.inflate?.cancel();
    running.current.inflate = deflateElement(element, durationMs);
  }, []);

  // The disc mounts again after every loading spell: it enters by inflating
  // if it is shown, and waits deflated if it is not.
  const inflateRef = useCallback(
    (element: HTMLSpanElement | null) => {
      inflateElement.current = element;

      if (!element || disabledRef.current) {
        return;
      }

      if (shownRef.current) {
        inflateFrom(element, INFLATE_FROM);
      } else {
        deflate(element, 0);
      }
    },
    [deflate, inflateFrom],
  );

  useEffect(() => {
    disabledRef.current = disabled;

    if (shownRef.current === shown) {
      return;
    }

    shownRef.current = shown;
    const element = inflateElement.current;

    if (!element || disabled) {
      return;
    }

    if (shown) {
      // An entry that interrupts an exit starts from the disc's size now.
      const width = renderedScale(element) ?? 1;
      inflateFrom(element, Math.max(INFLATE_FROM, (width - 1) / 0.92));
    } else {
      deflate(element, DEFLATE_MS);
    }
  }, [deflate, disabled, inflateFrom, shown]);

  const release = useCallback(() => {
    if (!isPressed.current) {
      return;
    }

    isPressed.current = false;
    releasedAt.current = performance.now();
    // Back out from however far it sank, wobbling as it settles round.
    const sunk = renderedScale(pressRef.current) ?? PRESS_SINK;
    running.current.press?.cancel();
    running.current.press = playSamples(
      pressRef.current,
      springSamples(1, RELEASE_SPRING),
      (progress, index, count) => {
        const scale = 1 + (sunk - 1) * progress;
        const wobble =
          RELEASE_WOBBLE *
          Math.sin(
            (index / SAMPLES_PER_SECOND) * RELEASE_WOBBLE_RADIANS_PER_SECOND,
          ) *
          (1 - index / Math.max(1, count - 1));
        return `scale(${scale * (1 + wobble)}, ${scale / (1 + wobble)})`;
      },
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
      // A press during the release wobble sinks from where the disc is now.
      const from = renderedScale(pressRef.current) ?? 1;
      running.current.press?.cancel();
      running.current.press = pressRef.current.animate(
        [
          { transform: `scale(${from})` },
          { transform: `scale(${PRESS_SINK})` },
        ],
        {
          duration: PRESS_SINK_MS,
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
      animations.inflate?.cancel();
      animations.swell?.cancel();
      animations.press?.cancel();
      animations.wobble?.cancel();
    };
  }, []);

  return {
    inflateRef,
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
