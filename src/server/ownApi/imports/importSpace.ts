/**
 * Whether an import may copy its bytes without eating the site's reserve.
 *
 * The library is a Drive mount whose write-back cache sits on the same local
 * disk as Postgres and the server's own working files. A copied download is
 * held there in full until it has uploaded, and a dirty cache entry cannot be
 * evicted, so a 30 GB import can take the disk below what the site needs to
 * answer at all. The reserve is the room no import may spend.
 */
import { statfs } from "node:fs/promises";

export const DEFAULT_IMPORT_RESERVE_BYTES = 30 * 1024 ** 3;

/** How long an import that does not fit waits before asking again. */
export const IMPORT_SPACE_RETRY_MS = 10 * 60_000;

export interface ImportSpaceCheckOptions {
  /** A path on the volume the copy lands on: the mount's cache disk. */
  readonly volumePath: string;
  readonly reserveBytes?: number;
  /** For tests. Null when the volume cannot be measured. */
  readonly freeBytes?: (path: string) => Promise<number | null>;
}

/** Null when the copy fits; otherwise why it has to wait. */
export type ImportSpaceCheck = (bytes: number) => Promise<string | null>;

async function measureFreeBytes(path: string): Promise<number | null> {
  try {
    const stats = await statfs(path);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function createImportSpaceCheck({
  volumePath,
  reserveBytes = DEFAULT_IMPORT_RESERVE_BYTES,
  freeBytes = measureFreeBytes,
}: ImportSpaceCheckOptions): ImportSpaceCheck {
  return async (bytes) => {
    const free = await freeBytes(volumePath);
    // A volume that cannot be measured is not proof of a full one; the copy
    // itself still reports a real disk-full.
    if (free === null) return null;
    if (free - bytes >= reserveBytes) return null;
    return (
      `Waiting for disk space: this import needs ${gigabytes(bytes)}, ` +
      `${gigabytes(free)} is free, and ${gigabytes(reserveBytes)} stays ` +
      `free for the site.`
    );
  };
}
