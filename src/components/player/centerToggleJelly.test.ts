import { describe, expect, it } from "vitest";
import { springSamples } from "./centerToggleJelly";

describe("springSamples", () => {
  it("starts where it is told, overshoots, and lands exactly at rest", () => {
    const samples = springSamples(1, { stiffness: 300, damping: 7.5 });

    expect(samples[0]).toBe(1);
    expect(samples.at(-1)).toBe(0);
    // An underdamped jelly swings past rest before it settles.
    expect(Math.min(...samples)).toBeLessThan(-0.2);
  });

  it("never steps more than a few pixels of an 80 px disc per frame", () => {
    for (const [from, spring] of [
      [1, { stiffness: 300, damping: 7.5 }],
      [-0.1, { stiffness: 340, damping: 13 }],
    ] as const) {
      const samples = springSamples(from, spring);
      const largestStep = Math.max(
        ...samples
          .slice(1)
          .map((value, index) => Math.abs(value - samples[index])),
      );

      // A press squash of 0.13 per unit: 80 px × 0.13 × step stays under 2 px.
      expect(80 * 0.13 * largestStep).toBeLessThan(2);
    }
  });
});
