import { describe, expect, it } from "vitest";
import { ACQUISITION_JOB_TYPES } from "../acquisition/acquisitionJobs";
import { IMPORT_JOB_TYPES } from "../imports/importJobs";
import { GARBAGE_JOB_TYPES } from "../maintenance/garbageCollector";
import { SUBTITLE_JOB_TYPES } from "../subtitles/subtitleJobs";
import { JOB_TYPES } from "./jobHandlers";
import { SUBTITLE_ANALYSIS_JOB_TYPE } from "../subtitles/subtitleAnalysis";
import {
  ANALYSIS_LANE_JOB_TYPES,
  DEFAULT_MEDIA_CONCURRENCY,
  HEAVY_JOB_TYPES,
  LONG_JOB_TYPES,
  MACHINE_STICKY_JOB_TYPES,
  ownsDownloads,
  ownsLibrary,
  ownsProcessing,
  parseMediaConcurrency,
  parseWorkerCapabilities,
  parseWorkerRole,
  perMachineDedupeKey,
  workerLanes,
} from "./workerRole";
import type { WorkerLane } from "./worker";
import {
  DEFAULT_JOB_PRIORITY,
  QUICK_JOB_PRIORITY,
  QUICK_JOB_TYPES,
  defaultJobPriority,
} from "./quickJobs";

/** Which lane of these would claim a job of this type, if any. */
function claimingLane(lanes: WorkerLane[], jobType: string): string | null {
  for (const lane of lanes) {
    if (lane.jobTypes && !lane.jobTypes.includes(jobType)) continue;
    if (lane.excludeJobTypes?.includes(jobType)) continue;
    return lane.name;
  }
  return null;
}

const EVERY_TYPE = [
  ...Object.values(JOB_TYPES),
  ...Object.values(ACQUISITION_JOB_TYPES),
  ...Object.values(IMPORT_JOB_TYPES),
  ...Object.values(SUBTITLE_JOB_TYPES),
  GARBAGE_JOB_TYPES.collect,
  SUBTITLE_ANALYSIS_JOB_TYPE,
  "nfo.export",
  "some.type-added-later",
];

