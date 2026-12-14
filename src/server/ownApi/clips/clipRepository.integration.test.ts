// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabasePool } from "../database/databasePool";
import { runMigrations } from "../database/migrationRunner";
import { createClipRepository } from "./clipRepository";
import { toClipDto } from "./clipRoutes";

const databaseUrl = process.env.SEYIRLIK_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("the clips table", () => {
  const pool = createDatabasePool({
    connectionString: databaseUrl!,
    maxConnections: 4,
  });
  const repository = createClipRepository(pool);
  const library = randomUUID();
  const maker = randomUUID();
  const friend = randomUUID();
  const series = randomUUID();
  const episode = randomUUID();
  const file = randomUUID();

  const newClip = (
    overrides: Partial<Parameters<typeof repository.create>[0]> = {},
  ) => ({
    id: randomUUID(),
    visibility: "public" as const,
    createdBy: maker,
    itemId: episode,
    mediaFileId: file,
    startMs: 60_000,
    endMs: 90_000,
    titleDurationMs: 2_700_000,
    caption: null,
    audioStreamIndex: 1,
    subtitleStreamIndex: null,
    expiresAt: null,
    ...overrides,
  });

  beforeAll(async () => {
    // Only ever an explicitly supplied, disposable test database.
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await runMigrations(pool);
    for (const [id, name] of [
      [maker, "Sonat"],
      [friend, "Arkadaş"],
    ]) {
      await pool.query(
        `INSERT INTO native_users (id, normalized_username, display_name, password_hash)
         VALUES ($1, $2, $3, '$argon2id$x')`,
        [id, name.toLowerCase(), name],
      );
    }
    await pool.query(
      `INSERT INTO libraries (id, slug, name, kind) VALUES ($1,'shows','Shows','series')`,
      [library],
    );
    await pool.query(
      `INSERT INTO items (id, library_id, kind, source_key, title, sort_title, production_year)
       VALUES ($1, $2, 'series', 'clip:series', 'Ezel', 'Ezel', 2009)`,
      [series, library],
    );
    await pool.query(
      `INSERT INTO items (id, library_id, kind, source_key, title, sort_title, series_id,
         parent_index_number, index_number)
       VALUES ($1, $2, 'episode', 'clip:episode', 'Pilot', 'Pilot', $3, 1, 2)`,
      [episode, library, series],
    );
    await pool.query(
      `INSERT INTO media_files (id, item_id, relative_path, size_bytes, mtime_ms, fingerprint, duration_ms)
       VALUES ($1, $2, 'Ezel/S01E02.mkv', 1, 1, 'f', 2700000)`,
      [file, episode],
    );
  });

  afterAll(() => pool.end());

  it("says only what the link shows: the clip, the title and who shared it", async () => {
    const created = await repository.create(newClip({ caption: "Efsane" }));
    expect(created).toMatchObject({ status: "queued", progress: 0 });

    const shared = await repository.getPublic(created.id);
    expect(shared).toMatchObject({
      sharedBy: "Sonat",
      kind: "episode",
      title: "Pilot",
      seriesTitle: "Ezel",
      productionYear: 2009,
      seasonNumber: 1,
      episodeNumber: 2,
      watchItemId: episode,
    });
    const dto = toClipDto(shared!);
    expect(dto.video).toBeNull();
    expect(JSON.stringify(dto)).not.toContain(maker);
    expect(JSON.stringify(dto)).not.toContain("S01E02.mkv");
    expect(await repository.getPublic(randomUUID())).toBeNull();
  });

  it("encodes one clip at a time, and finishes or fails it", async () => {
    const clip = await repository.create(newClip({ createdBy: friend }));
    expect(await repository.countUnfinishedBy(friend)).toBe(1);
    expect(await repository.claim(clip.id)).toBe(true);
    expect(await repository.claim(clip.id)).toBe(false);
    await repository.setProgress(clip.id, 1.7);
    expect((await repository.get(clip.id))?.progress).toBe(1);

    expect(await repository.requeueInterrupted()).toBeGreaterThanOrEqual(1);
    expect((await repository.get(clip.id))?.status).toBe("queued");
    await repository.claim(clip.id);
    await repository.markReady(clip.id, {
      width: 1920,
      height: 804,
      sizeBytes: 42_000_000,
    });
    expect(await repository.get(clip.id)).toMatchObject({
      status: "ready",
      width: 1920,
      sizeBytes: 42_000_000,
    });
    expect(await repository.countUnfinishedBy(friend)).toBe(0);
    expect(await repository.totalStoredBytes()).toBe(42_000_000);

    const failed = await repository.create(newClip({ createdBy: friend }));
    await repository.markFailed(failed.id, "encode-failed");
    expect((await repository.get(failed.id))?.failure).toBe("encode-failed");
  });

  it("lets only its maker delete a clip", async () => {
    const clip = await repository.create(newClip());
    expect(await repository.deleteOwned(clip.id, friend)).toBe(false);
    expect(await repository.deleteOwned(clip.id, maker)).toBe(true);
    expect((await repository.listIds()).has(clip.id)).toBe(false);
  });

  it("refuses a window longer than two minutes, even past the service", async () => {
    await expect(
      repository.create(newClip({ startMs: 0, endMs: 120_001 })),
    ).rejects.toThrow();
  });

  it("stops answering for a clip whose link ran out, and removes it", async () => {
    const lasting = await repository.create(
      newClip({ expiresAt: new Date(Date.now() + 86_400_000) }),
    );
    const ran = await repository.create(
      newClip({ expiresAt: new Date(Date.now() - 1_000) }),
    );
    expect((await repository.getPublic(lasting.id))?.expiresAt).toBeInstanceOf(
      Date,
    );
    expect(await repository.getPublic(ran.id)).toBeNull();
    expect(await repository.deleteExpired()).toEqual([ran.id]);
    expect((await repository.listIds()).has(ran.id)).toBe(false);
    expect((await repository.listIds()).has(lasting.id)).toBe(true);
  });

  it("lists one person's clips or everyone's, newest first, without expired ones", async () => {
    const older = await repository.create(newClip());
    const newer = await repository.create(newClip());
    const ran = await repository.create(
      newClip({ expiresAt: new Date(Date.now() - 1_000) }),
    );
    await pool.query(
      `UPDATE clips SET created_at = now() - interval '1 hour' WHERE id = $1`,
      [older.id],
    );
    const mine = (await repository.listPublic({ createdBy: maker })).map(
      (clip) => clip.id,
    );
    expect(mine.indexOf(newer.id)).toBeLessThan(mine.indexOf(older.id));
    expect(mine).not.toContain(ran.id);
    expect(await repository.listPublic({ createdBy: randomUUID() })).toEqual(
      [],
    );
    const all = await repository.listPublic({});
    expect(all.map((clip) => clip.id)).toEqual(expect.arrayContaining(mine));
    expect(all[0]?.sharedBy).toBeTruthy();

    expect(await repository.setExpiry(ran.id, null, friend)).toBe(true);
    expect((await repository.getPublic(ran.id))?.expiresAt).toBeNull();
    expect(await repository.deleteAny(ran.id, friend)).toBe(true);
    expect(await repository.deleteAny(ran.id, friend)).toBe(false);
    expect(await repository.setExpiry(ran.id, null, friend)).toBe(false);
  });

  it("restricts private reads, storage, and admin writes to the maker and pinned owner", async () => {
    const owner = randomUUID();
    await pool.query(
      `INSERT INTO native_users (id,normalized_username,display_name,password_hash,is_administrator) VALUES ($1,'owner','Owner','$argon2id$x',true)`,
      [owner],
    );
    await pool.query(
      "UPDATE native_users SET is_administrator=true WHERE id=$1",
      [friend],
    );
    const clip = await repository.create(newClip({ visibility: "private" }));
    expect(clip.visibility).toBe("private");
    expect(await repository.getPublic(clip.id, owner)).toBeNull();
    await pool.query("INSERT INTO clip_site_owner(user_id) VALUES ($1)", [
      owner,
    ]);
    await pool.query(
      "UPDATE native_users SET normalized_username='renamed' WHERE id=$1",
      [owner],
    );
    expect(await repository.getPublic(clip.id)).toBeNull();
    expect(await repository.getPublic(clip.id, friend)).toBeNull();
    expect(
      await repository.listPublic({ viewerId: friend }),
    ).not.toContainEqual(expect.objectContaining({ id: clip.id }));
    for (const viewerId of [maker, owner]) {
      expect(await repository.getPublic(clip.id, viewerId)).toMatchObject({
        visibility: "private",
      });
      expect(await repository.listPublic({ viewerId })).toContainEqual(
        expect.objectContaining({ id: clip.id }),
      );
    }
    await repository.markReady(clip.id, {
      sizeBytes: 777,
      width: 1280,
      height: 720,
    });
    expect(await repository.totalStoredBytes(owner)).toBe(
      (await repository.totalStoredBytes(friend)) + 777,
    );
    expect(await repository.setExpiry(clip.id, null, friend)).toBe(false);
    expect(await repository.deleteAny(clip.id, friend)).toBe(false);
    expect(await repository.setExpiry(clip.id, null, owner)).toBe(true);
    expect(await repository.setVisibility(clip.id, friend, "public")).toBe(
      false,
    );
    expect(await repository.setVisibility(clip.id, owner, "unlisted")).toBe(
      true,
    );
    expect(await repository.getPublic(clip.id)).toMatchObject({
      visibility: "unlisted",
      canEditClip: false,
    });
    expect(
      await repository.listPublic({ viewerId: friend }),
    ).not.toContainEqual(expect.objectContaining({ id: clip.id }));
    expect(await repository.listPublic({ viewerId: owner })).toContainEqual(
      expect.objectContaining({ id: clip.id, canEditClip: true }),
    );
    expect(
      await repository.listPublic({ viewerId: maker, publicOnly: true }),
    ).not.toContainEqual(expect.objectContaining({ id: clip.id }));
    expect(await repository.setVisibility(clip.id, maker, "public")).toBe(true);
    expect(await repository.listPublic({ viewerId: friend })).toContainEqual(
      expect.objectContaining({ id: clip.id, canEditClip: false }),
    );
    expect(
      await repository.listPublic({ viewerId: friend, publicOnly: true }),
    ).toContainEqual(expect.objectContaining({ id: clip.id }));
    expect(await repository.setVisibility(clip.id, maker, "private")).toBe(
      true,
    );
    expect(await repository.getPublic(clip.id)).toBeNull();
    expect(await repository.deleteAny(clip.id, owner)).toBe(true);
  });

  it("keeps a finished clip when its file leaves the catalogue", async () => {
    const clip = await repository.create(newClip());
    await pool.query(`DELETE FROM media_files WHERE id = $1`, [file]);
    expect((await repository.get(clip.id))?.mediaFileId).toBeNull();
  });
});
