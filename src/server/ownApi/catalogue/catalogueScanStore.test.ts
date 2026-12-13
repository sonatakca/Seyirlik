import { describe, expect, it } from "vitest";
import type { DatabasePool } from "../database/databasePool";
import { createCatalogueScanStore } from "./catalogueScanStore";

describe("catalogue scan subtitle association", () => {
  it("moves sidecars off missing cuts and onto the active primary file", async () => {
    const calls: Array<{ sql: string; values: unknown[] | undefined }> = [];
    let released = false;
    // The replacement runs in one transaction on a client of its own.
    const client = {
      query: async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        return sql.includes("SELECT id FROM media_files")
          ? { rows: [{ id: "active-file" }] }
          : { rows: [] };
      },
      release: () => {
        released = true;
      },
    };
    const pool = {
      connect: async () => client,
    } as unknown as DatabasePool;

    await createCatalogueScanStore(pool).replaceExternalSubtitles("item-1", [
      {
        relativePath: "Movies/Movie/Movie.tr.srt",
        codec: "subrip",
        isText: true,
        language: "tr",
        isDefault: false,
        isForced: false,
      },
    ]);

    const statements = calls.map((call) => call.sql);
    expect(statements[0]).toBe("BEGIN");
    // Only a file that is still there can carry the sidecars.
    expect(statements[1]).toContain("missing_since IS NULL");
    const removal = calls.find((call) =>
      call.sql.includes("DELETE FROM media_streams"),
    );
    expect(removal?.sql).toContain(
      "media_file_id IN (SELECT id FROM media_files WHERE item_id=$1)",
    );
    expect(removal?.values).toEqual(["item-1", "active-file", []]);
    const insert = calls.find((call) =>
      call.sql.includes("INSERT INTO media_streams"),
    );
    expect(insert?.values).toEqual([
      "active-file",
      10_000,
      "subrip",
      "tr",
      false,
      false,
      true,
      "Movies/Movie/Movie.tr.srt",
    ]);
    expect(statements.at(-1)).toBe("COMMIT");
    expect(released).toBe(true);
  });
});
