// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabasePool } from "../database/databasePool";
import { runMigrations } from "../database/migrationRunner";
import {
  createAcquisitionRepository,
  type CreateAcquisitionInput,
} from "../acquisition/acquisitionRepository";
import { createImportRepository } from "../imports/importRepository";
import { createImportStarter } from "../imports/importStarter";
import { createJobQueue } from "../tasks/jobQueue";

/*
 * Several download clients, against a real PostgreSQL: each machine sees
 * only the downloads its own client holds, imports only what finished on its
 * own disk, and an import's job goes to the machine that has the files.
 */

// Disposable database only: this suite resets its public schema.
const databaseUrl = process.env.SEYIRLIK_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("downloads held by several machines", () => {
  const pool = createDatabasePool({
    connectionString: databaseUrl as string,
    maxConnections: 4,
  });
  const acquisitions = createAcquisitionRepository(pool);
  const imports = createImportRepository(pool);
  const queue = createJobQueue(pool);

  const input = (title: string): CreateAcquisitionInput => ({
    target: { kind: "movie", title, year: 1983 },
    indexerId: "nzbgeek",
    releaseGuid: randomUUID(),
    releaseTitle: `${title}.1983.1080p`,
    origin: "manual",
    evidence: {
      profileName: "HD-1080p",
      policySnapshot: {},
      releaseFacts: {},
      score: 1,
      reasons: [],
      rejected: [],
    },
  });

  beforeAll(async () => {
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await runMigrations(pool);
  });
  beforeEach(async () => {
    await pool.query("DELETE FROM imports");
    await pool.query("DELETE FROM acquisitions");
    await pool.query("DELETE FROM jobs");
  });
  afterAll(async () => {
    await pool.end();
  });

  async function held(title: string, machine: string | null, state: string) {
    const created = await acquisitions.create(input(title));
    await acquisitions.update(created.id, "planned", {
      state: "resolving",
      ...(machine ? { downloadMachine: machine } : {}),
    });
    if (state !== "resolving") {
      await acquisitions.update(created.id, "resolving", {
        state: state as "downloading",
        externalId: `nzo-${title}`,
        ...(state === "downloaded"
          ? { downloadPath: `C:\\dl\\${title}\\${title}.mkv` }
          : {}),
      });
    }
    return created.id;
  }

  it("lists for each machine only what its own client holds and what nobody has taken", async () => {
    const onServer = await held("Server-film", "Server", "downloading");
    const onMsi = await held("MSI-film", "MSI", "downloading");
    const waiting = (await acquisitions.create(input("Waiting"))).id;

    const server = (await acquisitions.listActive("Server")).map((r) => r.id);
    expect(server.sort()).toEqual([onServer, waiting].sort());
    expect(server).not.toContain(onMsi);
    expect((await acquisitions.get(onMsi))?.downloadMachine).toBe("MSI");
    // Unscoped, as with one machine.
    expect((await acquisitions.listActive()).length).toBe(3);
  });

  it("hands each machine only the downloads that finished on its disk", async () => {
    const mine = await held("Mine", "Server", "downloaded");
    await held("Theirs", "MSI", "downloaded");
    const ready = await acquisitions.listReadyForImport(100, "Server");
    expect(ready.map((r) => r.id)).toEqual([mine]);
  });

  it("plans the import where the files are and pins its job there", async () => {
    const id = await held("Scarface", "Server", "downloaded");
    const start = (machine: string) =>
      createImportStarter({
        repository: imports,
        queue,
        downloadRoot: "/srv/dl",
        libraryRootFor: () => "/srv/media/Movies",
        machine,
        resolveAcquisition: async () => ({
          downloadPath: "/srv/dl/Scarface/Scarface.mkv",
          downloadMachine: "Server",
          target: { kind: "movie", title: "Scarface", year: 1983 },
        }),
      });

    await expect(start("MSI")(id)).rejects.toThrow(/finished on Server/);
    const { record, taskId } = await start("Server")(id);
    expect(record.machine).toBe("Server");
    expect((await queue.get(taskId))?.machine).toBe("Server");

    // Uncertain imports are read only by the machine whose disk they are on.
    await pool.query("UPDATE imports SET state = 'uncertain' WHERE id = $1", [
      record.id,
    ]);
    expect((await imports.listUncertain("MSI")).length).toBe(0);
    expect((await imports.listUncertain("Server"))[0]?.id).toBe(record.id);
  });
});
