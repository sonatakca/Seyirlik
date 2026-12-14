-- Clips: a scene of up to two minutes, cut from a title and shared by link.
--
-- The row is the clip's whole identity. Its id is the link: a random v4 UUID
-- that exists only because the person who cut the clip handed it to someone,
-- which is the same rule a shared title's preview lives by. The encoded MP4 and
-- its poster sit in generated storage under that id, so nothing here names a
-- media path.
--
-- The window is kept in milliseconds of the title's own timeline, so the clip
-- page can say where in the film the scene falls, and so "watch from here"
-- lands on the clip's first frame.

CREATE TABLE IF NOT EXISTS clips (
  id uuid PRIMARY KEY,
  created_by uuid NOT NULL REFERENCES native_users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  -- Null once the file is gone; a clip that was already encoded keeps playing.
  media_file_id uuid REFERENCES media_files(id) ON DELETE SET NULL,
  start_ms integer NOT NULL,
  end_ms integer NOT NULL,
  -- The title's length when the clip was cut, for the position on the clip page.
  title_duration_ms integer,
  caption varchar(140),
  -- Source stream indexes, as the player names them. Null: the default audio,
  -- and no subtitles burned in.
  audio_stream_index integer,
  subtitle_stream_index integer,
  status text NOT NULL DEFAULT 'queued',
  progress real NOT NULL DEFAULT 0,
  -- A short, user-facing reason. Never a path or FFmpeg's own output.
  failure varchar(200),
  width integer,
  height integer,
  size_bytes bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  ready_at timestamptz,
  -- When the link stops working and the clip is removed. Null: never, which
  -- only an administrator may choose; everyone else's clips last seven days.
  expires_at timestamptz,
  CONSTRAINT clips_status_known
    CHECK (status IN ('queued', 'encoding', 'ready', 'failed')),
  CONSTRAINT clips_window_valid
    CHECK (start_ms >= 0 AND end_ms > start_ms AND end_ms - start_ms <= 120000),
  CONSTRAINT clips_progress_range CHECK (progress >= 0 AND progress <= 1),
  CONSTRAINT clips_caption_nonempty
    CHECK (caption IS NULL OR length(btrim(caption)) > 0)
);

-- The sweep that removes clips whose link has run out.
CREATE INDEX IF NOT EXISTS clips_expires_idx ON clips (expires_at)
  WHERE expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS clips_created_by_idx ON clips (created_by, created_at DESC);
-- The encoder's queue: oldest first, and only the few that are not finished.
CREATE INDEX IF NOT EXISTS clips_pending_idx ON clips (created_at)
  WHERE status IN ('queued', 'encoding');
