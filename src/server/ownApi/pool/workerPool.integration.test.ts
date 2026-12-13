// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import {
  readNewerMigrations,
  runMigrations,
} from "../database/migrationRunner";
import { createJobQueue } from "../tasks/jobQueue";
import { JOB_TYPES } from "../tasks/jobHandlers";
import { GARBAGE_JOB_TYPES } from "../maintenance/garbageCollector";
import {
  MACHINE_STICKY_JOB_TYPES,
  perMachineDedupeKey,
} from "../tasks/workerRole";
import { createProcessingJobStore } from "../processing/jobStore";
import { createStorageIncidentStore } from "../processing/storageIncidentStore";
import { createMachineRegistry } from "./machineRegistry";
import type { StorageHealthRecord } from "../../../renditions/processing/storageHealth";

/*
 * Several machines on one queue, against a real PostgreSQL: the guarantees a
 * fake queue cannot show, because they live in the claim statement and in the
 * WHERE clauses that keep one machine's recovery off another machine's work.
 */

// Disposable database only: this suite resets its public schema.
const connectionString = process.env.SEYIRLIK_TEST_DATABASE_URL;
const integration = connectionString ? describe : describe.skip;

integration("a pool of machines on one queue", () => {
  const pool = new Pool({ connectionString });
  const queue = createJobQueue(pool);
  const jobs = createProcessingJobStore(pool);
  let library = "";

  beforeAll(async () => {
    await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    await runMigrations(pool);
    library = randomUUID();
    await pool.query(
      "INSERT INTO libraries (id,slug,name,kind) VALUES ($1,'movies','Movies','movies')",
      [library],
    );
  });
  beforeEach(async () => {
    await pool.query("DELETE FROM jobs");
    await pool.query("DELETE FROM processing_jobs");
    await pool.query("DELETE FROM storage_incidents");
    await pool.query("DELETE FROM workers");
  });
  afterAll(async () => {
    await pool.end();
  });

  const claimAs = (machine: string, jobTypes?: string[]) =>
    queue.claim(`${machine}-worker`, 60_000, {
      ...(jobTypes ? { jobTypes } : {}),
      machine,
      stickyJobTypes: MACHINE_STICKY_JOB_TYPES,
    });

  it("pins an encode to the machine that claimed it, and keeps it there", async () => {
    const queued = await queue.enqueue({ jobType: JOB_TYPES.mediaProcess });
    const claimed = await claimAs("MSI", [JOB_TYPES.mediaProcess]);
    expect(claimed?.id).toBe(queued);
    expect(claimed?.machine).toBe("MSI");

    // Put back the way a pause or a restart puts it back.
    await pool.query(
      "UPDATE jobs SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL WHERE id = $1",
      [queued],
    );
    expect(await claimAs("Server", [JOB_TYPES.mediaProcess])).toBeNull();
    expect((await claimAs("MSI", [JOB_TYPES.mediaProcess]))?.id).toBe(queued);
  });

  it("leaves short work unpinned, so any machine can pick it up after a release", async () => {
    const queued = await queue.enqueue({ jobType: JOB_TYPES.libraryScan });
    const claimed = await claimAs("Server");
    expect(claimed?.id).toBe(queued);
    expect(claimed?.machine).toBeNull();
  });

  it("gives every machine its own housekeeping job, which only it claims", async () => {
    for (const machine of ["Server", "MSI"]) {
      await queue.enqueue({
        jobType: GARBAGE_JOB_TYPES.collect,
        dedupeKey: perMachineDedupeKey(GARBAGE_JOB_TYPES.collect, machine),
        machine,
      });
    }
    // A second enqueue for the same machine is the same job.
    await queue.enqueue({
      jobType: GARBAGE_JOB_TYPES.collect,
      dedupeKey: perMachineDedupeKey(GARBAGE_JOB_TYPES.collect, "Server"),
      machine: "Server",
    });
    const count = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM jobs WHERE job_type = $1",
      [GARBAGE_JOB_TYPES.collect],
    );
    expect(Number(count.rows[0]?.n)).toBe(2);

    const server = await claimAs("Server", [GARBAGE_JOB_TYPES.collect]);
    expect(server?.machine).toBe("Server");
    expect(await claimAs("Server", [GARBAGE_JOB_TYPES.collect])).toBeNull();
    expect((await claimAs("MSI", [GARBAGE_JOB_TYPES.collect]))?.machine).toBe(
      "MSI",
    );
  });

  async function runningJob(title: string, processedBy: string | null) {
    const item = randomUUID();
    const file = randomUUID();
    await pool.query(
      "INSERT INTO items (id, library_id, kind, source_key, title, sort_title) VALUES ($1,$2,'movie',$3::text,$3::text,$3::text)",
      [item, library, title],
    );
    await pool.query(
      "INSERT INTO media_files (id,item_id,relative_path,size_bytes,mtime_ms,fingerprint) VALUES ($1,$2,$3,1024,1,'test')",
      [file, item, `${title}.mkv`],
    );
    const id = randomUUID();
    await pool.query(
      "INSERT INTO processing_jobs (id,item_id,media_file_id,source_fingerprint,profile,state,processed_by,paused_reason) VALUES ($1,$2,$3,'fp','test','running',$4,'storage-unavailable')",
      [id, item, file, processedBy],
    );
    return id;
  }

  it("recovers only this machine's interrupted encodes and the ones nobody claimed", async () => {
    const mine = await runningJob(`mine-${randomUUID()}`, "Server");
    const theirs = await runningJob(`theirs-${randomUUID()}`, "MSI");
    const legacy = await runningJob(`legacy-${randomUUID()}`, null);

    const found = (await jobs.findInterrupted("Server")).map((job) => job.id);
    expect(found.sort()).toEqual([mine, legacy].sort());
    expect(found).not.toContain(theirs);

    const paused = (await jobs.listPaused("storage-unavailable", "Server")).map(
      (job) => job.id,
    );
    expect(paused.sort()).toEqual([mine, legacy].sort());

    // Unscoped, as a single machine always was.
    expect((await jobs.findInterrupted()).length).toBe(3);
  });

  const health = (root: string): StorageHealthRecord => ({
    root,
    state: "suspect",
    reason: "Suspect for the test.",
    faultCount: 1,
    firstFaultAtMs: Date.now(),
    lastFaultAtMs: Date.now(),
    changedAtMs: Date.now(),
    verifiedAtMs: null,
    clearedAtMs: null,
    missingRoots: [],
  });

  it("keeps one machine's storage incident from holding another machine", async () => {
    const root = "D:\\media";
    const msi = createStorageIncidentStore(pool, { machine: "MSI" });
    const server = createStorageIncidentStore(pool, { machine: "Server" });
    const api = createStorageIncidentStore(pool);

    await msi.save(health(root));
    expect((await msi.findOpen(root))?.machine).toBe("MSI");
    expect(await server.findOpen(root)).toBeNull();
    // The operator's view still sees it, so it can be resumed.
    expect((await api.findOpen(root))?.machine).toBe("MSI");
  });

  it("records each machine and tells one that is on from one that went quiet", async () => {
    const registry = createMachineRegistry(pool);
    const describe = (name: string, rank: number) => ({
      name,
      capabilities: ["encode"] as const,
      rank,
      platform: "test",
      encoder: null,
      release: "test-release",
      freeScratchBytes: 10 * 1024 ** 3,
      freeDownloadBytes: null,
      mediaSlotsFree: 3,
      accepting: true,
      sabnzbdUrl: null,
    });
    await registry.heartbeat(
      { ...describe("Mac", 20), encoder: "videotoolbox:hevc_videotoolbox" },
      { starting: true },
    );
    await registry.heartbeat(describe("MSI", 10), { starting: true });
    // A later heartbeat before detection must not erase the encoder.
    await registry.heartbeat(describe("Mac", 20));
    await pool.query(
      "UPDATE workers SET last_seen_at = now() - interval '5 minutes' WHERE name = 'MSI'",
    );

    const machines = await registry.list();
    expect(machines.map((machine) => machine.name)).toEqual(["MSI", "Mac"]);
    expect(machines[0]?.online).toBe(false);
    expect(machines[1]?.online).toBe(true);
    expect(machines[1]?.encoder).toBe("videotoolbox:hevc_videotoolbox");
    expect(machines[1]?.freeScratchBytes).toBe(10 * 1024 ** 3);
  });

  async function machineOnline(
    name: string,
    rank: number,
    capabilities: string[],
    { slots = 3, accepting = true, ago = "0 seconds" } = {},
  ) {
    await pool.query(
      `INSERT INTO workers (name, capabilities, rank, media_slots_free, accepting, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, now() - $6::interval)`,
      [name, capabilities, rank, slots, accepting, ago],
    );
  }

  const ranked = (machine: string, rank: number, jobTypes?: string[]) =>
    queue.claim(`${machine}-worker`, 60_000, {
      ...(jobTypes ? { jobTypes } : {}),
      machine,
      stickyJobTypes: MACHINE_STICKY_JOB_TYPES,
      rank,
      rankedEncodeJobTypes: [JOB_TYPES.mediaProcess],
      rankedDownloadJobTypes: ["acquisition.submit"],
    });

  it("leaves a new encode for a better machine that is on and has a slot", async () => {
    await machineOnline("MSI", 10, ["downloads", "encode"]);
    await machineOnline("Mac", 20, ["encode"]);
    await queue.enqueue({ jobType: JOB_TYPES.mediaProcess });

    expect(await ranked("Server", 30, [JOB_TYPES.mediaProcess])).toBeNull();
    expect(await ranked("Mac", 20, [JOB_TYPES.mediaProcess])).toBeNull();
    expect((await ranked("MSI", 10, [JOB_TYPES.mediaProcess]))?.machine).toBe(
      "MSI",
    );
  });

  it("takes it when every better machine is off, full or holding its storage", async () => {
    await machineOnline("MSI", 10, ["encode"], { ago: "5 minutes" });
    await machineOnline("Mac", 20, ["encode"], { slots: 0 });
    await machineOnline("Spare", 15, ["encode"], { accepting: false });
    await queue.enqueue({ jobType: JOB_TYPES.mediaProcess });
    expect(
      (await ranked("Server", 30, [JOB_TYPES.mediaProcess]))?.machine,
    ).toBe("Server");
  });

  it("ranks downloads by machines that download, and nothing else at all", async () => {
    await machineOnline("MSI", 10, ["downloads", "encode"]);
    await machineOnline("Mac", 20, ["encode"]);
    await queue.enqueue({ jobType: "acquisition.submit" });
    await queue.enqueue({ jobType: JOB_TYPES.libraryScan });

    // The Mac does not download, so it never holds a download back...
    expect(await ranked("Server", 30, ["acquisition.submit"])).toBeNull();
    // ...and short work goes to whoever asks.
    expect((await ranked("Server", 30, [JOB_TYPES.libraryScan]))?.jobType).toBe(
      JOB_TYPES.libraryScan,
    );
  });

  it("moves a silent machine's waiting encodes after the absence, and only those", async () => {
    await machineOnline("MSI", 10, ["encode"], { ago: "13 hours" });
    await machineOnline("Mac", 20, ["encode"]);
    const absent = await queue.enqueue({
      jobType: JOB_TYPES.mediaProcess,
      machine: "MSI",
    });
    const present = await queue.enqueue({
      jobType: JOB_TYPES.mediaProcess,
      machine: "Mac",
    });
    const files = await queue.enqueue({
      jobType: "import.run",
      machine: "MSI",
    });

    const released = await queue.releaseMachinePins({
      jobTypes: MACHINE_STICKY_JOB_TYPES,
      absentForMs: 12 * 60 * 60 * 1_000,
    });
    expect(released.map((job) => job.id)).toEqual([absent]);
    expect(released[0]?.machine).toBe("MSI");
    expect((await queue.get(absent))?.machine).toBeNull();
    expect((await queue.get(present))?.machine).toBe("Mac");
    expect((await queue.get(files))?.machine).toBe("MSI");

    // A person can move a machine's work at once.
    const moved = await queue.releaseMachinePins({
      jobTypes: MACHINE_STICKY_JOB_TYPES,
      machine: "Mac",
    });
    expect(moved.map((job) => job.id)).toEqual([present]);
  });

  it("gives a freed machine nothing, and does not wait for it", async () => {
    const registry = createMachineRegistry(pool);
    await machineOnline("MSI", 10, ["downloads", "encode"]);
    await machineOnline("Mac", 20, ["encode"]);
    expect(await registry.setEnabled("MSI", false)).toBe(true);
    expect(await registry.setEnabled("Nobody", false)).toBe(false);

    const pinned = await queue.enqueue({
      jobType: JOB_TYPES.mediaProcess,
      machine: "MSI",
    });
    const open = await queue.enqueue({ jobType: JOB_TYPES.mediaProcess });
    await queue.enqueue({ jobType: JOB_TYPES.libraryScan });

    // Not its own pinned encode, not short work, nothing.
    expect(await ranked("MSI", 10)).toBeNull();
    // And it is no longer the better machine an open encode waits for.
    expect((await ranked("Mac", 20, [JOB_TYPES.mediaProcess]))?.id).toBe(open);

    // Its own heartbeat reads the choice and never writes over it.
    const beat = await registry.heartbeat({
      name: "MSI",
      capabilities: ["encode"],
      rank: 10,
      platform: "test",
      encoder: null,
      release: "test-release",
      freeScratchBytes: null,
      freeDownloadBytes: null,
      mediaSlotsFree: 1,
      accepting: true,
      sabnzbdUrl: null,
    });
    expect(beat.enabled).toBe(false);
    expect(
      (await registry.list()).find((machine) => machine.name === "MSI")
        ?.enabled,
    ).toBe(false);

    await registry.setEnabled("MSI", true);
    expect((await ranked("MSI", 10, [JOB_TYPES.mediaProcess]))?.id).toBe(
      pinned,
    );
  });

  it("pauses only a freed machine's running encodes, keeping any pause already there", async () => {
    const encoding = await runningJob(`encoding-${randomUUID()}`, "Mac");
    const heldByHand = await runningJob(`held-${randomUUID()}`, "Mac");
    const elsewhere = await runningJob(`elsewhere-${randomUUID()}`, "MSI");
    const waiting = await runningJob(`waiting-${randomUUID()}`, "Mac");
    await pool.query(
      "UPDATE processing_jobs SET paused_reason = NULL, pause_requested = false",
    );
    await pool.query(
      "UPDATE processing_jobs SET pause_requested = true, paused_reason = 'operator' WHERE id = $1",
      [heldByHand],
    );
    await pool.query(
      "UPDATE processing_jobs SET state = 'queued' WHERE id = $1",
      [waiting],
    );

    expect(await jobs.pauseForMachine("Mac")).toEqual([encoding]);
    // Again, as every heartbeat repeats it: nothing left to do.
    expect(await jobs.pauseForMachine("Mac")).toEqual([]);

    const read = async (id: string) => (await jobs.get(id))!;
    expect(await read(encoding)).toMatchObject({
      pauseRequested: true,
      pausedReason: "machine",
    });
    expect((await read(heldByHand)).pausedReason).toBe("operator");
    expect((await read(elsewhere)).pauseRequested).toBe(false);
    expect((await read(waiting)).pauseRequested).toBe(false);
    expect(
      (await jobs.listPaused("machine", "Mac")).map((job) => job.id),
    ).toEqual([encoding]);

    // The storage returning cannot lift it, and lifting it is a resume.
    expect(await jobs.listPaused("storage-unavailable", "Mac")).toEqual([]);
    expect(await jobs.resume(encoding, "machine", "paused")).toBe(true);
    expect((await read(encoding)).pauseRequested).toBe(false);
  });

  it("tells a release that the database has moved past it", async () => {
    expect(await readNewerMigrations(pool)).toEqual([]);
    await pool.query(
      "INSERT INTO seyirlik_migrations (version, checksum) VALUES ('999_from_the_future', 'x')",
    );
    try {
      expect(await readNewerMigrations(pool)).toEqual(["999_from_the_future"]);
    } finally {
      await pool.query(
        "DELETE FROM seyirlik_migrations WHERE version = '999_from_the_future'",
      );
    }
  });
});
