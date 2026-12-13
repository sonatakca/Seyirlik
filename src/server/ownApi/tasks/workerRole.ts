import { ACQUISITION_JOB_TYPES } from "../acquisition/acquisitionJobs";
import { IMPORT_JOB_TYPES } from "../imports/importJobs";
import { GARBAGE_JOB_TYPES } from "../maintenance/garbageCollector";
import { MEDIA_LANE_JOB_TYPES, TRICKPLAY_LANE_JOB_TYPES } from "./jobHandlers";
import type { WorkerLane } from "./worker";
import { QUICK_JOB_TYPES } from "./quickJobs";
import { SUBTITLE_ANALYSIS_JOB_TYPE } from "../subtitles/subtitleAnalysis";

/**
 * Which half of the queue a worker process takes.
 *
 * One machine used to do everything. Once the media volume became a Google
 * Drive mount the always-on server could no longer download or encode, and a
 * second machine that is switched on by hand took that work over. Both claim
 * from the same PostgreSQL queue, so the split is a claim filter and nothing
 * else: a job waits in the queue until a worker that takes its type is running.
 *
 * - `all`: everything, as before. The default.
 * - `light`: what the site needs while the heavy machine is off — library
 *   scans, probes, TMDB metadata and artwork, subtitles, NFO. It never claims
 *   a heavy job, and it leaves processing bookkeeping (interrupted-encode
 *   recovery, storage-loss pauses) to the worker that runs the encoder.
 * - `heavy`: downloads, imports, encodes, trickplay sheets, intro detection
 *   and the scratch/download clean-up that belongs to the machine doing them.
 */
export type WorkerRole = "all" | "light" | "heavy";

/**
 * Work that holds a GPU, a download client or a local scratch disk.
 *
 * Every type outside this list is light, including any type added later, so a
 * new job runs on the always-on server unless somebody decides otherwise.
 * Library scans stay light on purpose: the server's mount only shows a file
 * once it has finished uploading, so its scan is the one that can say a title
 * is really on Drive.
 */
export const HEAVY_JOB_TYPES: readonly string[] = [
  ...MEDIA_LANE_JOB_TYPES,
  ...TRICKPLAY_LANE_JOB_TYPES,
  ...Object.values(ACQUISITION_JOB_TYPES),
  ...Object.values(IMPORT_JOB_TYPES),
  GARBAGE_JOB_TYPES.collect,
  SUBTITLE_ANALYSIS_JOB_TYPE,
];

/**
 * Speech recognition for subtitle timing: minutes of a GPU per episode.
 *
 * Its own lane at one job at a time, so two transcriptions never hold two
 * models in the laptop's eight gigabytes of video memory, and a backlog of
 * them never waits behind (or holds up) the downloads lane.
 */
export const ANALYSIS_LANE_JOB_TYPES: readonly string[] = [
  SUBTITLE_ANALYSIS_JOB_TYPE,
];

/** Work that can hold a worker for hours: an encode, a trickplay sheet. */
export const LONG_JOB_TYPES: readonly string[] = [
  ...MEDIA_LANE_JOB_TYPES,
  ...TRICKPLAY_LANE_JOB_TYPES,
];

/**
 * Work only the process that owns the encoder can do, because it goes through
 * that process's enqueuer and scratch: queueing imported files for processing,
 * and collecting the scratch the encoder leaves behind.
 */
const ENCODER_OWNED_JOB_TYPES: readonly string[] = [
  IMPORT_JOB_TYPES.process,
  GARBAGE_JOB_TYPES.collect,
];

/**
 * A bridge worker's lanes (`releaseBridge.ts`): the role's lanes without the
 * long work and without what only the encoder's owner may run. A bridge starts
 * while the old release still holds an encode, so it must never claim one, and
 * it owns no encoder to queue through.
 */
function bridgeLanes(lanes: readonly WorkerLane[]): WorkerLane[] {
  // Transcription holds the GPU the old release's encode is using.
  const left = new Set([
    ...LONG_JOB_TYPES,
    ...ENCODER_OWNED_JOB_TYPES,
    ...ANALYSIS_LANE_JOB_TYPES,
  ]);
  return lanes.flatMap((lane): WorkerLane[] => {
    if (lane.jobTypes) {
      const jobTypes = lane.jobTypes.filter((type) => !left.has(type));
      return jobTypes.length > 0 ? [{ ...lane, jobTypes }] : [];
    }
    return [
      {
        ...lane,
        excludeJobTypes: [...(lane.excludeJobTypes ?? []), ...left],
      },
    ];
  });
}