describe("worker roles", () => {
  it("defaults to all and refuses an unknown role", () => {
    expect(parseWorkerRole(undefined)).toBe("all");
    expect(parseWorkerRole(" Light ")).toBe("light");
    expect(parseWorkerRole("heavy")).toBe("heavy");
    expect(() => parseWorkerRole("gpu")).toThrow(/SEYIRLIK_WORKER_ROLE/);
  });

  it("splits every job type between light and heavy exactly once", () => {
    const light = workerLanes("light", []);
    const heavy = workerLanes("heavy", []);
    for (const type of EVERY_TYPE) {
      const claimedByLight = claimingLane(light, type) !== null;
      const claimedByHeavy = claimingLane(heavy, type) !== null;
      expect({ type, both: claimedByLight && claimedByHeavy }).toEqual({
        type,
        both: false,
      });
      expect({ type, either: claimedByLight || claimedByHeavy }).toEqual({
        type,
        either: true,
      });
    }
  });

  it("keeps what the site needs on the light side", () => {
    const light = workerLanes("light", []);
    for (const type of [
      JOB_TYPES.libraryScan,
      JOB_TYPES.mediaProbe,
      JOB_TYPES.metadataRefresh,
      JOB_TYPES.metadataScan,
      SUBTITLE_JOB_TYPES.run,
      SUBTITLE_JOB_TYPES.sync,
      "some.type-added-later",
    ]) {
      expect({ type, lane: claimingLane(light, type) }).toEqual({
        type,
        lane: "library",
      });
    }
  });

  it("gives downloads, imports, encodes and clean-up to the heavy side", () => {
    const heavy = workerLanes("heavy", []);
    expect(claimingLane(heavy, JOB_TYPES.mediaProcess)).toBe("media");
    expect(claimingLane(heavy, JOB_TYPES.trickplayGenerate)).toBe("trickplay");
    expect(claimingLane(heavy, JOB_TYPES.segmentsDetect)).toBe("trickplay");
    for (const type of [
      ACQUISITION_JOB_TYPES.submit,
      IMPORT_JOB_TYPES.run,
      GARBAGE_JOB_TYPES.collect,
    ]) {
      expect(claimingLane(heavy, type)).toBe("downloads");
    }
    expect(HEAVY_JOB_TYPES).not.toContain(JOB_TYPES.libraryScan);
  });

  it("keeps the lanes a single machine always had", () => {
    // Without a recogniser declared, as every host was before transcription.
    const all = workerLanes("all", [
      SUBTITLE_JOB_TYPES.run,
      SUBTITLE_ANALYSIS_JOB_TYPE,
    ]);
    expect(all.map((lane) => lane.name)).toEqual([
      "media",
      "trickplay",
      "library",
      "quick",
    ]);
    expect(claimingLane(all, IMPORT_JOB_TYPES.run)).toBe("library");
    expect(claimingLane(all, SUBTITLE_JOB_TYPES.run)).toBeNull();
  });

  it("runs a few titles at once in the media lane, and only there", () => {
    for (const role of ["heavy", "all"] as const) {
      const lanes = workerLanes(role, []);
      expect(lanes.find((lane) => lane.name === "media")?.concurrency).toBe(
        DEFAULT_MEDIA_CONCURRENCY,
      );
      expect(lanes.find((lane) => lane.name === "trickplay")?.concurrency).toBe(
        1,
      );
      expect(
        workerLanes(role, [], { mediaConcurrency: 1 }).find(
          (lane) => lane.name === "media",
        )?.concurrency,
      ).toBe(1);
    }
    expect(parseMediaConcurrency(undefined)).toBe(DEFAULT_MEDIA_CONCURRENCY);
    expect(parseMediaConcurrency(" 2 ")).toBe(2);
    for (const bad of ["0", "1.5", "nine", "9"]) {
      expect(() => parseMediaConcurrency(bad)).toThrow(
        /SEYIRLIK_MEDIA_CONCURRENCY/,
      );
    }
  });

  /*
   * A bridge runs beside a worker that still holds an encode. It must never
   * take long work, nor the work that goes through the encoder's own scratch
   * and enqueuer, and it should take everything else its role takes.
   */
  it("gives a bridge the short half of its role and nothing that holds the encoder", () => {
    for (const role of ["heavy", "all"] as const) {
      const bridge = workerLanes(role, [], { bridge: true });
      const full = workerLanes(role, []);
      for (const type of EVERY_TYPE) {
        const owned =
          LONG_JOB_TYPES.includes(type) ||
          ANALYSIS_LANE_JOB_TYPES.includes(type) ||
          type === IMPORT_JOB_TYPES.process ||
          type === GARBAGE_JOB_TYPES.collect;
        expect(claimingLane(bridge, type) !== null, `${role} ${type}`).toBe(
          !owned && claimingLane(full, type) !== null,
        );
      }
    }
    expect(
      workerLanes("heavy", [], { bridge: true }).map((lane) => lane.name),
    ).toEqual(["downloads"]);
    expect(LONG_JOB_TYPES).toContain(JOB_TYPES.mediaProcess);
  });

  it("transcribes one at a time, only where a recogniser is declared", () => {
    for (const role of ["heavy", "all"] as const) {
      expect(
        claimingLane(workerLanes(role, []), SUBTITLE_ANALYSIS_JOB_TYPE),
      ).toBe("analysis");
      expect(
        claimingLane(
          workerLanes(role, [SUBTITLE_ANALYSIS_JOB_TYPE]),
          SUBTITLE_ANALYSIS_JOB_TYPE,
        ),
      ).toBeNull();
      expect(
        workerLanes(role, []).find((lane) => lane.name === "analysis")
          ?.concurrency,
      ).toBe(1);
    }
    // The always-on server never transcribes, recogniser or not.
    expect(
      claimingLane(workerLanes("light", []), SUBTITLE_ANALYSIS_JOB_TYPE),
    ).toBeNull();
  });

  /*
   * Three subtitle searches filled the library lane and a scan pressed from
   * the dashboard waited minutes for a second of work. The quick slot claims
   * only short work, so it is free whenever the library lane is not.
   */
  it("keeps one slot for short work wherever the library side runs", () => {
    for (const role of ["light", "all"] as const) {
      for (const bridge of [false, true]) {
        const quick = workerLanes(role, [], { bridge }).filter(
          (lane) => lane.name === "quick",
        );
        expect(quick).toEqual([
          {
            name: "quick",
            jobTypes: [...QUICK_JOB_TYPES],
            concurrency: 1,
          },
        ]);
      }
    }
    expect(QUICK_JOB_TYPES).toEqual([
      JOB_TYPES.libraryScan,
      JOB_TYPES.metadataRefresh,
      JOB_TYPES.libraryMaintenance,
    ]);
    // Never long work, never anything the heavy machine owns.
    for (const type of QUICK_JOB_TYPES) {
      expect(HEAVY_JOB_TYPES).not.toContain(type);
      expect(LONG_JOB_TYPES).not.toContain(type);
    }
    expect(workerLanes("heavy", []).some((lane) => lane.name === "quick")).toBe(
      false,
    );
    // A disabled type stays disabled in the quick slot as well.
    expect(
      workerLanes("light", [JOB_TYPES.metadataRefresh]).find(
        (lane) => lane.name === "quick",
      )?.jobTypes,
    ).toEqual([JOB_TYPES.libraryScan, JOB_TYPES.libraryMaintenance]);
  });

  it("puts short work just ahead of the default and behind the all-in-one pass", () => {
    expect(defaultJobPriority(JOB_TYPES.libraryScan)).toBe(QUICK_JOB_PRIORITY);
    expect(defaultJobPriority(SUBTITLE_JOB_TYPES.run)).toBe(
      DEFAULT_JOB_PRIORITY,
    );
    expect(QUICK_JOB_PRIORITY).toBeLessThan(DEFAULT_JOB_PRIORITY);
    expect(QUICK_JOB_PRIORITY).toBeGreaterThan(90);
  });

  it("leaves encode bookkeeping to the worker that runs the encoder", () => {
    expect(ownsProcessing(true, "light")).toBe(false);
    expect(ownsProcessing(true, "heavy")).toBe(true);
    expect(ownsProcessing(true, "all")).toBe(true);
    expect(ownsProcessing(false, "all")).toBe(false);
    expect(ownsLibrary(true, "heavy")).toBe(false);
    expect(ownsLibrary(true, "light")).toBe(true);
  });
});

