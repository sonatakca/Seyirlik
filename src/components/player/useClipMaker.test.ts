import { describe, expect, it } from "vitest";
import { clampClipRange, initialClipRange } from "./useClipMaker";

describe("the clip window", () => {
  it("opens on the next half minute, or the last one near the end", () => {
    expect(initialClipRange(61.7, 3600)).toEqual({ start: 61, end: 91 });
    expect(initialClipRange(3590, 3600)).toEqual({ start: 3570, end: 3600 });
    expect(initialClipRange(5, 12)).toEqual({ start: 0, end: 12 });
  });

  it("stops a dragged edge at two minutes, leaving the other where it is", () => {
    expect(clampClipRange({ start: 0, end: 200 }, 3600, "end")).toEqual({
      start: 0,
      end: 120,
    });
    expect(clampClipRange({ start: 10, end: 200 }, 3600, "start")).toEqual({
      start: 80,
      end: 200,
    });
  });

  it("lets an edge set outright push the other one, never past two minutes", () => {
    expect(clampClipRange({ start: 0, end: 200 }, 3600, "end", true)).toEqual({
      start: 80,
      end: 200,
    });
    expect(
      clampClipRange({ start: 10, end: 200 }, 3600, "start", true),
    ).toEqual({
      start: 10,
      end: 130,
    });
  });

  it("keeps at least a second, and stays inside the title", () => {
    expect(clampClipRange({ start: 50, end: 40 }, 3600, "start")).toEqual({
      start: 39,
      end: 40,
    });
    expect(clampClipRange({ start: -5, end: 20 }, 3600, "start")).toEqual({
      start: 0,
      end: 20,
    });
    expect(clampClipRange({ start: 3590, end: 3620 }, 3600, "both")).toEqual({
      start: 3570,
      end: 3600,
    });
  });
});
