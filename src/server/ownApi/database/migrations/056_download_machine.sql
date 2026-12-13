-- Which machine's download client holds a download, and which machine's
-- disk holds the files an import reads.
--
-- With one downloader these were implied. With several, each machine's
-- SABnzbd knows only its own jobs, and a reconciler that asked its own
-- client about another machine's download would find nothing and fail it
-- as "removed externally". The import that follows reads the finished files
-- from that same machine's download folder, so it has to run there too.
--
-- NULL means no machine has taken it yet (an acquisition still waiting to be
-- submitted), or a row from before machines were told apart. Every such row
-- was already finished when this was written.

ALTER TABLE acquisitions ADD COLUMN IF NOT EXISTS download_machine varchar(64);
ALTER TABLE imports ADD COLUMN IF NOT EXISTS machine varchar(64);

CREATE INDEX IF NOT EXISTS acquisitions_download_machine_active_idx
  ON acquisitions (download_machine)
  WHERE state NOT IN ('downloaded', 'cancelled', 'superseded', 'failed');