describe("worker capabilities", () => {
  it("defaults to the role's set and refuses an unknown or empty one", () => {
    expect(parseWorkerCapabilities(undefined, "light")).toEqual(["library"]);
    expect(parseWorkerCapabilities("", "heavy")).toEqual([
      "downloads",
      "encode",
      "trickplay",
      "transcribe",
    ]);
    // Canonical order, whatever the spelling.
    expect(parseWorkerCapabilities(" Encode , library", "light")).toEqual([
      "library",
      "encode",
    ]);
    expect(() => parseWorkerCapabilities("encode,gpu", "all")).toThrow(
      /unknown capability "gpu"/,
    );
    expect(() => parseWorkerCapabilities(" , ", "all")).toThrow(
      /names no capability/,
    );
  });

  it("runs exactly the role's lanes when a set is a role", () => {
    expect(workerLanes(parseWorkerCapabilities("library", "all"), [])).toEqual(
      workerLanes("light", []),
    );
    expect(
      workerLanes(
        parseWorkerCapabilities("downloads,encode,trickplay,transcribe", "all"),
        [],
      ),
    ).toEqual(workerLanes("heavy", []));
    expect(
      workerLanes(
        parseWorkerCapabilities(
          "library,downloads,encode,trickplay,transcribe",
          "light",
        ),
        [],
      ),
    ).toEqual(workerLanes("all", []));
  });

  it("gives the always-on server everything but transcription", () => {
    const server = workerLanes(
      parseWorkerCapabilities("library,downloads,encode,trickplay", "light"),
      [],
    );
    expect(claimingLane(server, JOB_TYPES.mediaProcess)).toBe("media");
    expect(claimingLane(server, JOB_TYPES.trickplayGenerate)).toBe("trickplay");
    expect(claimingLane(server, ACQUISITION_JOB_TYPES.submit)).toBe("library");
    expect(claimingLane(server, IMPORT_JOB_TYPES.run)).toBe("library");
    expect(claimingLane(server, IMPORT_JOB_TYPES.process)).toBe("library");
    expect(claimingLane(server, GARBAGE_JOB_TYPES.collect)).toBe("library");
    expect(claimingLane(server, JOB_TYPES.libraryScan)).toBe("library");
    expect(claimingLane(server, SUBTITLE_ANALYSIS_JOB_TYPE)).toBeNull();
    expect(server.some((lane) => lane.name === "quick")).toBe(true);
  });

  it("gives a silent encoder no downloads and none of the library", () => {
    const mac = workerLanes(
      parseWorkerCapabilities("encode,trickplay,transcribe", "light"),
      [],
    );
    expect(claimingLane(mac, JOB_TYPES.mediaProcess)).toBe("media");
    expect(claimingLane(mac, SUBTITLE_ANALYSIS_JOB_TYPE)).toBe("analysis");
    expect(claimingLane(mac, IMPORT_JOB_TYPES.process)).toBe("downloads");
    expect(claimingLane(mac, GARBAGE_JOB_TYPES.collect)).toBe("downloads");
    for (const type of [
      ...Object.values(ACQUISITION_JOB_TYPES),
      IMPORT_JOB_TYPES.run,
      IMPORT_JOB_TYPES.handoff,
      JOB_TYPES.libraryScan,
      "some.type-added-later",
    ]) {
      expect(claimingLane(mac, type)).toBeNull();
    }
  });

  it("claims nothing it has no capability for, for every known type", () => {
    for (const capability of [
      "library",
      "downloads",
      "encode",
      "trickplay",
      "transcribe",
    ] as const) {
      const lanes = workerLanes([capability], []);
      for (const type of EVERY_TYPE) {
        const lane = claimingLane(lanes, type);
        if (lane === null) continue;
        if (capability === "library") {
          expect(HEAVY_JOB_TYPES).not.toContain(type);
        } else {
          expect(HEAVY_JOB_TYPES).toContain(type);
        }
      }
    }
  });

  it("answers ownership from capabilities as it did from roles", () => {
    expect(ownsProcessing(true, ["library", "encode"])).toBe(true);
    expect(ownsProcessing(true, ["downloads"])).toBe(false);
    expect(ownsDownloads(true, ["downloads"])).toBe(true);
    expect(ownsDownloads(true, "light")).toBe(false);
    expect(ownsDownloads(true, "heavy")).toBe(true);
    expect(ownsLibrary(true, ["encode"])).toBe(false);
  });

  it("pins encodes to their machine and keys housekeeping per machine", () => {
    expect(MACHINE_STICKY_JOB_TYPES).toEqual([JOB_TYPES.mediaProcess]);
    expect(perMachineDedupeKey(GARBAGE_JOB_TYPES.collect, "MSI")).toBe(
      "storage.collect@MSI",
    );
  });
});
