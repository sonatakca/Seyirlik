import type { DatabasePool } from "../database/databasePool";
import { sendData } from "../api/envelope";
import type { RouteDefinition } from "../api/router";
import {
  MACHINE_STICKY_JOB_TYPES,
  WORKER_CAPABILITIES,
  type WorkerCapability,
} from "../tasks/workerRole";
import type { JobQueue } from "../tasks/jobQueue";
import { OwnApiError } from "../ownApiHandler";

/**
 * How long a machine may be silent before its queued encodes go to another
 * machine. Long enough that a laptop closed for the night keeps its place
 * (resuming from its own checkpoints is far cheaper than starting again),
 * short enough that a machine left off for days does not hold work hostage.
 */
export const ORPHAN_AFTER_MS = 12 * 60 * 60 * 1_000;

/**
 * The machines that work the queue, as each one last described itself.
 *
 * Every worker process writes its machine's row on a short heartbeat
 * (`MACHINE_HEARTBEAT_MS`). Nothing else writes it, and nothing deletes it: a
 * machine that is off is simply one whose row has stopped moving, and that is
 * exactly what placement and the pool view need to know about it. See
 * migration 055.
 */

/** How often a worker re-describes its machine. */
export const MACHINE_HEARTBEAT_MS = 15_000;

/**
 * A machine silent for this long is off.
 *
 * Four missed heartbeats. Long enough that a busy event loop or a slow
 * database write does not flicker a machine out of the pool, short enough
 * that work stops being offered to a laptop within a minute of its lid
 * closing.
 */
export const MACHINE_OFFLINE_AFTER_MS = 60_000;

export interface MachineDescription {
  name: string;
  capabilities: readonly WorkerCapability[];
  /** Lower is preferred; see `SEYIRLIK_WORKER_RANK`. */
  rank: number;
  platform: string;
  /** The video encoder this machine encodes with, once it has detected one. */
  encoder: string | null;
  release: string | null;
  freeScratchBytes: number | null;
  freeDownloadBytes: number | null;
  /** How many more media-lane jobs it would take now. */
  mediaSlotsFree: number | null;
  /** False while it should start no new long work (a laptop on battery). */
  accepting: boolean;
  sabnzbdUrl: string | null;
}

export interface MachineRecord extends MachineDescription {
  /**
   * Whether a person has this machine working. False is "freed": it takes
   * nothing new and its encodes are paused. Set only by `setEnabled`.
   */
  enabled: boolean;
  startedAt: Date;
  lastSeenAt: Date;
  online: boolean;
}

export interface MachineRegistry {
  /**
   * Writes this machine's row. `starting` also resets `started_at`, which is
   * how the pool view tells a machine that just came on from one that has
   * been on for days.
   */
  heartbeat(
    machine: MachineDescription,
    options?: { starting?: boolean },
  ): Promise<{ enabled: boolean }>;
  list(): Promise<MachineRecord[]>;
  /**
   * Puts a machine to work or frees it. False when no machine of that name
   * has ever announced itself.
   */
  setEnabled(name: string, enabled: boolean): Promise<boolean>;
}

interface RawMachineRow {
  name: string;
  capabilities: string[];
  rank: number;
  platform: string | null;
  encoder: string | null;
  release: string | null;
  free_scratch_bytes: string | null;
  free_download_bytes: string | null;
  media_slots_free: number | null;
  accepting: boolean;
  sabnzbd_url: string | null;
  enabled: boolean;
  started_at: Date;
  last_seen_at: Date;
  online: boolean;
}

