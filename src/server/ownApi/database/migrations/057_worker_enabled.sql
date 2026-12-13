-- Whether a person has this machine working or has freed it.
--
-- A laptop in the pool is also somebody's laptop. Freeing it stops it taking
-- new work and pauses the encodes it is running — suspended, not ended, so
-- nothing already encoded is lost — until it is put back to work.
--
-- Set only by a person, from the processing page. The machine's own heartbeat
-- never writes it, which is what lets the choice outlive a restart, and lets a
-- machine be freed before it is even switched on.

ALTER TABLE workers ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;

-- Freeing a machine pauses its running encodes under a reason of their own,
-- 'machine', so that putting the machine back to work lifts exactly those
-- pauses: not one a person placed on a single job, and not one the storage
-- placed, which only the storage's return may lift.
ALTER TABLE processing_jobs
  DROP CONSTRAINT processing_jobs_paused_reason_known;

ALTER TABLE processing_jobs
  ADD CONSTRAINT processing_jobs_paused_reason_known
  CHECK (paused_reason IS NULL OR paused_reason IN (
    'operator',
    'storage-unavailable',
    'storage-quarantined',
    'recovery-pending',
    -- The machine running it was freed. Lifted by putting it back to work.
    'machine'
  ));
