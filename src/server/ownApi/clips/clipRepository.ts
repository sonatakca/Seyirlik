import type { DatabasePool } from "../database/databasePool";
import { SHARE_LANGUAGE } from "../share/shareRepository";

export type ClipVisibility = "public" | "unlisted" | "private";

export type ClipStatus = "queued" | "encoding" | "ready" | "failed";

export interface ClipRow {
  visibility: ClipVisibility;
  id: string;
  createdBy: string;
  itemId: string;
  mediaFileId: string | null;
  startMs: number;
  endMs: number;
  titleDurationMs: number | null;
  caption: string | null;
  audioStreamIndex: number | null;
  subtitleStreamIndex: number | null;
  status: ClipStatus;
  progress: number;
  failure: string | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  createdAt: Date;
  readyAt: Date | null;
  /** When the link stops working; null for a clip that never expires. */
  expiresAt: Date | null;
}

/**
 * What a clip's link may say, read without a viewer: the clip, the name of
 * the person who shared it, and the title's name — nothing about files,
 * libraries or anyone else.
 */
export interface PublicClipRow extends ClipRow {
  canEditClip: boolean;
  sharedBy: string;
  kind: string;
  title: string;
  productionYear: number | null;
  seriesTitle: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  /** The title whose page "watch from here" opens; an episode's own id. */
  watchItemId: string;
}

export interface NewClip {
  visibility: ClipVisibility;
  id: string;
  createdBy: string;
  itemId: string;
  mediaFileId: string;
  startMs: number;
  endMs: number;
  titleDurationMs: number | null;
  caption: string | null;
  audioStreamIndex: number | null;
  subtitleStreamIndex: number | null;
  expiresAt: Date | null;
}

export interface ClipRepository {
  create(clip: NewClip): Promise<ClipRow>;
  get(id: string): Promise<ClipRow | null>;
  /** Null for a clip that does not exist or whose link has run out. */
  getPublic(id: string, viewerId?: string): Promise<PublicClipRow | null>;
  /**
   * Clips whose link still works, newest first: one person's, or with no
   * `createdBy` everyone's.
   */
  listPublic(filter: {
    createdBy?: string;
    viewerId?: string;
    publicOnly?: boolean;
  }): Promise<PublicClipRow[]>;
  setVisibility(
    id: string,
    viewerId: string,
    visibility: ClipVisibility,
  ): Promise<boolean>;
  /** Deletes a clip visible to the administrator; true when a row was removed. */
  deleteAny(id: string, viewerId: string): Promise<boolean>;
  /** Moves when a clip's link stops working; false when there is no clip. */
  setExpiry(
    id: string,
    expiresAt: Date | null,
    viewerId: string,
  ): Promise<boolean>;
  /** Clips not yet finished, oldest first: the encoder's queue. */
  listPending(): Promise<ClipRow[]>;
  /** Moves a queued clip to encoding; false when it was not queued. */
  claim(id: string): Promise<boolean>;
  setProgress(id: string, progress: number): Promise<void>;
  markReady(
    id: string,
    result: { width: number | null; height: number | null; sizeBytes: number },
  ): Promise<void>;
  markFailed(id: string, failure: string): Promise<void>;
  /** Puts clips an interrupted process was encoding back in the queue. */
  requeueInterrupted(): Promise<number>;
  /** Deletes the clip if `userId` made it; true when a row was removed. */
  deleteOwned(id: string, userId: string): Promise<boolean>;
  /** Clips the user has not seen finish or fail, for the one-at-a-time rule. */
  countUnfinishedBy(userId: string): Promise<number>;
  /** All bytes for capacity enforcement, visible bytes for the admin display. */
  totalStoredBytes(viewerId?: string): Promise<number>;
  /** Every clip id that exists, for sweeping files with no row. */
  listIds(): Promise<Set<string>>;
  /** Deletes clips whose link has run out; returns their ids. */
  deleteExpired(): Promise<string[]>;
}

const CLIP_COLUMNS = `
  clip.id, clip.created_by, clip.item_id, clip.media_file_id, clip.start_ms,
  clip.end_ms, clip.title_duration_ms, clip.caption, clip.audio_stream_index,
  clip.subtitle_stream_index, clip.status, clip.progress, clip.failure,
  clip.width, clip.height, clip.size_bytes, clip.created_at, clip.ready_at,
  clip.expires_at, clip.is_private, clip.is_unlisted`;

type RawClip = Record<string, unknown>;

