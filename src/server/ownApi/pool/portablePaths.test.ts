import path from "node:path";
import { describe, expect, it } from "vitest";
import { localProcessingPaths } from "./portablePaths";

const mac = path.resolve("/Users/me/SeyirlikDrive/media");

describe("localProcessingPaths", () => {
  it("moves a Windows job onto this machine's media root", () => {
    expect(
      localProcessingPaths(
        {
          processingJobId: "job",
          sourcePath: "D:\\media\\Movies\\Scarface (1983)\\src\\Scarface.mkv",
          relativePath: "Movies/Scarface (1983)/src/Scarface.mkv",
          titleRoot: "D:\\media\\Movies\\Scarface (1983)",
        },
        mac,
      ),
    ).toEqual({
      processingJobId: "job",
      sourcePath: path.resolve(
        mac,
        "Movies",
        "Scarface (1983)",
        "src",
        "Scarface.mkv",
      ),
      relativePath: "Movies/Scarface (1983)/src/Scarface.mkv",
      titleRoot: path.resolve(mac, "Movies", "Scarface (1983)"),
    });
  });

  it("matches the Windows root without regard to case", () => {
    const moved = localProcessingPaths(
      {
        sourcePath: "d:\\Media\\Series\\Ezel\\Season 1\\e01.mkv",
        relativePath: "Series/Ezel/Season 1/e01.mkv",
        titleRoot: "D:\\media\\Series\\Ezel",
      },
      mac,
    );
    expect(moved.titleRoot).toBe(path.resolve(mac, "Series", "Ezel"));
  });

  it("leaves a job alone when it is already this machine's", () => {
    const own = {
      sourcePath: path.resolve(mac, "Movies", "A", "a.mkv"),
      relativePath: "Movies/A/a.mkv",
      titleRoot: path.resolve(mac, "Movies", "A"),
    };
    expect(localProcessingPaths(own, mac)).toBe(own);
  });

  it("re-roots a POSIX job too", () => {
    expect(
      localProcessingPaths(
        {
          sourcePath: "/srv/media/Movies/A/a.mkv",
          relativePath: "Movies/A/a.mkv",
        },
        mac,
      ).sourcePath,
    ).toBe(path.resolve(mac, "Movies", "A", "a.mkv"));
  });

  it("refuses a source that does not end in its relative path", () => {
    expect(() =>
      localProcessingPaths(
        {
          sourcePath: "D:\\media\\Movies\\B\\b.mkv",
          relativePath: "Movies/A/a.mkv",
        },
        mac,
      ),
    ).toThrow(/refusing to guess/);
  });

  it("refuses a title root outside the media root", () => {
    expect(() =>
      localProcessingPaths(
        {
          sourcePath: "D:\\media\\Movies\\A\\a.mkv",
          relativePath: "Movies/A/a.mkv",
          titleRoot: "C:\\elsewhere\\A",
        },
        mac,
      ),
    ).toThrow(/not inside the media root/);
  });

  it("refuses a relative path that climbs", () => {
    expect(() =>
      localProcessingPaths(
        { sourcePath: "D:\\media\\a.mkv", relativePath: "../a.mkv" },
        mac,
      ),
    ).toThrow(/Unusable relative path/);
  });
});
