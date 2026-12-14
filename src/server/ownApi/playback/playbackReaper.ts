import type { PlaybackSessionStore } from "./playbackSessionStore";

/**
 * Ends idle playback sessions and stops the FFmpeg processes behind them.
 *
 * Only the process that serves playback may run this, because only it holds
 * the processes. The rows are shared by every machine in the pool, and a
 * worker that ended a row could stop nothing: the web server's FFmpeg kept
 * remuxing a whole 4K film into generated storage, with nobody left who would
 * ever remove it. On 2026-12-13 five of those filled the server's C: and
 * PostgreSQL stopped, which took the whole site down.
 *
 * The second pass is for a row ended by anyone else, such as a worker still on
 * an older release, or a path that ends sessions without knowing about
 * processes. A process whose row is no longer active is stopped here, so the
 * outcome no longer depends on which machine ended the row.
 */
export interface PlaybackRuntimeHolder {
  getActiveSessionIds(): string[];
  getSession(sessionId: string): { createdAt: Date } | undefined;
  stopSession(sessionId: string): Promise<void>;
}

/**
 * A process is registered before its row is written, so a young process
 * without a row is still starting, not abandoned.
 */
export const PLAYBACK_RUNTIME_ADOPTION_GRACE_MS = 2 * 60_000;

export async function reapPlaybackRuntime({
  store,
  holder,
  idleMs,
  now = Date.now(),
  graceMs = PLAYBACK_RUNTIME_ADOPTION_GRACE_MS,
}: {
  store: Pick<PlaybackSessionStore, "expireIdle" | "listActive">;
  holder: PlaybackRuntimeHolder;
  idleMs: number;
  now?: number;
  graceMs?: number;
}): Promise<string[]> {
  const stopped: string[] = [];

  for (const key of await store.expireIdle(idleMs)) {
    await holder.stopSession(key).catch(() => undefined);
    stopped.push(key);
  }

  const live = new Set(
    (await store.listActive())
      .map((session) => session.runtimeKey)
      .filter((key): key is string => key !== null),
  );
  for (const key of holder.getActiveSessionIds()) {
    if (live.has(key)) continue;
    const runtime = holder.getSession(key);
    if (!runtime || now - runtime.createdAt.getTime() < graceMs) continue;
    await holder.stopSession(key).catch(() => undefined);
    stopped.push(key);
  }

  return stopped;
}
