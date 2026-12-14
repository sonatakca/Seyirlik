import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSeekFeedback } from "./useSeekFeedback";

describe("seek feedback repeats", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("marks a seek that follows close on the last as repeated", () => {
    const { result } = renderHook(() =>
      useSeekFeedback({
        isPlaying: false,
        controlsShouldStayVisible: true,
        onHidePlayerChrome: () => {},
      }),
    );

    act(() => result.current.triggerSeekFeedback(5));
    expect(result.current.seekFeedback.forward.repeated).toBe(false);

    // A held key repeats every few tens of milliseconds.
    act(() => vi.advanceTimersByTime(40));
    act(() => result.current.triggerSeekFeedback(5));
    expect(result.current.seekFeedback.forward.repeated).toBe(true);
    expect(result.current.seekFeedback.forward.amount).toBe(10);

    // A seek on its own, after a pause, cross-fades its number again.
    act(() => vi.advanceTimersByTime(600));
    act(() => result.current.triggerSeekFeedback(5));
    expect(result.current.seekFeedback.forward.repeated).toBe(false);
  });
});
