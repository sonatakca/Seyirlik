-- The machines that work the queue, and the work that belongs to one of them.
--
-- Until now one machine at a time did the heavy half of the queue: the
-- always-on server took the light half, and a laptop switched on by hand took
-- downloads and encodes. Any number of machines may now take heavy work at
-- once, which needs three facts the queue did not keep.
--
-- `workers`: who is on, what each can do, and how much room it has. Every
-- worker process writes its own row every few seconds; a row whose
-- `last_seen_at` is old describes a machine that is off. Nothing is deleted:
-- the history of which machines exist is what the pool view shows.
--
-- `jobs.machine`: a job that only one machine can carry on with. An encode
-- resumes from checkpoints on the scratch disk of the machine that started it,
-- and epochs from two different encoders must never be assembled into one
-- package, so a claimed encode stays with its machine through every retry and
-- every lost lease. Per-machine housekeeping (scratch collection, the
-- download client's reconciliation) is pinned the same way. NULL is the
-- ordinary case: any machine able to run the type may claim it.
--
-- `storage_incidents.machine`: every machine mounts the same Drive at its own
-- path or, on Windows, at the same path through its own mount. A stall on one
-- laptop's mount says nothing about the others, so a worker records and reads
-- only its own incidents. NULL marks a row written before machines were
-- distinguished, or by a process that speaks for no machine.

CREATE TABLE IF NOT EXISTS workers (
  name varchar(64) PRIMARY KEY,
  capabilities text[] NOT NULL DEFAULT '{}',
  -- Lower is preferred. Placement offers new work to the best machine that is
  -- on and has room before it offers it to the rest.
  rank integer NOT NULL DEFAULT 100,
  platform varchar(32),
  encoder varchar(64),
  release varchar(64),
  free_scratch_bytes bigint,
  free_download_bytes bigint,
  -- How many more media-lane jobs this machine would take right now.
  media_slots_free integer,
  -- False while the machine should take no new long work (a laptop on
  -- battery). It keeps the work it holds.
  accepting boolean NOT NULL DEFAULT true,
  sabnzbd_url varchar(256),
  started_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workers_name_nonblank CHECK (length(btrim(name)) > 0)
);

ALTER TABLE jobs ADD COLUMN IF NOT EXISTS machine varchar(64);

CREATE INDEX IF NOT EXISTS jobs_pinned_queued_idx
  ON jobs (machine)
  WHERE status = 'queued' AND machine IS NOT NULL;

ALTER TABLE storage_incidents ADD COLUMN IF NOT EXISTS machine varchar(64);