/**
 * How many processing jobs the media lane holds at once.
 *
 * Not how many encode: the encoder is one slot (`encoderSlot.ts`) that a job
 * takes only for its video epochs and its rate probe's sample encodes. The
 * rest — probing, VMAF scoring, audio, assembly, verification, publication —
 * is CPU and disk, and with three jobs the next title plans and the last one
 * verifies while this one encodes. More would mostly add jobs waiting for the
 * slot while holding their place in the queue.
 */
export const DEFAULT_MEDIA_CONCURRENCY = 3;

/** `SEYIRLIK_MEDIA_CONCURRENCY`; 1 restores one title at a time. */
export function parseMediaConcurrency(value: string | undefined): number {
  const text = value?.trim();
  if (!text) return DEFAULT_MEDIA_CONCURRENCY;
  const count = Number(text);
  if (!Number.isInteger(count) || count < 1 || count > 8) {
    throw new Error(
      "SEYIRLIK_MEDIA_CONCURRENCY must be a whole number from 1 to 8.",
    );
  }
  return count;
}

export function parseWorkerRole(value: string | undefined): WorkerRole {
  const role = value?.trim().toLowerCase() || "all";
  if (role === "all" || role === "light" || role === "heavy") return role;
  throw new Error("SEYIRLIK_WORKER_ROLE must be all, light or heavy.");
}

/**
 * What one machine in the pool can do.
 *
 * Roles split the queue in two, which was right while exactly one machine did
 * the heavy half. With several machines on at once — the always-on server, the
 * laptop that is noisy, the Mac that is not — the halves stop being the unit:
 * the server downloads and encodes but has no recogniser, the Mac encodes and
 * transcribes but keeps no download client. So a machine names what it can
 * do, and a role is only a name for a common set.
 *
 * - `library`: scans, probes, metadata, artwork, subtitles, NFO — the light half.
 * - `downloads`: the download client and the imports that move its bytes.
 * - `encode`: processing titles into packages, and queueing imported files for it.
 * - `trickplay`: seek sheets and intro detection.
 * - `transcribe`: speech recognition for subtitle timing.
 */
export type WorkerCapability =
  | "library"
  | "downloads"
  | "encode"
  | "trickplay"
  | "transcribe";

export const WORKER_CAPABILITIES: readonly WorkerCapability[] = [
  "library",
  "downloads",
  "encode",
  "trickplay",
  "transcribe",
];

const ROLE_CAPABILITIES: Record<WorkerRole, readonly WorkerCapability[]> = {
  light: ["library"],
  heavy: ["downloads", "encode", "trickplay", "transcribe"],
  all: WORKER_CAPABILITIES,
};

/**
 * `SEYIRLIK_WORKER_CAPABILITIES`, a comma-separated list; absent, the role's.
 *
 * Returned in the canonical order so two spellings of one set compare equal.
 */
export function parseWorkerCapabilities(
  value: string | undefined,
  role: WorkerRole,
): readonly WorkerCapability[] {
  const text = value?.trim();
  if (!text) return ROLE_CAPABILITIES[role];
  const named = new Set<string>();
  for (const part of text.split(",")) {
    const name = part.trim().toLowerCase();
    if (!name) continue;
    if (!(WORKER_CAPABILITIES as readonly string[]).includes(name)) {
      throw new Error(
        `SEYIRLIK_WORKER_CAPABILITIES names an unknown capability "${name}"; use ${WORKER_CAPABILITIES.join(", ")}.`,
      );
    }
    named.add(name);
  }
  if (named.size === 0) {
    throw new Error("SEYIRLIK_WORKER_CAPABILITIES names no capability.");
  }
  return WORKER_CAPABILITIES.filter((capability) => named.has(capability));
}

