import { useEffect, useRef } from "react";
import {
  DEFLATE_MS,
  INFLATE_FROM,
  INFLATE_SPRING,
  deflateElement,
  inflated,
  playSamples,
  renderedScale,
  springSamples,
  squash,
} from "./centerToggleJelly";

/**
 * The seek bubbles are the play button's lens on either side of it: they
 * inflate and deflate the same way, and every seek nudges the jelly toward
 * the jump while a ripple runs through the lens from its back edge.
 *
 * Like the centre disc, nothing here fades an ancestor of the lens: its
 * layers fade on their own in PlayerOverlay, so the blur never drops out.
 */

const KICK_SPRING = { stiffness: 300, damping: 8 };
const KICK_SQUASH = 0.08;
const KICK_PX = 4;
const RIPPLE_MS = 700;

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
  const kickAnimation = useRef<Animation | null>(null);
  const wasVisible = useRef<boolean | null>(null);
  const lastPulse = useRef(pulse);
  const sign = direction === "backward" ? -1 : 1;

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

    kickAnimation.current?.cancel();
    kickAnimation.current = playSamples(
      wobbleRef.current,
      springSamples(1, KICK_SPRING),
      (progress) =>
        `translateX(${sign * KICK_PX * progress}px) ${squash(KICK_SQUASH, progress)}`,
    );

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
  }, [disabled, pulse, sign]);

  useEffect(
    () => () => {
      inflateAnimation.current?.cancel();
      kickAnimation.current?.cancel();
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
