import { describe, expect, it } from "vitest";
import {
  SEEK_ICON_SHARE,
  formatSeekAmount,
  seekAmountFontSize,
} from "./seekLens";

describe("seek bubble number", () => {
  it("shows seconds under a minute, then minutes and hours", () => {
    expect(formatSeekAmount(10)).toBe("10");
    expect(formatSeekAmount(59)).toBe("59");
    expect(formatSeekAmount(60)).toBe("1:00");
    expect(formatSeekAmount(1150)).toBe("19:10");
    expect(formatSeekAmount(3725)).toBe("1:02:05");
  });

  it("keeps the number's box inside the arrow's ring and under its head", () => {
    // The ring's inside edge is 8.2 of the icon's 24 units from the centre,
    // and the arrowhead's bar comes down to 3.2 units above it.
    for (const bubble of [64, 80]) {
      const unit = (bubble * SEEK_ICON_SHARE) / 24;
      // Measured widths per em: "15", "4:00", "10:00", "1:03:20", with
      // room for wider digits than Chrome's.
      for (const widthPerEm of [1.2, 2.1, 2.4, 2.8, 3.3, 3.8, 4.4]) {
        const size = seekAmountFontSize(bubble, widthPerEm);
        const halfWidth = (size * widthPerEm) / 2;
        const halfHeight = size * 0.37;
        expect(Math.hypot(halfWidth, halfHeight)).toBeLessThan(8.2 * unit);
        expect(halfHeight).toBeLessThan(3.2 * unit);
      }
    }
  });

  it("keeps seconds at the size they always had", () => {
    expect(seekAmountFontSize(80, 1.2)).toBeCloseTo(16.1, 0);
    expect(seekAmountFontSize(80, 2.4)).toBeLessThan(13);
  });
});