function bytes(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function finiteOrNull(value: number | null): number | null {
  return value === null || !Number.isFinite(value) ? null : Math.round(value);
}

export function createMachineRegistry(pool: DatabasePool): MachineRegistry {
  return {
    async heartbeat(machine, { starting = false } = {}) {
      /*
       * `enabled` is read back rather than written: it is a person's choice,
       * and this row is the only place the machine learns it.
       */
      const result = await pool.query<{ enabled: boolean }>(
        `INSERT INTO workers (
           name, capabilities, rank, platform, encoder, release,
           free_scratch_bytes, free_download_bytes, media_slots_free,
           accepting, sabnzbd_url, started_at, last_seen_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), now())
         ON CONFLICT (name) DO UPDATE SET
           capabilities = EXCLUDED.capabilities,
           rank = EXCLUDED.rank,
           platform = EXCLUDED.platform,
           -- A heartbeat before detection has finished must not erase what
           -- an earlier one found.
           encoder = COALESCE(EXCLUDED.encoder, workers.encoder),
           release = EXCLUDED.release,
           free_scratch_bytes = EXCLUDED.free_scratch_bytes,
           free_download_bytes = EXCLUDED.free_download_bytes,
           media_slots_free = EXCLUDED.media_slots_free,
           accepting = EXCLUDED.accepting,
           sabnzbd_url = EXCLUDED.sabnzbd_url,
           started_at = CASE WHEN $12 THEN now() ELSE workers.started_at END,
           last_seen_at = now()
         RETURNING enabled`,
        [
          machine.name,
          [...machine.capabilities],
          Math.round(machine.rank),
          machine.platform.slice(0, 32),
          machine.encoder?.slice(0, 64) ?? null,
          machine.release?.slice(0, 64) ?? null,
          finiteOrNull(machine.freeScratchBytes),
          finiteOrNull(machine.freeDownloadBytes),
          finiteOrNull(machine.mediaSlotsFree),
          machine.accepting,
          machine.sabnzbdUrl?.slice(0, 256) ?? null,
          starting,
        ],
      );
      return { enabled: result.rows[0]?.enabled ?? true };
    },

    async setEnabled(name, enabled) {
      const result = await pool.query(
        `UPDATE workers SET enabled = $2 WHERE name = $1`,
        [name, enabled],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async list() {
      const result = await pool.query<RawMachineRow>(
        `SELECT name, capabilities, rank, platform, encoder, release,
                free_scratch_bytes::text AS free_scratch_bytes,
                free_download_bytes::text AS free_download_bytes,
                media_slots_free, accepting, sabnzbd_url, enabled, started_at,
                last_seen_at,
                last_seen_at > now() - make_interval(secs => $1) AS online
           FROM workers
          ORDER BY rank, name`,
        [MACHINE_OFFLINE_AFTER_MS / 1_000],
      );
      return result.rows.map((row) => ({
        name: row.name,
        capabilities: row.capabilities.filter((capability) =>
          (WORKER_CAPABILITIES as readonly string[]).includes(capability),
        ) as WorkerCapability[],
        rank: row.rank,
        platform: row.platform ?? "unknown",
        encoder: row.encoder,
        release: row.release,
        freeScratchBytes: bytes(row.free_scratch_bytes),
        freeDownloadBytes: bytes(row.free_download_bytes),
        mediaSlotsFree: row.media_slots_free,
        accepting: row.accepting,
        sabnzbdUrl: row.sabnzbd_url,
        enabled: row.enabled,
        startedAt: row.started_at,
        lastSeenAt: row.last_seen_at,
        online: row.online,
      }));
    },
  };
}

/** `SEYIRLIK_WORKER_RANK`: lower is preferred. Absent, 100. */
export function parseWorkerRank(value: string | undefined): number {
  const text = value?.trim();
  if (!text) return 100;
  const rank = Number(text);
  if (!Number.isInteger(rank) || rank < 0 || rank > 1000) {
    throw new Error(
      "SEYIRLIK_WORKER_RANK must be a whole number from 0 to 1000.",
    );
  }
  return rank;
}

/** The pool, for the processing page. */
export function createMachineRoutes({
  registry,
  queue,
}: {
  registry: Pick<MachineRegistry, "list">;
  queue: Pick<JobQueue, "releaseMachinePins">;
}): RouteDefinition[] {
  return [
    {
      /*
       * Moves a machine's waiting encodes to whichever machine takes them
       * next, without waiting for `ORPHAN_AFTER_MS`. What it had encoded is
       * on its own disk and is not carried over.
       */
      method: "POST",
      path: "/processing/machines/:name/release",
      access: "admin",
      handle: async (context) => {
        context.requirePrincipal();
        const name = String(context.params.name ?? "").trim();
        if (!name || name.length > 64) {
          throw new OwnApiError("VALIDATION_FAILED", "No such machine.", 422);
        }
        const released = await queue.releaseMachinePins({
          jobTypes: MACHINE_STICKY_JOB_TYPES,
          machine: name,
        });
        sendData(context.response, context.requestId, {
          released: released.length,
        });
      },
    },
    {
      method: "GET",
      path: "/processing/machines",
      access: "admin",
      handle: async (context) => {
        context.requirePrincipal();
        const machines = await registry.list();
        sendData(context.response, context.requestId, {
          machines: machines.map((machine) => ({
            name: machine.name,
            online: machine.online,
            capabilities: machine.capabilities,
            rank: machine.rank,
            platform: machine.platform,
            encoder: machine.encoder,
            release: machine.release,
            freeScratchBytes: machine.freeScratchBytes,
            freeDownloadBytes: machine.freeDownloadBytes,
            mediaSlotsFree: machine.mediaSlotsFree,
            accepting: machine.accepting,
            enabled: machine.enabled,
            startedAt: machine.startedAt.toISOString(),
            lastSeenAt: machine.lastSeenAt.toISOString(),
          })),
        });
      },
    },
  ];
}
