import { useCallback, useEffect, useRef } from "react";
import {
  DEFLATE_MS,
  INFLATE_FROM,
  INFLATE_SPRING,
  PRESS_SINK,
  PRESS_SINK_MS,
  RELEASE_SPRING,
  deflateElement,
  inflated,
  playSamples,
  springSamples,
  renderedScale,
} from "./centerToggleJelly";

/**
 * The seek bubbles are the play button's lens on either side of it: they
 * inflate and deflate the same way, and every seek runs a ripple through the
 * lens from its back edge. A seek sinks the bubble like a press on the play
 * button: evenly smaller and nudged toward the jump, for as long as the seeks
 * keep coming or the arrow key is held, then it springs back out from
 * wherever it sank. It only ever scales evenly, so the arrow and the number
 * are never squashed, however fast the seeks repeat.
 *
 * Like the centre disc, nothing here fades an ancestor of the lens: its
 * layers fade on their own in PlayerOverlay, so the blur never drops out.
 */

const NUDGE_PX = 4;
const RIPPLE_MS = 700;
/** As long as the lens layers' own fade on leaving. */
const RIPPLE_HIDE_MS = 200;
/** A seek with no key held (a tap, a click) lets go this long after it. */
const RELEASE_IDLE_MS = 160;
const SEEK_KEYS = new Set(["ArrowLeft", "ArrowRight"]);

function renderedOffset(element: HTMLElement) {
  if (typeof DOMMatrixReadOnly === "undefined") {
    return 0;
  }

  return new DOMMatrixReadOnly(getComputedStyle(element).transform).e;
}

/**
 * A ripple still running when the bubble hides fades out on its own element,
 * in step with the lens layers: its clip is not a fading layer (see
 * PlayerOverlay).
 */
function fadeOutRipples(clip: HTMLElement | null) {
  for (const ripple of Array.from(clip?.children ?? [])) {
    if (!(ripple instanceof HTMLElement) || typeof ripple.animate !== "function") {
      ripple.remove();
      continue;
    }

    ripple.animate(
      [{ opacity: getComputedStyle(ripple).opacity }, { opacity: 0 }],
      { duration: RIPPLE_HIDE_MS, easing: "linear", fill: "forwards" },
    ).onfinish = () => ripple.remove();
  }
}