/** The role a capability set is exactly, if it is one. */
function presetRole(
  capabilities: readonly WorkerCapability[],
): WorkerRole | null {
  for (const role of ["light", "heavy", "all"] as const) {
    const preset = ROLE_CAPABILITIES[role];
    if (
      preset.length === capabilities.length &&
      preset.every((capability) => capabilities.includes(capability))
    ) {
      return role;
    }
  }
  return null;
}

/**
 * Work that stays on the machine that claimed it, through every retry and
 * every lost lease.
 *
 * An encode resumes from the checkpoints on its machine's scratch disk, and
 * epochs from two machines' encoders must never be assembled into one package
 * (they differ in encoder, rate control and scaler). Another machine taking it
 * over would start from nothing at best and mix encoders at worst, so the
 * claim pins it; only an operator, or the machine staying away long enough,
 * releases the pin.
 */
export const MACHINE_STICKY_JOB_TYPES: readonly string[] = [
  ...MEDIA_LANE_JOB_TYPES,
];

/**
 * Housekeeping that is about one machine's own disk or download client, and
 * so is queued once per machine, pinned to it.
 */
export const PER_MACHINE_JOB_TYPES: readonly string[] = [
  GARBAGE_JOB_TYPES.collect,
  ACQUISITION_JOB_TYPES.reconcile,
  IMPORT_JOB_TYPES.handoff,
  IMPORT_JOB_TYPES.reconcile,
];

/** The dedupe key a per-machine housekeeping job is queued under. */
export function perMachineDedupeKey(jobType: string, machine: string): string {
  return `${jobType}@${machine}`;
}

/** Whether this process owns the encoder and so the jobs that use it. */
export function ownsProcessing(
  runWorker: boolean,
  role: WorkerRole | readonly WorkerCapability[],
): boolean {
  return runWorker && capabilitiesOf(role).includes("encode");
}

/** Whether this process runs the library side of the queue. */
export function ownsLibrary(
  runWorker: boolean,
  role: WorkerRole | readonly WorkerCapability[],
): boolean {
  return runWorker && capabilitiesOf(role).includes("library");
}

/** Whether this process keeps a download client and the imports behind it. */
export function ownsDownloads(
  runWorker: boolean,
  role: WorkerRole | readonly WorkerCapability[],
): boolean {
  return runWorker && capabilitiesOf(role).includes("downloads");
}

function capabilitiesOf(
  role: WorkerRole | readonly WorkerCapability[],
): readonly WorkerCapability[] {
  return typeof role === "string" ? ROLE_CAPABILITIES[role] : role;
}

export function workerLanes(
  role: WorkerRole | readonly WorkerCapability[],
  disabledJobTypes: readonly string[],
  {
    bridge = false,
    mediaConcurrency = DEFAULT_MEDIA_CONCURRENCY,
  }: { bridge?: boolean; mediaConcurrency?: number } = {},
): WorkerLane[] {
  const preset =
    typeof role === "string" ? role : presetRole(capabilitiesOf(role));
  const lanes = preset
    ? roleLanes(preset, disabledJobTypes, mediaConcurrency)
    : capabilityLanes(capabilitiesOf(role), disabledJobTypes, mediaConcurrency);
  return bridge ? bridgeLanes(lanes) : lanes;
}

/**
 * The lanes of a set that is not one of the roles.
 *
 * Built from the same pieces as the roles, so a machine that can do
 * everything but transcribe runs exactly the lanes `all` would, minus the
 * analysis lane — and nothing it cannot do is ever claimed.
 */
