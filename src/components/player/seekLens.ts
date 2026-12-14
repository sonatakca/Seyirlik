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
 * The number's size as a share of the bubble, so the widest text still fits
 * inside the arrow's ring: digits are about 0.6em wide and colons 0.3em.
 */
export function seekAmountScale(text: string) {
  const colons = text.split(":").length - 1;
  const digits = text.length - colons;
  return Math.min(0.2, 0.4 / (digits * 0.6 + colons * 0.3));
}