export function useSeekLens({
  visible,
  pulse,
  direction,
  disabled,
}: {
  visible: boolean;
  /** Rises by one on every seek this side shows. */
  pulse: number;
  direction: "backward" | "forward";
  disabled: boolean;
}) {
  const inflateRef = useRef<HTMLSpanElement>(null);
  const wobbleRef = useRef<HTMLSpanElement>(null);
  const rippleRef = useRef<HTMLSpanElement>(null);
  const inflateAnimation = useRef<Animation | null>(null);
  const sinkAnimation = useRef<Animation | null>(null);
  const isSunk = useRef(false);
  const isKeyHeld = useRef(false);
  const releaseTimer = useRef<number | null>(null);
  const wasVisible = useRef<boolean | null>(null);
  const lastPulse = useRef(pulse);
  const sign = direction === "backward" ? -1 : 1;

  const release = useCallback(() => {
    if (releaseTimer.current !== null) {
      window.clearTimeout(releaseTimer.current);
      releaseTimer.current = null;
    }

    const element = wobbleRef.current;

    if (!isSunk.current || !element) {
      return;
    }

    isSunk.current = false;
    // Back out from however far it sank, overshooting a little, evenly.
    const scale = renderedScale(element) ?? PRESS_SINK;
    const offset = renderedOffset(element);
    sinkAnimation.current?.cancel();
    sinkAnimation.current = playSamples(
      element,
      springSamples(1, RELEASE_SPRING),
      (progress) =>
        `translateX(${offset * progress}px) scale(${1 + (scale - 1) * progress})`,
    );
  }, []);

  const sink = useCallback(() => {
    const element = wobbleRef.current;

    if (releaseTimer.current !== null) {
      window.clearTimeout(releaseTimer.current);
      releaseTimer.current = null;
    }

    if (!isKeyHeld.current) {
      releaseTimer.current = window.setTimeout(release, RELEASE_IDLE_MS);
    }

    if (isSunk.current || !element || typeof element.animate !== "function") {
      return;
    }

    isSunk.current = true;
    // A seek during the spring back sinks from where the bubble is now.
    const from = `translateX(${renderedOffset(element)}px) scale(${
      renderedScale(element) ?? 1
    })`;
    sinkAnimation.current?.cancel();
    sinkAnimation.current = element.animate(
      [
        { transform: from },
        { transform: `translateX(${sign * NUDGE_PX}px) scale(${PRESS_SINK})` },
      ],
      {
        duration: PRESS_SINK_MS,
        easing: "cubic-bezier(0.33, 1, 0.68, 1)",
        fill: "forwards",
      },
    );
  }, [release, sign]);

  useEffect(() => {
    const element = inflateRef.current;
    const first = wasVisible.current === null;

    if (wasVisible.current === visible || !element) {
      return;
    }

    wasVisible.current = visible;
    inflateAnimation.current?.cancel();

    if (disabled) {
      inflateAnimation.current = null;
      return;
    }

    if (visible) {
      // A seek that interrupts the exit inflates from the size it is now.
      const width = first ? null : renderedScale(element);
      inflateAnimation.current = playSamples(
        element,
        springSamples(
          width === null
            ? INFLATE_FROM
            : Math.max(INFLATE_FROM, (width - 1) / 0.92),
          INFLATE_SPRING,
        ),
        inflated,
      );
    } else {
      inflateAnimation.current = deflateElement(
        element,
        first ? 0 : DEFLATE_MS,
      );
      fadeOutRipples(rippleRef.current);
    }
  }, [disabled, visible]);

  useEffect(() => {
    if (pulse === lastPulse.current) {
      return;
    }

    lastPulse.current = pulse;

    if (disabled || pulse === 0) {
      return;
    }

    sink();
    const clip = rippleRef.current;

    if (!clip || typeof clip.animate !== "function") {
      return;
    }

    const size = clip.offsetWidth;
    const ripple = document.createElement("span");
    ripple.className = "seyirlik-seek-lens-ripple";
    // From the edge behind the jump, running toward it.
    ripple.style.left = `${size / 2 - sign * size * 0.5}px`;
    ripple.style.top = `${size / 2}px`;
    clip.append(ripple);
    ripple.animate(
      [
        { transform: "scale(0.05)", opacity: 0.9 },
        { transform: "scale(1)", opacity: 0 },
      ],
      {
        duration: RIPPLE_MS,
        easing: "cubic-bezier(0.22, 0.8, 0.36, 1)",
        fill: "forwards",
      },
    ).onfinish = () => ripple.remove();
  }, [disabled, pulse, sign, sink]);

  // Held: stay down until the key comes up. Otherwise let go once the seeks
  // stop coming.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (SEEK_KEYS.has(event.key)) {
        isKeyHeld.current = true;
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (SEEK_KEYS.has(event.key)) {
        isKeyHeld.current = false;
        release();
      }
    };
    const onBlur = () => {
      isKeyHeld.current = false;
      release();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [release]);

  useEffect(
    () => () => {
      inflateAnimation.current?.cancel();
      sinkAnimation.current?.cancel();
      if (releaseTimer.current !== null) {
        window.clearTimeout(releaseTimer.current);
      }
    },
    [],
  );

  return { inflateRef, wobbleRef, rippleRef };
}

/**
 * A seek total as the bubble shows it: seconds up to a minute, then m:ss and
 * h:mm:ss, so a held arrow key never grows a four-digit number.
 */
export function formatSeekAmount(seconds: number) {
  const total = Math.max(0, Math.round(seconds));

  if (total < 60) {
    return String(total);
  }

  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");

  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}`
    : `${minutes}:${rest}`;
}

/**
 * The arrow is lucide's rotate icon drawn at this share of the bubble (see
 * `.seyirlik-seek-feedback__icon svg`). In its 24-unit box the ring is a circle
 * of radius 9 with a 1.6 stroke, and the arrowhead's bar runs across the
 * inside 4 units above the centre, from 4 to 9 units out.
 */
export const SEEK_ICON_SHARE = 0.62;
/** Clear of the ring's inner edge (8.2) by a unit. */
const RING_FIT_RADIUS = 7.2;
/** Clear of the arrowhead bar's lower edge (3.2). */
const BAR_FIT_HALF_HEIGHT = 2.9;
/** Seconds keep the size they always had. */
const LARGEST_UNITS = 7.8;
/** Half a digit's visible height, in em (cap height is about 0.72em). */
const DIGIT_HALF_HEIGHT_EM = 0.37;

/**
 * The number's font size in px so its whole box sits inside the arrow's ring
 * and under the arrowhead. `widthPerEm` is the text's measured width at a
 * 1px font, so wide Safari digits and colons are fitted as drawn rather than
 * guessed from the character count.
 */
export function seekAmountFontSize(bubblePx: number, widthPerEm: number) {
  const unit = (bubblePx * SEEK_ICON_SHARE) / 24;
  const halfWidth = widthPerEm / 2;
  const cornerFit =
    RING_FIT_RADIUS /
    Math.hypot(halfWidth, DIGIT_HALF_HEIGHT_EM);
  const barFit = BAR_FIT_HALF_HEIGHT / DIGIT_HALF_HEIGHT_EM;
  return unit * Math.min(LARGEST_UNITS, cornerFit, barFit);
}