function toClip(row: RawClip): ClipRow {
  return {
    id: row.id as string,
    visibility: row.is_private
      ? "private"
      : row.is_unlisted
        ? "unlisted"
        : "public",
    createdBy: row.created_by as string,
    itemId: row.item_id as string,
    mediaFileId: (row.media_file_id as string | null) ?? null,
    startMs: row.start_ms as number,
    endMs: row.end_ms as number,
    titleDurationMs: (row.title_duration_ms as number | null) ?? null,
    caption: (row.caption as string | null) ?? null,
    audioStreamIndex: (row.audio_stream_index as number | null) ?? null,
    subtitleStreamIndex: (row.subtitle_stream_index as number | null) ?? null,
    status: row.status as ClipStatus,
    progress: Number(row.progress),
    failure: (row.failure as string | null) ?? null,
    width: (row.width as number | null) ?? null,
    height: (row.height as number | null) ?? null,
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    createdAt: row.created_at as Date,
    readyAt: (row.ready_at as Date | null) ?? null,
    expiresAt: (row.expires_at as Date | null) ?? null,
  };
}

/** An episode's name in the share language unless an administrator locked it. */
const SHARED_TITLE = `COALESCE(
  CASE WHEN item.kind = 'episode' AND NOT ('title' = ANY(item.locked_fields))
       THEN NULLIF(btrim(item.localized_titles ->> '${SHARE_LANGUAGE}'), '') END,
  item.title)`;

/** A list is a page of a library, not an export. */
const LIST_LIMIT = 500;

// Keep this predicate in the write itself so a concurrent change to private
// cannot race an administrator's delete or lifetime update.
function canEditClip(parameter: string): string {
  return `(clip.created_by = ${parameter}
    OR EXISTS (SELECT 1 FROM clip_site_owner WHERE user_id = ${parameter}))`;
}

function visibleTo(parameter: string): string {
  return `(NOT clip.is_private OR ${canEditClip(parameter)})`;
}

function listedFor(parameter: string): string {
  return `((NOT clip.is_private AND NOT clip.is_unlisted) OR ${canEditClip(parameter)})`;
}

async function selectPublic(
  pool: DatabasePool,
  where: string,
  params: unknown[], // The first parameter is always the viewer ID, or null.
): Promise<PublicClipRow[]> {
  const result = await pool.query(
    `SELECT ${CLIP_COLUMNS},
       ${canEditClip("$1")} AS can_edit_clip,
       creator.display_name AS shared_by,
       item.kind,
       ${SHARED_TITLE} AS title,
       COALESCE(series.production_year, item.production_year) AS production_year,
       series.title AS series_title,
       item.parent_index_number,
       item.index_number
     FROM clips clip
     JOIN native_users creator ON creator.id = clip.created_by
     JOIN items item ON item.id = clip.item_id
     LEFT JOIN items series ON series.id = item.series_id
     WHERE ${where}
       AND (clip.expires_at IS NULL OR clip.expires_at > now())
     ORDER BY clip.created_at DESC
     LIMIT ${LIST_LIMIT}`,
    params,
  );
  return (result.rows as RawClip[]).map((row) => {
    const isEpisode = row.kind === "episode";
    return {
      ...toClip(row),
      canEditClip: row.can_edit_clip === true,
      sharedBy: row.shared_by as string,
      kind: row.kind as string,
      title: row.title as string,
      productionYear: (row.production_year as number | null) ?? null,
      seriesTitle: (row.series_title as string | null) ?? null,
      seasonNumber: isEpisode
        ? ((row.parent_index_number as number | null) ?? null)
        : null,
      episodeNumber: isEpisode
        ? ((row.index_number as number | null) ?? null)
        : null,
      watchItemId: row.item_id as string,
    };
  });
}