function capabilityLanes(
  capabilities: readonly WorkerCapability[],
  disabledJobTypes: readonly string[],
  mediaConcurrency: number,
): WorkerLane[] {
  const can = (capability: WorkerCapability) =>
    capabilities.includes(capability);
  const lanes: WorkerLane[] = [];
  if (can("encode")) {
    lanes.push({
      name: "media",
      jobTypes: [...MEDIA_LANE_JOB_TYPES],
      concurrency: mediaConcurrency,
    });
  }
  if (can("trickplay")) {
    lanes.push({
      name: "trickplay",
      jobTypes: [...TRICKPLAY_LANE_JOB_TYPES],
      concurrency: 1,
    });
  }
  if (can("transcribe")) {
    const analysisTypes = ANALYSIS_LANE_JOB_TYPES.filter(
      (type) => !disabledJobTypes.includes(type),
    );
    if (analysisTypes.length > 0) {
      lanes.push({ name: "analysis", jobTypes: analysisTypes, concurrency: 1 });
    }
  }

  /* The heavy work that has no lane of its own: downloads, imports, clean-up. */
  const unlaned = new Set<string>();
  if (can("downloads")) {
    for (const type of Object.values(ACQUISITION_JOB_TYPES)) unlaned.add(type);
    unlaned.add(IMPORT_JOB_TYPES.run);
    unlaned.add(IMPORT_JOB_TYPES.reconcile);
    unlaned.add(IMPORT_JOB_TYPES.handoff);
  }
  if (can("encode")) unlaned.add(IMPORT_JOB_TYPES.process);
  if (can("downloads") || can("encode")) unlaned.add(GARBAGE_JOB_TYPES.collect);
  for (const type of disabledJobTypes) unlaned.delete(type);

  if (can("library")) {
    // As `all` does: the unlaned heavy work shares the library lane.
    const refused = HEAVY_JOB_TYPES.filter((type) => !unlaned.has(type));
    lanes.push(
      {
        name: "library",
        excludeJobTypes: [...new Set([...refused, ...disabledJobTypes])],
        concurrency: 3,
      },
      ...quickLane(disabledJobTypes),
    );
  } else if (unlaned.size > 0) {
    lanes.push({
      name: "downloads",
      jobTypes: HEAVY_JOB_TYPES.filter((type) => unlaned.has(type)),
      concurrency: 3,
    });
  }
  return lanes;
}

function roleLanes(
  role: WorkerRole,
  disabledJobTypes: readonly string[],
  mediaConcurrency: number,
): WorkerLane[] {
  const mediaLane: WorkerLane = {
    name: "media",
    jobTypes: [...MEDIA_LANE_JOB_TYPES],
    concurrency: mediaConcurrency,
  };
  const trickplayLane: WorkerLane = {
    name: "trickplay",
    jobTypes: [...TRICKPLAY_LANE_JOB_TYPES],
    concurrency: 1,
  };
  const analysisTypes = ANALYSIS_LANE_JOB_TYPES.filter(
    (type) => !disabledJobTypes.includes(type),
  );
  const analysisLane: WorkerLane[] =
    analysisTypes.length > 0
      ? [{ name: "analysis", jobTypes: analysisTypes, concurrency: 1 }]
      : [];
  if (role === "heavy") {
    const laned = new Set([
      ...MEDIA_LANE_JOB_TYPES,
      ...TRICKPLAY_LANE_JOB_TYPES,
      ...ANALYSIS_LANE_JOB_TYPES,
      ...disabledJobTypes,
    ]);
    return [
      mediaLane,
      trickplayLane,
      ...analysisLane,
      {
        name: "downloads",
        jobTypes: HEAVY_JOB_TYPES.filter((type) => !laned.has(type)),
        concurrency: 3,
      },
    ];
  }
  if (role === "light") {
    return [
      {
        name: "library",
        excludeJobTypes: [...HEAVY_JOB_TYPES, ...disabledJobTypes],
        concurrency: 3,
      },
      ...quickLane(disabledJobTypes),
    ];
  }
  return [
    mediaLane,
    trickplayLane,
    ...analysisLane,
    {
      name: "library",
      excludeJobTypes: [
        ...MEDIA_LANE_JOB_TYPES,
        ...TRICKPLAY_LANE_JOB_TYPES,
        ...ANALYSIS_LANE_JOB_TYPES,
        ...disabledJobTypes,
      ],
      concurrency: 3,
    },
    ...quickLane(disabledJobTypes),
  ];
}

/**
 * One slot that only short work may take (`quickJobs.ts`).
 *
 * It overlaps the library lane rather than taking these types away from it:
 * when the library lane is idle they still run three at a time, and when it is
 * full of subtitle searches this slot is the one still free. Overlap is safe
 * because both lanes claim through the same `SKIP LOCKED` statement.
 */
function quickLane(disabledJobTypes: readonly string[]): WorkerLane[] {
  const jobTypes = QUICK_JOB_TYPES.filter(
    (type) => !disabledJobTypes.includes(type),
  );
  return jobTypes.length > 0
    ? [{ name: "quick", jobTypes, concurrency: 1 }]
    : [];
}
