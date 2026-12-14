import { describe, expect, it } from "vitest";
import { formatSeekAmount, seekAmountScale } from "./seekLens";

describe("seek bubble number", () => {
  it("shows seconds under a minute, then minutes and hours", () => {
    expect(formatSeekAmount(10)).toBe("10");
    expect(formatSeekAmount(59)).toBe("59");
    expect(formatSeekAmount(60)).toBe("1:00");
    expect(formatSeekAmount(1150)).toBe("19:10");
    expect(formatSeekAmount(3725)).toBe("1:02:05");
  });

  it("shrinks long totals to stay inside the arrow's ring", () => {
    // About 0.6em a digit and 0.3em a colon must fit in 40% of the bubble.
    for (const seconds of [10, 90, 1150, 3725, 36000]) {
      const text = formatSeekAmount(seconds);
      const colons = text.split(":").length - 1;
      const width =
        seekAmountScale(text) * ((text.length - colons) * 0.6 + colons * 0.3);
      expect(width).toBeLessThanOrEqual(0.4 + 1e-9);
    }
    expect(seekAmountScale("10")).toBe(0.2);
  });
});
