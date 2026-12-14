// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { reapPlaybackRuntime } from "./playbackReaper";

function holderWith(sessions: Record<string, number>) {
  const live = new Map(
    Object.entries(sessions).map(([id, createdAtMs]) => [
      id,
      { createdAt: new Date(createdAtMs) },
    ]),
  );
  return {
    getActiveSessionIds: () => Array.from(live.keys()),
    getSession: (id: string) => live.get(id),
    stopSession: vi.fn(async (id: string) => {
      live.delete(id);
    }),
  };
}

function storeWith(expired: string[], activeRuntimeKeys: Array<string | null>) {
  return {
    expireIdle: vi.fn(async () => expired),
    listActive: vi.fn(async () =>
      activeRuntimeKeys.map((runtimeKey) => ({ runtimeKey }) as never),
    ),
  };
}

describe("reapPlaybackRuntime", () => {
  const now = Date.parse("2026-12-14T01:00:00Z");

  it("stops the process behind every row it ends", async () => {
    const holder = holderWith({ a: now - 600_000 });
    const store = storeWith(["a"], []);

    await expect(
      reapPlaybackRuntime({ store, holder, idleMs: 300_000, now }),
    ).resolves.toEqual(["a"]);
    expect(holder.stopSession).toHaveBeenCalledWith("a");
  });

  it("stops a process whose row someone else ended", async () => {
    // The 2026-12-13 leak: a worker ended the row and could stop nothing.
    const holder = holderWith({
      orphan: now - 600_000,
      watched: now - 600_000,
    });
    const store = storeWith([], ["watched", null]);

    await expect(
      reapPlaybackRuntime({ store, holder, idleMs: 300_000, now }),
    ).resolves.toEqual(["orphan"]);
    expect(holder.stopSession).toHaveBeenCalledTimes(1);
  });

  it("leaves a process alone while its row may still be being written", async () => {
    const holder = holderWith({ starting: now - 5_000 });
    const store = storeWith([], []);

    await expect(
      reapPlaybackRuntime({ store, holder, idleMs: 300_000, now }),
    ).resolves.toEqual([]);
    expect(holder.stopSession).not.toHaveBeenCalled();
  });
});
