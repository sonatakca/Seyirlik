-- Preserve the private flag enforced by the previous playback release.
ALTER TABLE clips ADD COLUMN is_unlisted boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT clips_visibility_exclusive CHECK (NOT (is_private AND is_unlisted));