export function createClipRepository(pool: DatabasePool): ClipRepository {
  return {
    async create(clip) {
      const result = await pool.query(
        `INSERT INTO clips AS clip (id, created_by, item_id, media_file_id, start_ms,
           end_ms, title_duration_ms, caption, audio_stream_index, subtitle_stream_index,
           expires_at, is_private, is_unlisted)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING ${CLIP_COLUMNS}`,
        [
          clip.id,
          clip.createdBy,
          clip.itemId,
          clip.mediaFileId,
          clip.startMs,
          clip.endMs,
          clip.titleDurationMs,
          clip.caption,
          clip.audioStreamIndex,
          clip.subtitleStreamIndex,
          clip.expiresAt,
          clip.visibility === "private",
          clip.visibility === "unlisted",
        ],
      );
      return toClip(result.rows[0] as RawClip);
    },

    async get(id) {
      const result = await pool.query(
        `SELECT ${CLIP_COLUMNS} FROM clips clip WHERE clip.id = $1`,
        [id],
      );
      return result.rows[0] ? toClip(result.rows[0] as RawClip) : null;
    },

    async getPublic(id, viewerId) {
      const [clip] = await selectPublic(
        pool,
        `clip.id = $2 AND ${visibleTo("$1")}`,
        [viewerId ?? null, id],
      );
      return clip ?? null;
    },

    async listPublic({ createdBy, viewerId, publicOnly }) {
      if (publicOnly)
        return selectPublic(
          pool,
          "NOT clip.is_private AND NOT clip.is_unlisted AND clip.status = 'ready'",
          [viewerId ?? null],
        );
      return createdBy
        ? selectPublic(pool, "clip.created_by = $1", [createdBy])
        : selectPublic(pool, listedFor("$1"), [viewerId ?? null]);
    },

    async setVisibility(id, viewerId, visibility) {
      const result = await pool.query(
        `UPDATE clips AS clip SET is_private = $3, is_unlisted = $4
         WHERE id = $1 AND ${canEditClip("$2")} AND (expires_at IS NULL OR expires_at > now())`,
        [id, viewerId, visibility === "private", visibility === "unlisted"],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async deleteAny(id, viewerId) {
      const result = await pool.query(
        `DELETE FROM clips AS clip WHERE id = $1 AND ${visibleTo("$2")}`,
        [id, viewerId],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async setExpiry(id, expiresAt, viewerId) {
      const result = await pool.query(
        `UPDATE clips AS clip SET expires_at = $2 WHERE id = $1 AND ${visibleTo("$3")}`,
        [id, expiresAt, viewerId],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async listPending() {
      const result = await pool.query(
        `SELECT ${CLIP_COLUMNS} FROM clips clip
         WHERE clip.status IN ('queued', 'encoding')
         ORDER BY clip.created_at`,
      );
      return result.rows.map((row) => toClip(row as RawClip));
    },

    async claim(id) {
      const result = await pool.query(
        `UPDATE clips SET status = 'encoding', progress = 0
         WHERE id = $1 AND status = 'queued'`,
        [id],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async setProgress(id, progress) {
      await pool.query(
        `UPDATE clips SET progress = $2 WHERE id = $1 AND status = 'encoding'`,
        [id, Math.min(1, Math.max(0, progress))],
      );
    },

    async markReady(id, { width, height, sizeBytes }) {
      await pool.query(
        `UPDATE clips
         SET status = 'ready', progress = 1, failure = NULL, width = $2,
             height = $3, size_bytes = $4, ready_at = now()
         WHERE id = $1`,
        [id, width, height, sizeBytes],
      );
    },

    async markFailed(id, failure) {
      await pool.query(
        `UPDATE clips SET status = 'failed', failure = $2 WHERE id = $1`,
        [id, failure.slice(0, 200)],
      );
    },

    async requeueInterrupted() {
      const result = await pool.query(
        `UPDATE clips SET status = 'queued', progress = 0 WHERE status = 'encoding'`,
      );
      return result.rowCount ?? 0;
    },

    async deleteOwned(id, userId) {
      const result = await pool.query(
        `DELETE FROM clips WHERE id = $1 AND created_by = $2`,
        [id, userId],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async countUnfinishedBy(userId) {
      const result = await pool.query<{ count: string }>(
        `SELECT count(*) AS count FROM clips
         WHERE created_by = $1 AND status IN ('queued', 'encoding')`,
        [userId],
      );
      return Number(result.rows[0]?.count ?? 0);
    },

    async totalStoredBytes(viewerId) {
      const result = await pool.query<{ total: string | null }>(
        `SELECT sum(size_bytes) AS total FROM clips clip WHERE status = 'ready'
        ${viewerId === undefined ? "" : `AND ${listedFor("$1")}`}`,
        viewerId === undefined ? [] : [viewerId],
      );
      return Number(result.rows[0]?.total ?? 0);
    },

    async deleteExpired() {
      const result = await pool.query<{ id: string }>(
        `DELETE FROM clips WHERE expires_at IS NOT NULL AND expires_at <= now()
         RETURNING id`,
      );
      return result.rows.map((row) => row.id);
    },

    async listIds() {
      const result = await pool.query<{ id: string }>(`SELECT id FROM clips`);
      return new Set(result.rows.map((row) => row.id));
    },
  };
}
