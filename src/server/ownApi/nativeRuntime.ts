import { stat, statfs } from "node:fs/promises";
import type { PublicationCache } from "../../renditions/adaptive/publishTitle";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import type { OwnApiRouteHandler } from "./ownApiHandler";
import {
  createDatabasePool,
  checkDatabaseReadiness,
  validateDatabaseConnection,
  validateNativeIdentitySchema,
  type DatabasePool,
} from "./database/databasePool";
import { parseDatabaseConfig } from "./database/databaseConfig";
import {
  readNewerMigrations,
  validateMigrationsApplied,
} from "./database/migrationRunner";
import { createUserRepository } from "./users/userRepository";
import { createSessionRepository } from "./auth/sessionRepository";
import { createArgon2PasswordHasher } from "./auth/passwords";
import { createNativeAuthService } from "./auth/authService";
import { parseNativeAuthConfig } from "./auth/authConfig";
import { createNativeAuthHttpHandler } from "./auth/authHttpHandler";
import {
  createOwnApiRouter,
  type RoutePrincipal,
  type RouteDefinition,
} from "./api/router";
import { parseCookies, uniqueCookie } from "./api/http";
import { createCatalogueRepository } from "./catalogue/catalogueRepository";
import { createCatalogueScanStore } from "./catalogue/catalogueScanStore";
import { createHomeRepository } from "./catalogue/homeRepository";
import { createFileEpisodeRepository } from "./catalogue/fileEpisodes";
import { createCatalogueService } from "./catalogue/catalogueService";
import { createCatalogueRoutes } from "./catalogue/catalogueRoutes";
import { createCurationRepository } from "./curation/curationRepository";
import { createCurationRoutes } from "./curation/curationRoutes";
import { createImageRepository } from "./images/imageRepository";
import { createShareCards } from "./share/shareCards";
import { createShareRepository } from "./share/shareRepository";
import { createShareRoutes } from "./share/shareRoutes";
import { createClipRepository } from "./clips/clipRepository";
import { createClipRoutes } from "./clips/clipRoutes";
import { createClipService } from "./clips/clipService";
import { createPlaybackMediaInputs } from "./playback/mediaInputs";
import { createImageStorage } from "./images/imageStorage";
import { createImageRoutes } from "./images/imageRoutes";
import { migrateTitleArtwork } from "./images/titleArtworkMigration";
import { createBookRoutes } from "./books/bookRoutes";
import { createBookPositionRepository } from "./books/bookPositionRepository";
import { createBookPositionRoutes } from "./books/bookPositionRoutes";
import { createBookMarkRepository } from "./books/bookMarkRepository";
import { createBookMarkRoutes } from "./books/bookMarkRoutes";
import { createBookSearch } from "./books/bookSearch";
import { createBookSearchProcess } from "./books/bookSearchProcess";
import { createBookSearchRoutes } from "./books/bookSearchRoutes";
import { createNarrationRepository } from "./books/narration/narrationRepository";
import {
  createNarrationRoutes,
  createNarratorResolver,
} from "./books/narration/narrationRoutes";
import { createNarrationStore } from "./books/narration/narrationStore";
import { startBookPreindexing } from "./books/bookPreindexing";
import { createBookUploader } from "./books/bookUpload";
import { createMetadataRepository } from "./metadata/metadataRepository";
import { createMetadataService } from "./metadata/metadataService";
import { createMetadataRoutes } from "./metadata/metadataRoutes";
import { createArtworkRoutes } from "./metadata/artworkRoutes";
import { createTmdbClient } from "./metadata/tmdbClient";
import { createUserStateRepository } from "./progress/userStateRepository";
import { createProgressRoutes } from "./progress/progressRoutes";
import { reapPlaybackRuntime } from "./playback/playbackReaper";
import { createPlaybackSessionStore } from "./playback/playbackSessionStore";
import {
  PLAYBACK_RENDITION_ROUTE_BASE,
  createPlaybackRoutes,
} from "./playback/playbackRoutes";
import { createRenditionService } from "../renditionService";
import {
  createLibraryRepository,
  parseLibraryDefinitions,
} from "./libraries/libraryRepository";
import { createJobQueue } from "./tasks/jobQueue";
import { createWorker, type WorkerControl } from "./tasks/worker";
import {
  createJobHandlers,
  JOB_TYPES,
  MEDIA_LANE_JOB_TYPES,
} from "./tasks/jobHandlers";
import {
  MACHINE_STICKY_JOB_TYPES,
  ownsDownloads,
  ownsLibrary,
  ownsProcessing,
  parseMediaConcurrency,
  parseWorkerCapabilities,
  parseWorkerRole,
  perMachineDedupeKey,
  workerLanes,
} from "./tasks/workerRole";
import { createLibraryChangeMonitor } from "./scanner/libraryChanges";
import { parseDeleteMissing, parseRescanMinutes } from "./scanner/scanSettings";
import {
  deviceLossEvidence,
  jobsToPauseOnLoss,
} from "./processing/storageLoss";
import { createTaskRoutes } from "./tasks/taskRoutes";
import { createProcessingJobStore } from "./processing/jobStore";
import {
  workspaceClaim,
  workspaceRetentionFromEnvironment,
} from "./processing/workspaceRetention";
import {
  createHardwareDetector,
  createProcessingRoutes,
} from "./processing/processingRoutes";
import { createProcessingEnqueuer } from "./processing/processingEnqueue";
import { createPackageIndex } from "./processing/packageIndex";
import {
  createImportProcessingStore,
  createImportProcessingSweep,
} from "./imports/importProcessing";
import {
  createDatabaseImportUploadStore,
  followImportUploads,
} from "./imports/importUploads";
import { createProcessingJobRunner } from "./processing/jobRunner";
import {
  createDatabaseDriveUploadStore,
  createDriveRcClient,
  publicationCacheReserveBytes,
  createDriveUploadTracker,
  driveRcConfigFromEnvironment,
} from "./processing/driveUpload";
import {
  createDatabaseSourceCleanupStore,
  createSourceCleanup,
  packageGapsOnDrive,
} from "./processing/sourceCleanup";
import {
  createDatabaseLiveProgressStore,
  pruneLiveProgress,
  shareLiveProgress,
} from "./processing/liveProgress";
import {
  resolveTitleRoot,
  titleRootLayoutForKind,
} from "../../renditions/adaptive/titleRoot";
import { createStorageWatchdog } from "../../renditions/processing/storageWatchdog";
import { createStorageIncidentStore } from "./processing/storageIncidentStore";
import {
  createStorageGuard,
  shouldRereadIncident,
} from "./processing/storageGuard";
import { createVolumeIdentityProbe } from "../../renditions/processing/volumeIdentityProbe";
import { runBoundedProcess } from "../../renditions/processExecution";
import { jobRecordsStorageFault } from "./processing/recoveryPolicy";
import {
  AUTOMATIC_REQUEUE_PAUSE_REASON,
  OPERATOR_HELD_PAUSE_REASONS,
  reconcileInterruptedJobs,
} from "./processing/interruptedJobs";
import {
  checkpointCountersFor,
  describeCheckpointRecovery,
  readCheckpointRecovery,
} from "./processing/checkpointTruth";
import type { RenditionPaths } from "../../renditions/analysis";
import {
  prepareProcessingStorageRoles,
  sweepAbandonedWorkspaces,
} from "../../renditions/storageRoles";
import { createProbeService } from "./probe/probeService";
import { createTrickplayService } from "./trickplay/trickplayService";
import { createSegmentService } from "./segments/segmentService";
import {
  createAlertClient,
  parseAlertConfig,
  storageTransitionEvent,
} from "./alerts/alertClient";
import { createAlertRoutes } from "./alerts/alertRoutes";
import { createDownloadRoutes } from "./downloads/downloadRoutes";
import { createCollectionRepository } from "./collections/collectionRepository";
import { createTrickplayRoutes } from "./trickplay/trickplayRoutes";
import { createUserRoutes } from "./users/userRoutes";
import { createInviteRoutes } from "./users/inviteRoutes";
import { createInviteRepository } from "./auth/invites";
import { createSignupService } from "./auth/signupService";
import { createTurnstileVerifier } from "./auth/turnstile";
import { createSyncplayRepository } from "./syncplay/syncplayRepository";
import { createSyncplayRoutes } from "./syncplay/syncplayRoutes";
import { createSyncplayRuntime } from "./syncplay/syncplayRuntime";
import {
  createNodeOrganizerFileSystem,
  createNodeScannerFileSystem,
} from "./scanner/nodeFileSystem";
import { parseNfoConfig, writesFiles } from "./nfo/nfoConfig";
import { parseOrganizeMode } from "./scanner/organizeConfig";
import { createQueuedWorkRetargeter } from "./processing/retargetQueuedWork";
import { createOriginalLanguageLookup } from "./processing/originalLanguage";
import { createNfoRepository } from "./nfo/nfoRepository";
import { createNfoWriter } from "./nfo/nfoWriter";
import { createNfoService } from "./nfo/nfoService";
import { createNfoJobHandlers } from "./nfo/nfoJobs";
import { createNfoRoutes } from "./nfo/nfoRoutes";
import { createSystemRoutes } from "./system/systemRoutes";
import { parseIndexerConfig } from "./indexers/indexerConfig";
import { createIndexerRegistry } from "./indexers/indexerRegistry";
import { createIndexerSearchService } from "./indexers/searchService";
import { createIndexerRoutes } from "./indexers/indexerRoutes";
import { createPolicyRepository } from "./releases/policyRepository";
import { createReleaseRoutes } from "./releases/releaseRoutes";
import { createBlocklistRepository } from "./releases/blocklistRepository";
import {
  createAcquisitionFallback,
  createCatalogueEpisodeLookup,
  createCatalogueTitleIdentifier,
} from "./acquisition/acquisitionFallback";
import { createMonitoringRepository } from "./releases/monitoringRepository";
import { createWantedRoutes } from "./catalogue/wantedRoutes";
import {
  cacheSeriesCatalogue,
  createLibraryAdminRepository,
  loadTitleDetail,
} from "./catalogue/libraryAdmin";
import {
  createMissingSearchJobHandler,
  MISSING_SEARCH_JOB_TYPE,
  missingEpisodePlan,
} from "./acquisition/missingEpisodes";
import { createLibraryAdminRoutes } from "./catalogue/libraryAdminRoutes";
import { createDatabaseRenditionRegistryStore } from "./processing/renditionRegistryStore";
import { createTitleRemoval } from "./catalogue/titleRemoval";
import {
  createDriveFolders,
  driveFoldersConfigFromEnvironment,
} from "./catalogue/driveFolders";
import { createMonitoringRoutes } from "./releases/monitoringRoutes";
import {
  parseSabnzbdConfig,
  parseSabnzbdMachines,
} from "./acquisition/acquisitionConfig";
import { createSabnzbdClient, type SabnzbdClient } from "./acquisition/sabnzbd";
import { createAcquisitionRepository } from "./acquisition/acquisitionRepository";
import { createAcquisitionService } from "./acquisition/acquisitionService";
import {
  ACQUISITION_JOB_TYPES,
  createAcquisitionJobHandlers,
} from "./acquisition/acquisitionJobs";
import { createAcquisitionRoutes } from "./acquisition/acquisitionRoutes";
import { parseImportConfig } from "./imports/importConfig";
import { parseSubtitleConfig } from "./subtitles/subtitleConfig";
import {
  createSubtitleAnalysisHandler,
  createSubtitleAnalysisStore,
  parseAsrConfig,
  parseEmbeddingConfig,
  SUBTITLE_ANALYSIS_JOB_TYPE,
  transcriptAnchors,
} from "./subtitles/subtitleAnalysis";
import {
  createTransformersEmbedder,
  DEFAULT_SUBTITLE_EMBEDDING_MODEL,
  SUBTITLE_EMBEDDING_MODELS,
} from "./subtitles/subtitleEmbedder";
import type { MeaningEvidence } from "./subtitles/subtitleSync";
import {
  createSubtitleRuntime,
  disabledSubtitleJobTypes,
} from "./subtitles/subtitleRuntime";
import { createSubtitleRoutes } from "./subtitles/subtitleRoutes";
import type { TitleReferences } from "./subtitles/subtitleReferences";
import { createSubtitleUploader } from "./subtitles/subtitleUpload";
import { createProviderSessionVault } from "./subtitles/providerSessionVault";
import { createOpenSubtitlesAccounts } from "./subtitles/openSubtitlesAccounts";
import {
  createOpenSubtitlesProvider,
  OPENSUBTITLES_ID,
} from "./subtitles/openSubtitlesProvider";
import {
  createTurkceAltyaziProvider,
  SEYIRLIK_USER_AGENT,
  TURKCE_ALTYAZI_ID,
} from "./subtitles/turkceAltyaziProvider";
import type {
  SubtitleProvider,
  ProviderSessionManager,
} from "./subtitles/subtitleProvider";
import type { PlaybackRefreshBoundary } from "./playback/playbackRefresh";
import { createImportRepository } from "./imports/importRepository";
import { createImportService } from "./imports/importService";
import { createImportSpaceCheck } from "./imports/importSpace";
import { ownedFolderForItem } from "./imports/importFolder";
import { createImportOperations } from "./imports/importOperations";
import { createNodeReadFileSystem } from "./imports/importFileSystem";
import {
  createImportJobHandlers,
  IMPORT_JOB_TYPES,
} from "./imports/importJobs";
import { createImportRoutes } from "./imports/importRoutes";
import {
  createGarbageJobHandler,
  GARBAGE_JOB_TYPES,
} from "./maintenance/garbageCollector";
import {
  createImportHandoff,
  createImportStarter,
} from "./imports/importStarter";
import {
  createConfigurationRoutes,
  describeHost,
} from "./system/configurationRoutes";
import { createBackupRepository } from "./system/backupRepository";
import type { RestartController } from "../restartController";
import type { StartupPhaseReporter } from "../startup/startupCoordinator";
import type { PlaybackSessionManager } from "../../lib/playback-planner/playbackSessionManager";
import { localProcessingPaths } from "./pool/portablePaths";
import {
  createMachineRegistry,
  createMachineRoutes,
  MACHINE_HEARTBEAT_MS,
  ORPHAN_AFTER_MS,
  parseWorkerRank,
} from "./pool/machineRegistry";
import { readVolumeSpace } from "./processing/volumeSpace";

type Environment = Record<string, string | undefined>;

/**
 * Where the database is, with nothing that could sign in to it.
 *
 * The connection string carries a password, and this value is written to the
 * process log and held in the startup snapshot. Host, port and database name
 * are what an operator needs to tell "the wrong database" from "the right one,
 * not up yet"; the credentials are what must never leave the environment.
 */
function describeDatabaseTarget(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    const database = url.pathname.replace(/^\//, "");
    return `${url.hostname}${url.port ? `:${url.port}` : ""}${database ? `/${database}` : ""}`;
  } catch {
    return "the configured database";
  }
}

export interface NativeRuntime {
  routeHandler: OwnApiRouteHandler;
  resolveRouteTemplate(pathname: string): string | undefined;
  databaseCheck(): Promise<"available" | "unavailable">;
  jobsCheck(): Promise<"available" | "unavailable">;
  /**
   * The job loop, for a dedicated worker process that hands itself over to a
   * newer release between jobs. Absent when this process runs no worker.
   */
  worker?: WorkerControl;
  close(): Promise<void>;
}

export interface CreateNativeRuntimeOptions {
  subtitleProviders?: readonly SubtitleProvider[];
  subtitleSessions?: ProviderSessionManager;
  playbackRefresh?: PlaybackRefreshBoundary;
  environment?: Environment;
  publicOrigin?: string;
  /** Explicitly allowed browser origins; trusted for mutations as well as CORS. */
  trustedOrigins?: ReadonlySet<string>;
  mediaRoot: string;
  sessionManager: PlaybackSessionManager;
  ffmpegPath?: string;
  ffprobePath?: string;
  softwareTranscodeThreads?: number;
  /** Where cached artwork is written; defaults to the generated-storage volume. */
  generatedStoragePath: string;
  /** Set false in tests and in a dedicated worker process. */
  runWorker?: boolean;
  /**
   * Tell the alert service, every minute, that this server is alive. Only the
   * process that serves people should: the alert service calls the server
   * down when these stop.
   */
  heartbeat?: boolean;
  /**
   * Prepare every book for search in the background. Only the process that
   * answers searches should: each process that did would load its own copy of
   * the embedding model.
   */
  preindexBooks?: boolean;
  /**
   * End idle playback sessions and stop their FFmpeg processes. Only the
   * process that serves playback should: it alone holds those processes, and a
   * worker that ended a row would leave the server's FFmpeg running.
   */
  servesPlayback?: boolean;
  /**
   * Where the `database` and `processing` startup phases are reported.
   *
   * Reported from in here rather than from the caller because only this
   * function knows where the database work ends and the processing state work
   * begins — and the gap between them is minutes on a first run against a large
   * library, which is precisely the interval an operator was previously left
   * guessing about. Absent in the worker and in tests, where nothing is
   * watching.
   */
  startup?: StartupPhaseReporter;
  /**
   * Exposes the administrator restart endpoints.
   *
   * Owned by whoever owns the process, not by the runtime: the runtime can
   * close its own resources but has no business deciding that the process
   * should end. Absent in the worker and in tests, where the routes simply do
   * not exist.
   */
  restartController?: RestartController;
}

const EXPIRED_SESSION_CLEANUP_INTERVAL_MS = 15 * 60_000;
/**
 * How often to ask SABnzbd what became of Seyirlik's jobs.
 *
 * Frequent enough that a finished download is noticed while somebody is still
 * watching the page, and rare enough that a downloader working through a large
 * backlog is not answering a queue listing every few seconds.
 */
const ACQUISITION_RECONCILE_INTERVAL_MS = 30_000;
/**
 * How often to ask what became of an import whose outcome is unknown.
 *
 * Longer than the download reconciler's interval on purpose. These rows are
 * created only by a process dying inside an activation, and nothing about them
 * changes on its own between one look and the next.
 */
const IMPORT_RECONCILE_INTERVAL_MS = 120_000;
/**
 * How often to look for imported files the library has registered and
 * processing has not been asked about. A listing of a handful of rows, so a
 * newly registered episode is queued within a minute.
 */
const IMPORT_PROCESSING_INTERVAL_MS = 30_000;
/** Leftovers accumulate over days; a pass every six hours keeps up with them. */
const GARBAGE_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Long enough after a start that the startup sweep and recovery are done. */
const GARBAGE_FIRST_PASS_DELAY_MS = 10 * 60 * 1000;
const PLAYBACK_SESSION_IDLE_MS = 5 * 60_000;

/**
 * Builds the complete native API: identity, catalogue, playback, and background
 * work, all backed by one PostgreSQL pool.
 *
 * There is no adapter to another server and no fallback path. If the database or the
 * migrations are not in the expected state the process refuses to start rather
 * than serving a partially-native surface.
 */
export async function createNativeRuntime({
  environment = process.env,
  publicOrigin,
  trustedOrigins,
  mediaRoot,
  sessionManager,
  ffmpegPath,
  ffprobePath,
  softwareTranscodeThreads,
  generatedStoragePath,
  runWorker = true,
  heartbeat = false,
  preindexBooks = false,
  servesPlayback = false,
  restartController,
  startup,
  subtitleProviders,
  subtitleSessions,
  playbackRefresh,
}: CreateNativeRuntimeOptions): Promise<NativeRuntime> {
  const databaseConfig = parseDatabaseConfig(environment);
  const authConfig = parseNativeAuthConfig(environment);
  // Parsed first for the same reason as the rest: half a configuration is a
  // mistake to report now, not an alert that silently never arrives.
  const alertConfig = parseAlertConfig(environment);
  const alerts = alertConfig ? createAlertClient(alertConfig) : null;
  // Parsed before the pool opens so an invalid export policy stops the process
  // at the point the mistake was made, not on the first title it writes.
  const nfoConfig = parseNfoConfig(environment);
  // Same reason: a scan that may move files is not something to discover from
  // a typo halfway through the first library it reads.
  const organizeMode = parseOrganizeMode(environment);
  // Same reason again: an indexer declared with no key would otherwise look
  // like an indexer that finds nothing.
  const indexerEntries = parseIndexerConfig(environment);
  // And once more for the downloader: a declared client whose key is missing
  // would present as downloads that are accepted and never start.
  const sabnzbdConfig = parseSabnzbdConfig(environment);
  const sabnzbdMachines = parseSabnzbdMachines(environment);
  // And for the importer: a download root that is not absolute would resolve
  // against whatever directory the service happened to start in.
  const importConfig = parseImportConfig(environment);
  const subtitleConfig = parseSubtitleConfig(environment);

  startup?.begin({
    id: "database",
    operation: "connect",
    resource: describeDatabaseTarget(databaseConfig.connectionString),
  });
  const pool: DatabasePool = createDatabasePool(databaseConfig);
  try {
    await validateDatabaseConnection(pool);
    startup?.update("database", { operation: "verify-schema" });
    await validateNativeIdentitySchema(pool);
    startup?.update("database", { operation: "verify-migrations" });
    await validateMigrationsApplied(pool);
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw new Error(
      error instanceof Error && error.message.includes("migrations")
        ? "The database schema is not current. Run `npm run db:migrate`."
        : "The database is unavailable.",
    );
  }
  startup?.complete("database");
  startup?.begin({ id: "processing", operation: "reconcile" });

  const users = createUserRepository(pool);
  const sessions = createSessionRepository(pool);
  const auth = await createNativeAuthService({
    users,
    sessions,
    passwords: createArgon2PasswordHasher(),
    sessionHashSecret: authConfig.sessionHashSecret,
  });

  const libraries = createLibraryRepository(pool);
  const originalLanguageFor = createOriginalLanguageLookup(pool);
  const definitions = parseLibraryDefinitions(environment.SEYIRLIK_LIBRARIES);

  /*
   * Which half of the queue this process's worker takes, and the two settings
   * that make a partial library on a cloud mount safe to scan. See
   * `workerRole.ts` and `ReconcileOptions.deleteMissing`.
   */
  const workerRole = parseWorkerRole(environment.SEYIRLIK_WORKER_ROLE);
  /*
   * What this machine can do (`workerRole.ts`), and its name in the pool.
   * Explicit capabilities mark a machine that shares the queue with others,
   * so nothing here may assume it is the only one that encodes.
   */
  const workerCapabilities = parseWorkerCapabilities(
    environment.SEYIRLIK_WORKER_CAPABILITIES,
    workerRole,
  );
  const inPool = Boolean(environment.SEYIRLIK_WORKER_CAPABILITIES?.trim());
  const workerName = environment.SEYIRLIK_WORKER_NAME?.trim() || hostname();
  /*
   * A pool worker older than the schema stays out of the queue: no recovery,
   * no claims, until the release hand-off brings it a release that knows the
   * newer migrations (`readNewerMigrations`). Its row says it is not
   * accepting, so no other machine waits for it.
   */
  const newerMigrations =
    runWorker && inPool ? await readNewerMigrations(pool) : [];
  const staleRelease = newerMigrations.length > 0;
  if (staleRelease) {
    console.warn(
      `[Seyirlik] This release is older than the database (${newerMigrations.join(", ")} unknown here). ` +
        "It will not take or recover work until a newer release is current.",
    );
  }
  /*
   * A bridge (`releaseBridge.ts`) runs beside a worker that still holds an
   * encode. That worker owns everything a role owns; the bridge only claims
   * short jobs, so it must not also recover "interrupted" encodes or run the
   * timers, or it would act on the encode still running next to it.
   */
  const bridgeWorker = environment.SEYIRLIK_WORKER_BRIDGE === "1";
  const processingWorker =
    !bridgeWorker && ownsProcessing(runWorker, workerCapabilities);
  const libraryWorker =
    !bridgeWorker && ownsLibrary(runWorker, workerCapabilities);
  const downloadsWorker =
    !bridgeWorker && ownsDownloads(runWorker, workerCapabilities);
  const deleteMissingTitles = parseDeleteMissing(
    environment.SEYIRLIK_CATALOGUE_DELETE_MISSING,
  );
  const libraryRescanMs = parseRescanMinutes(
    environment.SEYIRLIK_LIBRARY_RESCAN_MINUTES,
  );
  if (definitions.length > 0) {
    await libraries.provision(definitions);
  }

  const catalogue = createCatalogueRepository(pool);
  const curation = createCurationRepository(pool);
  const scanStore = createCatalogueScanStore(pool);
  const queuedWorkRetargeter = createQueuedWorkRetargeter(pool);
  const home = createHomeRepository(pool);
  const images = createImageRepository(pool);
  const userState = createUserStateRepository(pool);
  const bookPositions = createBookPositionRepository(pool);
  // Books read aloud by a narrator outside the server; their audio goes to
  // generated storage beside the book search indexes.
  const narrations = createNarrationRepository(pool);
  const narrationStore = createNarrationStore(
    path.join(generatedStoragePath, "narrations"),
  );
  const bookMarks = createBookMarkRepository(pool);
  // Nothing starts until a book is first searched: the model downloads into
  // generated storage then, and runs in its own low-priority process.
  const bookSearch = createBookSearch({
    storageDir: path.join(generatedStoragePath, "book-search"),
    engine: createBookSearchProcess({
      modelDir: path.join(generatedStoragePath, "models"),
    }),
  });
  const bookPreindexing = preindexBooks
    ? startBookPreindexing({ catalogue, mediaRoot, search: bookSearch })
    : null;
  const playbackSessions = createPlaybackSessionStore(pool);
  const queue = createJobQueue(pool);
  const libraryChanges = createLibraryChangeMonitor({
    mediaRoot,
    libraries,
    queue,
    fileSystem: createNodeScannerFileSystem(mediaRoot),
    onError: (message) => console.warn(`[Seyirlik Library] ${message}`),
  });

  const imageStorage = createImageStorage({
    imageRoot: path.join(generatedStoragePath, "images"),
    mediaRoot,
  });
  const artworkMigration = await migrateTitleArtwork(pool, imageStorage);
  if (artworkMigration.failed > 0) {
    console.warn(
      `Could not migrate ${artworkMigration.failed} title artwork file(s); legacy storage remains active for them.`,
    );
  }
  const shareCards = createShareCards({
    repository: createShareRepository(pool),
    imageStorage,
    catalogue,
    mediaRoot,
    logger: console,
  });
  const metadataRepository = createMetadataRepository(pool);

  // Metadata is optional: without a provider key the catalogue still scans,
  // probes and plays, it just shows the titles taken from disk.
  const tmdbApiKey = environment.SEYIRLIK_TMDB_API_KEY?.trim();
  const tmdb = tmdbApiKey
    ? createTmdbClient({ apiKey: tmdbApiKey })
    : undefined;
  const metadataService = tmdb
    ? createMetadataService({
        metadata: metadataRepository,
        images,
        imageStorage,
        tmdb,
        collections: createCollectionRepository(pool),
      })
    : undefined;

  const catalogueService = createCatalogueService({
    catalogue,
    home,
    images,
    userState,
    fileEpisodes: createFileEpisodeRepository(pool),
  });

  const syncplay = createSyncplayRuntime({
    repository: createSyncplayRepository(pool),
    logger: console,
  });

  /**
   * Pre-encoded renditions produced by the offline CLI.
   *
   * The media id is the media file's own id: the registry is keyed by path and
   * the serving route re-checks library visibility, so nothing here needs a
   * second opaque identifier to hand around.
   */
  const renditionRoot =
    environment.SEYIRLIK_RENDITION_ROOT?.trim() ||
    path.join(mediaRoot, ".seyirlik", "renditions");
  const renditionStateRoot =
    environment.SEYIRLIK_RENDITION_STATE_ROOT?.trim() ||
    path.join(mediaRoot, ".seyirlik", "state");
  /**
   * The rendition registry lives in the database both machines share, not in
   * `registry.json` on the Drive mount each of them writes through; see
   * migration 041. Import the file explicitly before activating this release.
   */
  const renditionRegistry = createDatabaseRenditionRegistryStore(pool, {
    writer: workerName,
    requireExisting: true,
  });
  const renditionWorkRoot =
    environment.SEYIRLIK_RENDITION_WORK_ROOT?.trim() ||
    path.join(mediaRoot, ".seyirlik", "work");
  const storageRoles = await prepareProcessingStorageRoles({
    mediaRoot,
    ...(environment.SEYIRLIK_PROCESSING_SCRATCH_ROOT?.trim()
      ? { scratchRoot: environment.SEYIRLIK_PROCESSING_SCRATCH_ROOT.trim() }
      : {}),
    legacyWorkRoot: renditionWorkRoot,
    legacyLogsRoot:
      environment.SEYIRLIK_RENDITION_LOGS_ROOT?.trim() ||
      path.join(mediaRoot, ".seyirlik", "logs"),
    allowUnavailable: !processingWorker,
  });
  const processingJobs = createProcessingJobStore(pool);

  /**
   * Where a package is built before it is published, and where its FFmpeg log
   * is kept. Separate from the published root on purpose: staging is disposable
   * and is never served, so a partial package cannot be reached by a player.
   */
  const renditionPaths: RenditionPaths = {
    mediaRoot,
    renditionRoot,
    stateRoot: renditionStateRoot,
    workRoot: storageRoles.jobsRoot,
    logsRoot: storageRoles.logsRoot,
  };

  // Repair the operator-facing record before routes or the worker become
  // visible. The generic queue may have exhausted an interrupted job's lease
  // retries while the previous server process was disappearing.
  await processingJobs.reconcileTerminalQueueJobs();

  /**
   * An unplugged drive must not be discovered one failed job at a time.
   *
   * Without this the queue marches through every remaining title against a
   * volume that is not there, failing each in turn, and what an operator finds
   * afterwards is an empty queue full of failures that had nothing wrong with
   * them. Pausing instead keeps every job alive and resumable.
   */
  /*
   * A worker records and reads its own machine's incidents; the API process,
   * which shows and resumes them for an operator, reads every machine's.
   */
  const storageIncidents = createStorageIncidentStore(
    pool,
    runWorker ? { machine: workerName } : {},
  );

  /*
   * Availability and health are different questions and used to be the same
   * one. The watchdog answers the first — is the root there, listable, still
   * the same device — which is everything a clean unplug needs and nothing a
   * failing drive shows. A USB bridge returning `EIO` from the block layer
   * leaves directory metadata answering instantly, so the watchdog said
   * "available" throughout the incident that took the machine down twice.
   *
   * The guard answers the second, from a row that a reboot cannot clear.
   */
  /**
   * How this deployment asks what a volume actually is.
   *
   * One probe, shared by the storage guard — which decides whether a
   * quarantined drive has really come back — and by the job runner, which
   * decides whether the disk at the configured scratch path is the one a
   * resuming job claimed. Both questions are "which volume is this", and
   * answering them two different ways is how a path comes to be mistaken for
   * an identity.
   *
   * Darwin asks `diskutil`; Windows asks the storage stack through PowerShell.
   * Both implement the same injected probe, so nothing downstream knows which
   * platform answered. Elsewhere there is still no identity, which is handled
   * explicitly everywhere it matters: identity-dependent decisions fail closed
   * and an operator clears them with the recorded override.
   */
  const probeProcess = async (
    command: string,
    args: readonly string[],
    timeoutMs: number,
  ) =>
    (
      await runBoundedProcess({
        command,
        args,
        timeoutMs,
        /*
         * A volume record is a few hundred bytes. The 16 MB default belongs to
         * an encoder reading a source, not to a metadata question asked at the
         * moment a disk is least worth exercising.
         */
        maxOutputBytes: 256 * 1024,
        describe: "the volume identity probe",
      })
    ).stdout;

  const volumeIdentityProbe = createVolumeIdentityProbe({
    platform: process.platform,
    run: probeProcess,
    /*
     * The reason is worth a line in the log; the command's own output is not,
     * because it can carry the path it was asked about.
     */
    onWindowsFailure: (failure) =>
      console.warn(`[Seyirlik] volume identity unavailable: ${failure}`),
  });

  const storageGuard = createStorageGuard({
    root: mediaRoot,
    // Assigned below: the watchdog needs the guard's callbacks and the guard
    // needs the watchdog's poll, and neither is worth a class to break.
    watchdog: {
      poll: () => storageWatchdog.poll(),
      get missingRoots() {
        return storageWatchdog.missingRoots;
      },
    },
    incidents: storageIncidents,
    /*
     * Only on Darwin. Elsewhere the guard has no identity, which is handled
     * explicitly everywhere it matters: identity-dependent decisions fail
     * closed and an operator clears them with the recorded override.
     */
    ...(volumeIdentityProbe ? { identityProbe: volumeIdentityProbe } : {}),
    logger: {
      transition: (event, detail) => {
        console.warn(`[Seyirlik] ${event}: ${detail}`);
        const alert = storageTransitionEvent(event, detail);
        if (alert) alerts?.emit(alert);
      },
    },
  });

  /**
   * Puts jobs back to work after their storage returns.
   *
   * Lifting the pause flag used to be the whole of this, which worked while a
   * suspended encoder was still sitting there waiting for SIGCONT. It is not
   * enough now that losing the volume ends the encoder outright: there is no
   * process left to resume, so the job has to be queued again. It comes back
   * as a fresh attempt, which is also what makes recovery rendition-level —
   * the planner looks at what is actually published, finds the interrupted
   * rendition missing, and rebuilds only that one.
   *
   * The guard is consulted first, and refusing here is the single most
   * important line in this file. This function is reachable from a watchdog
   * poll, from a server restart and from a host reboot, and on the day of the
   * incident all three would have called it against a quarantined drive.
   */
  const requeueStorageInterruptedJobs = async (): Promise<number> => {
    if (!storageGuard.mayStartWork()) return 0;
    let recovered = 0;
    /*
     * The automatic path reads exactly one reason, and that is the whole of its
     * safety.
     *
     * `storage-unavailable` means a volume went away cleanly and is expected to
     * come back; it is the only pause a poll may undo. `recovery-pending` and
     * `storage-quarantined` are held for a person and are deliberately *not*
     * visible here, so that no watchdog tick, no restart and no remount can
     * sweep them up — even if the guard's gate above were ever weakened or
     * bypassed. Releasing those is `releaseOperatorHeldJobs`, below, which only
     * runs after an operator has verified and resumed.
     *
     * An earlier version of this function read all three and leaned entirely on
     * the `mayStartWork` gate. That was safe but it was one mistake deep: a
     * single wrong edit to the gate would have made a quarantine automatically
     * resumable. Two independent mechanisms now have to fail, not one.
     */
    const held = await processingJobs.listPaused(
      AUTOMATIC_REQUEUE_PAUSE_REASON,
      workerName,
    );
    for (const job of held) {
      /*
       * Re-checked inside the loop. Requeueing is not instantaneous — it
       * probes the source and writes several rows per job — and a volume that
       * fails on the first title must not have the rest of the queue thrown at
       * it while the failure is still being recorded.
       */
      if (!storageGuard.mayStartWork()) break;
      /*
       * A job whose own last attempt met an I/O error is not restarted by the
       * volume coming back. It is the one job in the queue guaranteed to read
       * the bytes that failed.
       */
      /*
       * A job whose own attempt met an I/O error is held even here. The
       * operator resumed the *storage*; they have not said that this
       * particular source, which is the one that actually failed to read, is
       * repaired. Retrying it is a deliberate, separate press on the job.
       */
      if (jobRecordsStorageFault(job)) {
        await processingJobs.requestPause(job.id, "storage-quarantined");
        continue;
      }
      try {
        const file = await catalogue.getFileById(job.mediaFileId);
        if (!file) continue;
        const sourcePath = path.resolve(
          mediaRoot,
          ...file.relativePath.split("/"),
        );
        /*
         * The real modification time, not a placeholder.
         *
         * This value is written straight into the rendition registry, and the
         * quality manifest refuses to describe a title whose registered mtime
         * disagrees with the file. A zero here therefore does not merely look
         * untidy: it silently withdraws every rendition from the player, which
         * falls back to direct play and offers the source as the only quality.
         */
        const sourceStats = await stat(sourcePath);
        /*
         * What actually survived, read from the checkpoint store before
         * anything claims anything. The message this replaces asserted
         * "continues from the last durable checkpoint" unconditionally, one
         * statement after `beginAttempt` had reset the epoch counters to zero —
         * so the history said two hours were protected while the row it sat
         * beside said none, and nothing had opened a manifest to decide.
         */
        const recovery = await readCheckpointRecovery({
          paths: renditionPaths,
          registry: renditionRegistry,
          workspaceId: job.id,
          relativePath: file.relativePath,
          sourceFingerprint: job.sourceFingerprint,
          sizeBytes: Number(file.sizeBytes),
          mtimeMs: sourceStats.mtimeMs,
        });

        /*
         * Cleared under the reason the job actually carries. Passing a fixed
         * `storage-unavailable` here silently did nothing for a job parked as
         * `recovery-pending`, which then went round the loop being requeued
         * while still flagged paused.
         */
        await processingJobs.resume(job.id, job.pausedReason ?? undefined);
        const record = await processingJobs.beginAttempt(job.id, {});
        if (!record) continue;
        /*
         * Written back after the reset, and only from manifests that were
         * actually read. `beginAttempt` is right to zero the epoch position —
         * those figures belonged to an attempt that ended — but the next
         * attempt does inherit whatever is genuinely on disk, and the page
         * should say so rather than showing zero until the encoder reports.
         */
        if (recovery.completedEpochs.length > 0) {
          await processingJobs.update(job.id, checkpointCountersFor(recovery));
        }
        /*
         * Where this title publishes, decided by the catalogue exactly as it
         * is when a job is first queued. Leaving it off made the destination
         * of a job depend on how it happened to be started: the first attempt
         * published into the episode's own folder and an automatic requeue
         * published into the season's, over its neighbours.
         */
        const kind = (await catalogue.getItemKind(job.itemId)) ?? "movie";
        const titleRoot = await resolveTitleRoot(
          sourcePath,
          titleRootLayoutForKind(kind),
        );
        const queueJobId = await queue.enqueue({
          jobType: "media.process",
          payload: {
            processingJobId: job.id,
            sourcePath,
            relativePath: file.relativePath,
            sizeBytes: Number(file.sizeBytes),
            mtimeMs: sourceStats.mtimeMs,
            titleRoot,
          },
          /*
           * The back of the line, exactly where a fresh queue row's timestamp
           * used to put it. A recovered job re-enters the queue; it does not
           * take the head of one an operator has arranged.
           */
          priority: await processingJobs.nextQueuePriority(),
          dedupeKey: `processing:${job.mediaFileId}:storage-recovery:${Date.now()}`,
        });
        await processingJobs.attachQueueJob(job.id, queueJobId);
        await processingJobs.appendEvent({
          processingJobId: job.id,
          stage: "waiting",
          level: "info",
          message: `Storage is available again. ${describeCheckpointRecovery(recovery)}`,
          detail: {
            completedEpochs: recovery.completedEpochs.length,
            protectedSeconds: recovery.protectedSeconds,
          },
        });
        recovered += 1;
      } catch (error) {
        console.warn(
          `[seyirlik] could not requeue ${job.id} after storage returned:`,
          error,
        );
      }
    }
    return recovered;
  };

  /*
   * Recovering interrupted work belongs to whoever runs the encoders.
   *
   * The watchdog itself runs everywhere, because the processing pages ask this
   * runtime whether the storage is there and a server that serves playback
   * still has to answer. What is gated is the acting on it: with the worker
   * split into its own process, two runtimes see the volume return, and two
   * runtimes requeueing the same job would build the same rendition twice.
   */
  /**
   * The storage answered: tell the guard, and release what the watchdog held.
   */
  const storageReturned = async (): Promise<void> => {
    await storageGuard.observeAvailability(true);
    if (!processingWorker) return;
    /*
     * Only the jobs the watchdog itself paused: a job an operator paused by
     * hand stays paused, because the drive returning does not answer why a
     * person stopped it. And only when the guard agrees — a quarantined
     * volume coming back is a quarantined volume, and the poll that noticed
     * it is exactly the poll a failing drive passes between retry storms.
     */
    if (storageGuard.resumesAutomatically() || storageGuard.mayStartWork()) {
      await requeueStorageInterruptedJobs();
    }
  };
  const storageWatchdog = createStorageWatchdog({
    mediaRoot,
    /*
     * A job reads its source from one root and writes staging and published
     * output to others, which may be different volumes. Losing any of them
     * stops the work just as completely, so all are watched.
     */
    additionalRoots: [
      renditionRoot,
      storageRoles.scratchRoot,
      storageRoles.jobsRoot,
      renditionStateRoot,
    ],
    onLost: async () => {
      /*
       * The guard is told everywhere, worker or not, because the processing
       * page is served by the API process and has to be able to say why
       * nothing is running. Only the acting on it is gated below.
       */
      const active = await processingJobs.listActive().catch(() => []);
      const evidence = deviceLossEvidence(processingWorker, active);
      if (evidence) {
        /*
         * Missing at idle is a clean unmount. Missing while an encoder or
         * probe has the source open is device loss during a read, which is
         * hard evidence and must survive the first occurrence and every
         * restart. The watchdog transition is the only place that knows both
         * facts at once.
         */
        await storageGuard.reportFailure({
          kind: "storage-device-lost",
          detail: `${storageWatchdog.missingRoots.join(", ") || "The storage"} disappeared while processing was active.`,
          processingJobId: evidence.id,
        });
      } else {
        await storageGuard.observeAvailability(false);
      }
      if (!processingWorker) return;
      for (const job of jobsToPauseOnLoss(active)) {
        await processingJobs.requestPause(
          job.id,
          storageGuard.health.state === "quarantined"
            ? "storage-quarantined"
            : "storage-unavailable",
        );
      }
    },
    onRestored: () => storageReturned(),
    onSteady: async (available) => {
      /*
       * A hold restored from the incident record at startup, or one this
       * process raised but never saw lifted, is still `unavailable` while the
       * storage answers every poll. Nothing transitions, so nothing would ever
       * tell the guard. On 2026-11-09 a reboot left both processes holding a
       * 17:39 outage for good while the Drive mount had been back since 18:03.
       *
       * Only `unavailable` is re-told: it is the one state a present volume
       * may lift on its own, after the guard's own settling period. Suspect,
       * quarantined and recovery-pending keep waiting for what they wait for.
       */
      if (available && storageGuard.health.state === "unavailable") {
        await storageReturned();
      }
    },
  });
  /*
   * The persisted incident is read before the first poll, so a process that
   * starts against a quarantined volume knows it before anything can ask
   * whether work may begin. Failing to read it must not stop the server: the
   * guard then reports healthy, which is the pre-existing behaviour, and the
   * runner's own failure classification still catches the first I/O error.
   */
  await storageGuard.reload().catch((error) => {
    console.warn(
      "[Seyirlik] Could not read the storage incident record:",
      error instanceof Error ? error.message : String(error),
    );
  });
  storageWatchdog.start();

  /*
   * Nothing can still be encoding at the moment this process starts, so a job
   * the database calls `running` is the residue of a server that died or a
   * volume that vanished. The record was never reconciled — `findInterrupted`
   * existed but nothing called it — so such a job stayed `running` for ever
   * and its rendition lock was never released.
   *
   * What used to happen next was the defect. `storageWatchdog.poll()` was
   * asked whether the storage was ready, and a `true` requeued the job on the
   * spot. On the day of the incident that poll returned `true` — the mount was
   * still there and its metadata still cached — for a drive whose block layer
   * was returning `EIO`, and the encode that followed took the machine down a
   * second time.
   *
   * So the decision is made from three separate facts now: what the guard
   * remembers about the volume, what the job's own record says about how its
   * last attempt ended, and whether anybody observed the interruption at all.
   * "The path is listable" is not among them.
   */
  /**
   * Releases the jobs a person was holding, after that person let go.
   *
   * Separate from the automatic requeue on purpose, and reachable only from the
   * transition to healthy that an operator's `resume` produces. Keeping the two
   * apart is what lets the automatic query stay narrow: nothing that polls can
   * reach these rows at all, so a quarantine cannot be lifted by a remount even
   * if every other guard in the process were wrong.
   */
  const releaseOperatorHeldJobs = async (): Promise<number> => {
    if (!storageGuard.mayStartWork()) return 0;
    let released = 0;
    for (const reason of OPERATOR_HELD_PAUSE_REASONS) {
      for (const job of await processingJobs.listPaused(reason, workerName)) {
        /*
         * The operator resumed the *storage*. They have not said that this
         * particular source — the one that actually failed to read — is
         * repaired, so a job carrying its own I/O fault stays put and needs a
         * deliberate retry on the job itself.
         */
        if (jobRecordsStorageFault(job)) continue;
        /*
         * Moved onto the automatic reason rather than requeued here, so that
         * exactly one piece of code knows how to put a job back on the queue.
         * The requeue call below then picks it up with the truthful checkpoint
         * reading and the queue row it needs.
         */
        await processingJobs.requestPause(
          job.id,
          AUTOMATIC_REQUEUE_PAUSE_REASON,
        );
        released += 1;
      }
    }
    if (released > 0) await requeueStorageInterruptedJobs();
    return released;
  };

  /**
   * Noticing, from the other process, that the hold changed.
   *
   * The incident row is the truth and each process serves decisions from a
   * cached copy of it, so each one has to re-read the row in the state where
   * its copy can be wrong in the direction that does harm. The two are mirror
   * images, because raising a hold and lifting one happen in different
   * processes: only the worker raises (the `!processingWorker` returns in the
   * watchdog above), and only the API server lifts, on the two recovery
   * presses.
   *
   * So the worker polls *while it is held*, to notice a lift; and the server
   * polls *while it believes work may start*, to notice a hold. Neither polls
   * in both states, and a single-process deployment covers both by being both.
   *
   * Without the worker's half the recovery button appeared to work — the
   * storage went healthy, the panel cleared — while every held job stayed
   * dormant until the worker happened to be restarted.
   *
   * Without the server's half the failure is quieter and worse. The server
   * came up healthy, the worker raised a hold afterwards, and nothing ever
   * told the server: it went on believing the volume was fine for as long as
   * it stayed up. Resuming a job was then accepted by the API and refused by
   * the worker a second later, so the job flicked to running and fell back to
   * paused with no error to show for it; and `/processing/storage/resume`,
   * which lifts the hold, refused with "verify the storage first" because the
   * guard it asked had never heard of the incident. The operator could see the
   * incident in the panel — that list is read from the database — and had no
   * press that could clear it.
   */
  const releaseTimer = setInterval(() => {
    if (
      !shouldRereadIncident({
        runWorker: processingWorker,
        mayStartWork: storageGuard.mayStartWork(),
      })
    ) {
      return;
    }
    void (async () => {
      const before = storageGuard.health.state;
      await storageGuard.reload();
      if (
        processingWorker &&
        before !== storageGuard.health.state &&
        storageGuard.mayStartWork()
      ) {
        /*
         * The operator's resume landed in the other process. Held jobs are
         * released here, which is the only path that touches them, and only
         * the worker owns the encoders it would be starting.
         */
        await releaseOperatorHeldJobs();
      }
    })().catch((error) => {
      console.warn(
        "[Seyirlik] Could not re-read the storage incident:",
        error instanceof Error ? error.message : String(error),
      );
    });
  }, 5_000);
  releaseTimer?.unref?.();

  /**
   * Whether a job can still resume from the workspace named after it.
   *
   * One rule for the startup sweep and the periodic collector, asked of the
   * database afresh for each workspace immediately before it could go, so a
   * job retried a moment ago keeps what it needs. A paused job owns its
   * workspace however long it waits; a failed or cancelled one only until a
   * later attempt has published the title or its retry window has passed.
   * See `processing/workspaceRetention.ts`.
   */
  const workspaceRetention = workspaceRetentionFromEnvironment();
  const isWorkspaceStillClaimed = async (
    workspaceId: string,
  ): Promise<boolean> => {
    const claim = await workspaceClaim({
      job: await processingJobs.get(workspaceId),
      laterAttemptSucceeded: (jobId) =>
        processingJobs.laterAttemptSucceeded(jobId),
      policy: workspaceRetention,
    });
    if (!claim.claimed) {
      console.info(
        `[Seyirlik] Scratch workspace ${workspaceId} is released: ${claim.reason}.`,
      );
    }
    return claim.claimed;
  };

  /**
   * Releases scratch that no job can still be waiting on.
   *
   * Only the worker sweeps, because the process that will run the work owns
   * its scratch. At startup nothing is running yet, so nothing can be claiming
   * a workspace this pass has not been told about.
   */
  const sweepAbandonedScratch = async (): Promise<void> => {
    const sweep = await sweepAbandonedWorkspaces({
      jobsRoot: storageRoles.jobsRoot,
      stillClaimed: isWorkspaceStillClaimed,
    });
    if (sweep.removed.length > 0) {
      console.info(
        `[Seyirlik] Released ${sweep.removed.length} abandoned scratch workspace(s).`,
      );
    }
  };

  // Same ownership rule: the process that will run the work is the one that
  // decides what to do with work the last run left behind.
  if (processingWorker && !staleRelease) {
    await sweepAbandonedScratch().catch((error) => {
      // Never fatal: scratch that is not released is wasted space, while a
      // worker that will not start is a library that does not process at all.
      console.warn(
        "[Seyirlik] Could not sweep abandoned scratch workspaces:",
        error instanceof Error ? error.message : String(error),
      );
    });
    await reconcileInterruptedJobs({
      store: processingJobs,
      guard: storageGuard,
      machine: workerName,
      mediaRoot,
      storageAvailable: () => storageWatchdog.poll(),
      requeue: requeueStorageInterruptedJobs,
    });
  }

  /*
   * A worker killed mid-encode leaves its last live sample behind. A page that
   * found it would animate a bar from a frozen speed as though the encode were
   * still going, so anything belonging to a job that is not active goes.
   */
  // The encoder may be another machine (the helper laptop), so live samples
  // also travel through the database for the API to read.
  shareLiveProgress(createDatabaseLiveProgressStore(pool));

  /*
   * Where publication lands in a Drive mount's write-back cache, the upload
   * that follows is tracked from here. Only on the machine that encodes, and
   * only where the mount's remote control is configured.
   */
  const driveRc = processingWorker
    ? driveRcConfigFromEnvironment(environment)
    : null;
  const driveRcClient = driveRc ? createDriveRcClient(driveRc) : null;
  /*
   * Publication into that mount lands in its cache on a local disk first, and
   * leaves at the network's pace. Writing a package in at disk speed filled
   * the laptop's C: and failed two finished encodes, so each file now waits
   * for room on the cache's own volume; see `PublicationCache`.
   */
  const publicationCache: PublicationCache | undefined = driveRcClient
    ? {
        reserveBytes: publicationCacheReserveBytes(environment),
        async freeBytes() {
          const { path: cachePath } = await driveRcClient.cacheStats();
          // `\\?\C:\...` names the same folder; statfs wants the plain form.
          const plain = cachePath.replace(/^\\\\\?\\/, "");
          const space = await statfs(plain);
          return space.bavail * space.bsize;
        },
        async pendingUploads() {
          const stats = await driveRcClient.cacheStats();
          return stats.uploadsInProgress + stats.uploadsQueued;
        },
      }
    : undefined;

  /*
   * The enqueuer as the machine that encodes sees it: its own mount, scratch
   * and encoder. The import sweep queues work through it, and a source is
   * removed through it once its package is on Drive.
   */
  const workerEnqueuer = processingWorker
    ? createProcessingEnqueuer({
        catalogue,
        store: processingJobs,
        queue,
        mediaRoot: path.resolve(mediaRoot),
        workRoot: storageRoles.jobsRoot,
        ffprobePath:
          ffprobePath ?? environment.SEYIRLIK_FFPROBE_PATH ?? "ffprobe",
        hardware: createHardwareDetector(
          ffmpegPath ?? environment.SEYIRLIK_FFMPEG_PATH ?? "ffmpeg",
        ),
        storageGuard,
        /*
         * In a pool the machine that queues a title is often not the one that
         * encodes it, so its own disk says nothing about whether the encode
         * fits. The runner checks the space of the machine that claims it.
         */
        processingElsewhere: inPool,
        registry: renditionRegistry,
        originalLanguageFor,
      })
    : null;

  /*
   * Where uploads are followed and the helper deletes sources, a source goes
   * once Drive is checked to hold its whole package. See `sourceCleanup.ts`.
   */
  const sourceCleanup =
    driveRc?.deleteSource && driveRcClient && workerEnqueuer
      ? createSourceCleanup({
          jobs: processingJobs,
          enqueuer: workerEnqueuer,
          store: createDatabaseSourceCleanupStore(pool),
          registry: renditionRegistry,
          verifyOnDrive: (titleRoot, manifest) =>
            packageGapsOnDrive({
              client: driveRcClient,
              mountRoot: driveRc.mountRoot,
              titleRoot,
              manifest,
            }),
          mayDelete: async () =>
            storageGuard.mayStartWork() && (await storageWatchdog.poll()),
        })
      : undefined;

  const driveUploads =
    driveRc && driveRcClient
      ? createDriveUploadTracker({
          config: {
            ...driveRc,
            // Only mark uploads for deletion where something will act on it.
            deleteSource: sourceCleanup !== undefined,
          },
          client: driveRcClient,
          store: createDatabaseDriveUploadStore(pool),
          onFinished: (processingJobId, upload) => {
            const minutes = Math.max(
              1,
              Math.round(
                ((upload.finishedAtMs ?? upload.updatedAtMs) -
                  upload.startedAtMs) /
                  60_000,
              ),
            );
            void processingJobs
              .appendEvent({
                processingJobId,
                stage: "complete",
                message: `Uploaded to Google Drive in about ${minutes} min.`,
              })
              .catch(() => undefined)
              .then(() => sourceCleanup?.afterUpload(processingJobId, upload));
          },
        })
      : undefined;
  if (driveUploads) void driveUploads.resume().catch(() => undefined);
  /*
   * Imported files, followed the same way onto their own rows. Never marked
   * for deletion: an imported file is the source, not something made from it.
   */
  const importUploads =
    driveRc && driveRcClient
      ? createDriveUploadTracker({
          config: { ...driveRc, deleteSource: false },
          client: driveRcClient,
          store: createDatabaseImportUploadStore(pool),
        })
      : undefined;
  if (importUploads) void importUploads.resume().catch(() => undefined);
  // Uploads that finished while no worker was left to decide their source.
  if (sourceCleanup) void sourceCleanup.resume().catch(() => undefined);

  void pruneLiveProgress(
    (await processingJobs.listActive()).map((job) => job.id),
  ).catch(() => undefined);

  const renditions = createRenditionService({
    mediaRoot,
    renditionRoot,
    stateRoot: renditionStateRoot,
    registry: renditionRegistry,
    mediaResolver: {
      resolveMedia: () => {
        throw new Error("The native playback routes resolve media themselves.");
      },
      encodeMediaToken: (mediaId) => mediaId,
      decodeMediaToken: (token) => token,
    },
    basePath: PLAYBACK_RENDITION_ROUTE_BASE,
  });

  /*
   * Clips: scenes of up to two minutes cut from a title and shared by link.
   * Encoded only by the process that serves playback, one at a time, below
   * normal priority, into generated storage on the site's own disk — so they
   * respect the same reserve live conversions do.
   */
  const clipRepository = createClipRepository(pool);
  const clipStorageGb = Number(environment.SEYIRLIK_CLIP_STORAGE_GB);
  const clips = createClipService({
    repository: clipRepository,
    catalogue,
    sessions: playbackSessions,
    mediaInputs: createPlaybackMediaInputs({
      catalogue,
      mediaRoot,
      renditions,
      ...(ffmpegPath ? { ffmpegPath } : {}),
    }),
    storageDir: path.join(generatedStoragePath, "clips"),
    ...(ffmpegPath ? { ffmpegPath } : {}),
    ...(ffprobePath ? { ffprobePath } : {}),
    ...(Number.isFinite(clipStorageGb) && clipStorageGb > 0
      ? { storageCapBytes: clipStorageGb * 1_000_000_000 }
      : {}),
  });

  const trickplay = createTrickplayService({
    pool,
    catalogue,
    mediaRoot,
    generatedStoragePath,
    findPackagedVideo: renditions.findPackagedVideo,
    ...(ffmpegPath ? { ffmpegPath } : {}),
  });

  const segments = createSegmentService({
    pool,
    catalogue,
    mediaRoot,
    findPackagedAudio: renditions.findPackagedAudio,
    ...(ffmpegPath ? { ffmpegPath } : {}),
  });

  const probeService = createProbeService({
    pool,
    mediaRoot,
    ...(ffprobePath ? { ffprobePath } : {}),
  });

  /**
   * Kodi/Jellyfin sidecar export.
   *
   * Always constructed so preview and manual repair endpoints remain available.
   * The scan handler receives it only for modes that actually write files.
   */
  const indexerRegistry = createIndexerRegistry({
    entries: indexerEntries,
    environment,
  });
  const indexerSearch = createIndexerSearchService(indexerRegistry);
  const releasePolicies = createPolicyRepository(pool);
  const releaseBlocklist = createBlocklistRepository(pool);
  const seasonEpisodes = createCatalogueEpisodeLookup(pool);
  // Automatic searches ask for a title by its original name, never its Turkish one.
  const titleIdentity = tmdb && createCatalogueTitleIdentifier(pool, tmdb);
  const monitoringRepository = createMonitoringRepository(pool);
  const libraryAdminRepository = createLibraryAdminRepository(pool, {
    artworkExists: (image) => imageStorage.hasSource(image),
  });
  // The missing-episode search reads the same detail the season strip does.
  const missingCatalogue = tmdb && cacheSeriesCatalogue(tmdb);
  const missingPlanOf = async (itemId: string, season?: number) => {
    const detail = await loadTitleDetail(
      libraryAdminRepository,
      missingCatalogue,
      itemId,
    );
    return detail?.kind === "series"
      ? missingEpisodePlan(detail, season)
      : null;
  };

  /*
   * The download client, when one is configured.
   *
   * Absent throughout when it is not: no routes, no handlers, no timer. A
   * media server with no downloader serves everything it already has, and
   * making playback depend on SABnzbd would be a worse outage than the one it
   * would be reporting.
   */
  const acquisition = sabnzbdConfig
    ? (() => {
        const repository = createAcquisitionRepository(pool);
        const sab = createSabnzbdClient({
          baseUrl: sabnzbdConfig.baseUrl,
          // Read here and held nowhere else. Startup already proved it is set.
          apiKey: environment[sabnzbdConfig.apiKeyEnv] as string,
          ...(sabnzbdConfig.timeoutMs === undefined
            ? {}
            : { timeoutMs: sabnzbdConfig.timeoutMs }),
        });
        // Other machines' clients, made once each and only when asked for.
        const machineClients = new Map<string, SabnzbdClient>();
        const sabFor = (machine: string): SabnzbdClient | undefined => {
          const known = machineClients.get(machine);
          if (known) return known;
          const config = sabnzbdMachines.get(machine);
          if (!config) return undefined;
          const client = createSabnzbdClient({
            baseUrl: config.baseUrl,
            apiKey: environment[config.apiKeyEnv] as string,
            ...(sabnzbdConfig.timeoutMs === undefined
              ? {}
              : { timeoutMs: sabnzbdConfig.timeoutMs }),
          });
          machineClients.set(machine, client);
          return client;
        };
        return {
          repository,
          sab,
          service: createAcquisitionService({
            store: repository,
            indexers: indexerRegistry,
            sab,
            category: sabnzbdConfig.category,
            // This machine's client is the one configured above.
            machine: workerName,
            sabFor,
          }),
          fallback: createAcquisitionFallback({
            repository,
            search: indexerSearch,
            policies: releasePolicies,
            blocklist: releaseBlocklist,
            queue,
            episodesOf: seasonEpisodes,
            submitJobType: ACQUISITION_JOB_TYPES.submit,
            // A pack with no replacement is searched smaller, from what
            // the series' season strip shows missing.
            missingPlanOf,
            ...(titleIdentity ? { identify: titleIdentity } : {}),
          }),
        };
      })()
    : undefined;

  const nfoService = createNfoService({
    repository: createNfoRepository(pool),
    writer: createNfoWriter({
      mode: nfoConfig.mode,
      overwritePolicy: nfoConfig.overwritePolicy,
      mediaRoot,
      generatedStoragePath,
    }),
    config: nfoConfig,
  });

  /*
   * The importer, when a download root is configured.
   *
   * Absent throughout when it is not. Every path it touches is proven against
   * the two roots frozen onto the import row at plan time, so this factory
   * hands out operations bound to those roots and to nothing else.
   */
  const importing = importConfig
    ? (() => {
        const repository = createImportRepository(pool);
        return {
          repository,
          service: createImportService({
            repository,
            operationsFor: (source, library) =>
              createImportOperations(source, library),
            sourceFileSystemFor: (root) => createNodeReadFileSystem(root),
            targetFor: async (importId) => {
              const record = await repository.get(importId);
              if (!record) return null;
              const folder = record.targetItemId
                ? await ownedFolderForItem(
                    pool,
                    record.targetItemId,
                    record.libraryRoot,
                  )
                : undefined;
              return {
                kind: record.targetKind as
                  | "movie"
                  | "series"
                  | "season"
                  | "episode",
                title: record.targetTitle,
                // The destination is `Title (Year)`, and a season or episode
                // needs its numbers; dropping them here put an import in a
                // folder shaped unlike every other one in the library.
                ...(record.targetYear === undefined
                  ? {}
                  : { year: record.targetYear }),
                ...(record.targetSeason === undefined
                  ? {}
                  : { season: record.targetSeason }),
                ...(record.targetEpisode === undefined
                  ? {}
                  : { episode: record.targetEpisode }),
                // The folder the item is already keyed to, so the scan finds
                // the same title rather than making a second one.
                ...(folder ? { folder } : {}),
              };
            },
            policy: {
              retainSource: importConfig.retainSource,
              ...(importConfig.forceCopy ? { forceCopy: true } : {}),
            },
          }),
        };
      })()
    : undefined;

  /*
   * The providers this build can talk to, and the vault their browser
   * sessions are sealed in. Constructed only when subtitles are configured, so
   * a server that never enabled them never reads or writes a session row.
   */
  const openSubtitlesAccounts = subtitleConfig
    ? createOpenSubtitlesAccounts({
        db: pool,
        secret: authConfig.sessionHashSecret,
      })
    : undefined;
  const availableSubtitleProviders = subtitleProviders ?? [
    createTurkceAltyaziProvider(),
    // Ranked below TürkçeAltyazı: asked only when it had nothing.
    ...(openSubtitlesAccounts
      ? [
          createOpenSubtitlesProvider({
            credentials: openSubtitlesAccounts.credentials,
          }),
        ]
      : []),
  ];
  const subtitleVault = subtitleConfig
    ? createProviderSessionVault({
        db: pool,
        secret: authConfig.sessionHashSecret,
        // Answered anonymously until Cloudflare says otherwise.
        anonymous: { [TURKCE_ALTYAZI_ID]: { userAgent: SEYIRLIK_USER_AGENT } },
      })
    : undefined;
  /*
   * What a subtitle is timed against, from the package first: its audio
   * rendition (the same print as the source, read through its playlist in
   * about twenty seconds over the Drive mount, where a DTS source can take
   * minutes) and its copies of the video's own text subtitles. The source
   * only for a title not packaged yet: processing removes it.
   */
  const titleReferences: TitleReferences = (() => {
    const located = async (mediaFileId: string, relativePath: string) => {
      const file = await catalogue.getFileById(mediaFileId);
      if (!file || file.relativePath !== relativePath) return null;
      const root = path.resolve(mediaRoot);
      const sourcePath = path.resolve(root, ...relativePath.split("/"));
      if (!sourcePath.startsWith(root + path.sep)) return null;
      return {
        file,
        sourcePath,
        media: {
          mediaId: file.id,
          filePath: sourcePath,
          size: Number(file.sizeBytes),
          mtimeMs: Number(file.mtimeMs),
        },
      };
    };
    return {
      audio: async ({ mediaFileId, relativePath, sourceStreamIndex }) => {
        const found = await located(mediaFileId, relativePath);
        if (!found) return null;
        const packaged = await renditions
          .findPackagedAudio(found.media, sourceStreamIndex)
          .catch(() => null);
        if (packaged)
          return {
            path: packaged.playlistPath,
            streamIndex: 0,
            isPackagePlaylist: true,
          };
        const present = await stat(found.sourcePath).then(
          (stats) => stats.isFile(),
          () => false,
        );
        if (!present) return null;
        const audio = (await catalogue.listStreams(found.file.id)).filter(
          (stream) => stream.kind === "audio" && !stream.isExternal,
        );
        const chosen =
          audio.find((stream) => stream.streamIndex === sourceStreamIndex) ??
          audio.find((stream) => stream.isDefault) ??
          audio[0];
        return chosen
          ? { path: found.sourcePath, streamIndex: chosen.streamIndex }
          : null;
      },
      embeddedSubtitles: async ({ mediaFileId, relativePath }) => {
        const found = await located(mediaFileId, relativePath);
        if (!found || !renditions.findPackagedSubtitles) return [];
        return (await renditions.findPackagedSubtitles(found.media))
          .filter((subtitle) => !subtitle.fromSidecar)
          .map((subtitle) => ({
            streamIndex: subtitle.streamIndex,
            language: subtitle.language ?? null,
            path: subtitle.path,
          }));
      },
    } satisfies TitleReferences;
  })();

  /*
   * Speech recognition and meaning, both optional (see subtitleAnalysis.ts).
   * The recogniser runs where SEYIRLIK_SUBTITLE_ASR names one — the encoding
   * laptop — and only there claims transcription jobs. The embedding model
   * runs where SEYIRLIK_SUBTITLE_EMBEDDINGS names a directory for it, which is
   * where subtitles are synced; it is loaded on first use and let go after
   * ten idle minutes, like the reader's search model.
   */
  const subtitleAsr = parseAsrConfig(environment);
  const subtitleEmbeddings = parseEmbeddingConfig(environment);
  const subtitleAnalyses = createSubtitleAnalysisStore(pool);
  const subtitleMeaning: MeaningEvidence | undefined = subtitleEmbeddings
    ? (() => {
        const embedder = createTransformersEmbedder({
          model: SUBTITLE_EMBEDDING_MODELS[DEFAULT_SUBTITLE_EMBEDDING_MODEL],
          cacheDir: subtitleEmbeddings.modelDir,
          threads: subtitleEmbeddings.threads,
        });
        let idle: NodeJS.Timeout | null = null;
        const touch = () => {
          if (idle) clearTimeout(idle);
          idle = setTimeout(() => void embedder.dispose(), 10 * 60_000);
          idle.unref?.();
        };
        return {
          anchorsFor: async (input) => {
            touch();
            return transcriptAnchors({
              store: subtitleAnalyses,
              embedder,
              ...input,
            });
          },
          requestTranscript: ({ mediaFileId, sourceStreamIndex }) =>
            queue.enqueue({
              jobType: SUBTITLE_ANALYSIS_JOB_TYPE,
              payload: { mediaFileId, sourceStreamIndex },
              dedupeKey: `subtitle-analyse:${mediaFileId}:${sourceStreamIndex ?? "default"}`,
            }),
        } satisfies MeaningEvidence;
      })()
    : undefined;

  const subtitles = createSubtitleRuntime({
    config: subtitleConfig,
    pool,
    providers: availableSubtitleProviders,
    sessions: subtitleSessions ?? subtitleVault?.manager,
    playback: playbackRefresh,
    catalogue: scanStore,
    onFilesChanged: (relativePath) => libraryChanges.notifyPath(relativePath),
    /*
     * Re-timing an existing subtitle needs two things searching for one does
     * not: the catalogue's own list of a file's tracks, which is what an
     * operator picks from, and an FFmpeg to read a reference that lives inside
     * the container. Named here rather than reached for inside the subsystem,
     * so a deployment without them mounts no sync routes at all.
     */
    sync: { catalogue, ffmpegPath: ffmpegPath ?? "ffmpeg" },
    references: titleReferences,
    ...(subtitleMeaning ? { meaning: subtitleMeaning } : {}),
  });

  /*
   * Planning an import from a finished download: one starter, shared by the
   * admin route and the automatic handoff, so both are checked the same way.
   */
  const importStarter =
    importing && importConfig
      ? createImportStarter({
          repository: importing.repository,
          queue,
          downloadRoot: importConfig.downloadRoot,
          machine: workerName,
          /*
           * The library a kind of media belongs in, from the configured
           * definitions. A caller cannot influence it; asking for a kind
           * nothing is configured for is refused rather than guessed at.
           */
          libraryRootFor: (kind) => {
            const wanted = kind === "movie" ? "movies" : "series";
            const definition = definitions.find(
              (entry) => entry.kind === wanted && entry.roots.length > 0,
            );
            return definition
              ? path.join(mediaRoot, definition.roots[0]!)
              : undefined;
          },
          /*
           * What the acquisition actually downloaded, and for what. Read from
           * Seyirlik's own record rather than from the request, which is the
           * whole reason a client can name an acquisition and not a path. The
           * year and numbers come too: without them the destination is built
           * from the title alone, unlike every other folder in the library.
           */
          resolveAcquisition: async (acquisitionId) => {
            if (!acquisition) return null;
            const record = await acquisition.repository.get(acquisitionId);
            if (!record?.downloadPath || record.state !== "downloaded") {
              return null;
            }
            const context =
              await acquisition.repository.searchContext(acquisitionId);
            const target = context?.target;
            return {
              downloadPath: record.downloadPath,
              ...(record.downloadMachine
                ? { downloadMachine: record.downloadMachine }
                : {}),
              target: {
                kind: record.targetKind as
                  | "movie"
                  | "series"
                  | "season"
                  | "episode",
                title: record.targetTitle,
                ...(target?.year === undefined ? {} : { year: target.year }),
                ...(target?.season === undefined
                  ? {}
                  : { season: target.season }),
                ...(target?.episode === undefined
                  ? {}
                  : { episode: target.episode }),
                ...(target?.itemId ? { itemId: target.itemId } : {}),
              },
            };
          },
        })
      : undefined;

  const handOffFinishedDownloads =
    acquisition && importing && importStarter
      ? createImportHandoff({
          // The ones this machine downloaded: the files are on its disk.
          listFinished: () =>
            acquisition.repository.listReadyForImport(100, workerName),
          withImports: (ids) =>
            importing.repository.acquisitionsWithImports(ids),
          start: importStarter,
        })
      : undefined;

  /*
   * Imported films and episodes, queued for processing once the library scan
   * has registered them — through the same enqueuer the processing buttons
   * use, run here by the machine that encodes (`workerEnqueuer`). The first
   * pass after a start is also the backfill: every committed import file
   * nothing has decided on yet.
   */
  const queueImportedProcessing =
    importing && importConfig?.autoProcess && workerEnqueuer
      ? createImportProcessingSweep({
          store: createImportProcessingStore(pool),
          enqueueAll: workerEnqueuer.enqueueAll,
          libraryRoots: definitions
            .filter(
              (entry) => entry.kind === "movies" || entry.kind === "series",
            )
            .flatMap((entry) => entry.roots),
        })
      : undefined;

  /*
   * Books handed over from another computer land in the first configured Books
   * library, and that library is scanned so they appear. Without a Books
   * library there is nowhere to put one, so the route does not exist.
   */
  const booksDefinition = definitions.find(
    (entry) => entry.kind === "books" && entry.roots.length > 0,
  );
  const bookUploads = booksDefinition
    ? {
        uploader: createBookUploader({
          mediaRoot,
          booksRoot: booksDefinition.roots[0]!,
        }),
        scan: async () => {
          const library = (await libraries.listAll()).find(
            (entry) => entry.slug === booksDefinition.slug,
          );
          if (!library) return;
          await queue.enqueue({
            jobType: JOB_TYPES.libraryScan,
            payload: { libraryId: library.id },
            dedupeKey: `${JOB_TYPES.libraryScan}:${library.id}`,
          });
        },
      }
    : undefined;

  /*
   * Once an import has put its files in the library, read that library again
   * so the title appears. The same scan the Library page starts, collapsed
   * onto one already queued or running for that library.
   */
  const scanAfterImport = async (record: { libraryRoot: string }) => {
    const wanted = path.resolve(record.libraryRoot).toLowerCase();
    const library = (await libraries.listAll()).find((entry) =>
      entry.roots.some(
        (root) => path.resolve(mediaRoot, root).toLowerCase() === wanted,
      ),
    );
    if (!library) return;
    await libraryChanges.notifyPath(library.roots[0]!);
  };

  /*
   * Seyirlik's own leftovers, removed by what owns them rather than by age:
   * encode workspaces no retryable job answers to, downloads nothing will import,
   * and temporary folders it made and did not get to remove. Each candidate is
   * asked about again immediately before it goes, so a job retried or a
   * download resumed a moment earlier keeps what it needs.
   */
  const collectGarbageJob = createGarbageJobHandler({
    jobsRoot: storageRoles.jobsRoot,
    isWorkspaceClaimed: isWorkspaceStillClaimed,
    ...(acquisition && importing && importConfig
      ? {
          downloadRoot: importConfig.downloadRoot,
          isDownloadGarbage: async (acquisitionId: string) => {
            const record = await acquisition.repository.get(acquisitionId);
            // Unknown, or changed within the hour: not this pass's to judge.
            if (!record || Date.now() - record.updatedAtMs < 60 * 60 * 1000) {
              return false;
            }
            if (record.state === "cancelled" || record.state === "superseded") {
              return true;
            }
            if (
              record.state === "failed" &&
              record.failureClass === "blocklisted"
            ) {
              return true;
            }
            /*
             * Imported, and the source was meant to go: the import completed
             * but could not remove it. A configuration that keeps sources
             * keeps them here too.
             */
            if (record.state === "downloaded" && !importConfig.retainSource) {
              const latest =
                await importing.repository.latestForAcquisition(acquisitionId);
              return latest?.state === "complete";
            }
            return false;
          },
        }
      : {}),
    tempRoot: tmpdir(),
  });

  const mediaConcurrency = parseMediaConcurrency(
    environment.SEYIRLIK_MEDIA_CONCURRENCY,
  );
  const workerRank = parseWorkerRank(environment.SEYIRLIK_WORKER_RANK);
  /*
   * A processing job names its source and its publish folder as absolute
   * paths under the media root of the machine that queued it. A pool machine
   * may mount the library elsewhere (the Mac), so it re-roots both from the
   * job's portable relative path before encoding.
   */
  const onThisMachine = <R extends { run(input: never): unknown }>(
    runner: R,
  ): R =>
    inPool
      ? ({
          ...runner,
          run: (input: Parameters<R["run"]>[0]) =>
            runner.run(
              localProcessingPaths(
                input as unknown as Parameters<typeof localProcessingPaths>[0],
                mediaRoot,
              ) as never,
            ),
        } as R)
      : runner;
  const worker = createWorker({
    queue,
    /*
     * Three resources, three lanes.
     *
     * Processing runs a few titles at once, but the video encoder they share
     * is still one encode at a time: it is a slot each build takes for its
     * epochs (`encoderSlot.ts`), so the next title plans and the last one
     * verifies beside the encode. Sheet generation holds a decoder and a
     * source volume for minutes and is likewise one at a time, for reasons
     * measured beside `TRICKPLAY_LANE_JOB_TYPES`. What is left is discovery,
     * reconciliation and bookkeeping: several libraries can be read at once,
     * and none of them has any reason to wait for an encode to finish.
     *
     * A `light` or `heavy` worker runs only its half of these; see
     * `workerRole.ts`.
     */
    machine: workerName,
    stickyJobTypes: MACHINE_STICKY_JOB_TYPES,
    /*
     * On a pool, new encodes and new downloads go to the best machine that
     * is on: this one takes one only when no better-ranked machine could.
     * Off a pool there is nobody to defer to.
     */
    ...(inPool
      ? {
          placement: {
            rank: workerRank,
            rankedEncodeJobTypes: MEDIA_LANE_JOB_TYPES,
            rankedDownloadJobTypes: [ACQUISITION_JOB_TYPES.submit],
          },
        }
      : {}),
    lanes: workerLanes(
      workerCapabilities,
      [
        ...disabledSubtitleJobTypes(subtitleConfig),
        // Claimed only where a recogniser is declared.
        ...(subtitleAsr ? [] : [SUBTITLE_ANALYSIS_JOB_TYPE]),
      ],
      {
        bridge: bridgeWorker,
        mediaConcurrency,
      },
    ),
    handlers: {
      ...createJobHandlers({
        libraries,
        /*
         * Sheet generation asks the same gate the encoder asks. It reads the
         * same volume for just as long, and before this it was the one heavy
         * consumer of that volume with no opinion about whether it was there.
         */
        storageGuard,
        processingRunner: onThisMachine(
          createProcessingJobRunner({
            // How the processing page names this machine beside its encoder.
            workerName,
            ...(driveUploads ? { driveUploads } : {}),
            ...(publicationCache ? { publicationCache } : {}),
            store: processingJobs,
            paths: renditionPaths,
            registry: renditionRegistry,
            mediaRoot,
            // Polls rather than reading the cached flag: an encode can fail
            // within the same second the volume goes, before the watchdog's
            // next tick.
            storageAvailableFn: () => storageWatchdog.poll(),
            // Which volume, so the failure reads "Expansion became unavailable"
            // rather than leaving an operator to work out which drive is missing.
            missingRootsFn: () => storageWatchdog.missingRoots,
            /*
             * The runner refuses to start against a guarded volume and reports
             * every classified failure back into it. Both directions matter: the
             * first is what stops a queued backlog being thrown at a failing
             * drive one title at a time, and the second is what turns the first
             * `EIO` into a fact that outlives the process that saw it.
             */
            storageGuard,
            /*
             * The same probe the guard uses. A job that claimed its workspace on
             * a particular volume is held to that volume on every later attempt,
             * which is what makes recovery safe after a restart that happened
             * while the disk was absent.
             */
            ...(volumeIdentityProbe
              ? { scratchIdentityProbe: volumeIdentityProbe }
              : {}),
            ...(ffmpegPath ? { ffmpegPath } : {}),
            ...(ffprobePath ? { ffprobePath } : {}),
            ...(softwareTranscodeThreads === undefined
              ? {}
              : { softwareThreads: softwareTranscodeThreads }),
            originalLanguageFor,
          }),
        ),
        scanStore,
        catalogue,
        fileSystem: createNodeScannerFileSystem(mediaRoot),
        organizer: {
          mode: organizeMode,
          fileSystem: createNodeOrganizerFileSystem(mediaRoot),
          recordMoves: async (moves) => {
            const rows = await scanStore.recordMoves(moves);
            // Belt and braces: the pass already stands down while anything is
            // queued, so this normally finds nothing to do.
            await queuedWorkRetargeter.retarget(moves);
            return rows;
          },
        },
        probeService,
        queue,
        ...(metadataService ? { metadataService } : {}),
        trickplayService: trickplay,
        segmentService: segments,
        ...(writesFiles(nfoConfig.mode) ? { nfoService } : {}),
        deleteMissing: deleteMissingTitles,
      }),
      ...createNfoJobHandlers(nfoService),
      ...(subtitles?.handlers ?? {}),
      ...(subtitleAsr
        ? {
            [SUBTITLE_ANALYSIS_JOB_TYPE]: createSubtitleAnalysisHandler({
              ffmpegPath: ffmpegPath ?? "ffmpeg",
              whisper: subtitleAsr,
              store: subtitleAnalyses,
              references: titleReferences,
              mediaFileRelativePath: async (id) =>
                (await catalogue.getFileById(id))?.relativePath ?? null,
              audioLanguage: async (id, streamIndex) => {
                const audio = (await catalogue.listStreams(id)).filter(
                  (stream) => stream.kind === "audio",
                );
                return (
                  (streamIndex === null
                    ? (audio.find((stream) => stream.isDefault) ?? audio[0])
                    : audio.find((stream) => stream.streamIndex === streamIndex)
                  )?.language ?? null
                );
              },
            }),
          }
        : {}),
      ...(acquisition
        ? createAcquisitionJobHandlers(
            acquisition.service,
            acquisition.repository,
            {
              // A release that can never complete is replaced by the next
              // acceptable one without waiting for an operator.
              fallback: acquisition.fallback,
              blocklist: releaseBlocklist,
              queue,
            },
          )
        : {}),
      // Searching indexers and writing rows: the server's worker runs it, not
      // the helper beside SABnzbd (see missingEpisodes.ts).
      ...(acquisition
        ? {
            [MISSING_SEARCH_JOB_TYPE]: createMissingSearchJobHandler(
              acquisition.fallback,
            ),
          }
        : {}),
      [GARBAGE_JOB_TYPES.collect]: collectGarbageJob,
      ...(importing
        ? createImportJobHandlers(importing.service, importing.repository, {
            machine: workerName,
            ...(importConfig
              ? {
                  checkSpace: createImportSpaceCheck({
                    volumePath: importConfig.spaceRoot,
                    reserveBytes: importConfig.reserveGB * 1024 ** 3,
                  }),
                }
              : {}),
            ...(handOffFinishedDownloads
              ? { handOff: handOffFinishedDownloads }
              : {}),
            onImported: async (record) => {
              await scanAfterImport(record);
              if (importUploads) {
                await followImportUploads(
                  importUploads,
                  record,
                  await importing.repository.listFiles(record.id),
                );
              }
            },
            ...(queueImportedProcessing
              ? { queueProcessing: queueImportedProcessing }
              : {}),
          })
        : {}),
    },
    logger: console,
  });
  if (runWorker && !staleRelease) worker.start();
  libraryChanges.start(libraryWorker);

  /*
   * This machine's row in the pool (`pool/machineRegistry.ts`): what it can
   * do, how much room it has, whether it is on. Written by every worker that
   * is not a bridge — a bridge shares its machine with the worker it bridges.
   */
  const machineRegistry = createMachineRegistry(pool);
  let machineEncoder: string | null = null;
  const describeMachine = async () => {
    // Asked one at a time: `readVolumeSpace` drops a second root on the
    // same volume, and the download root often shares the scratch disk.
    const [scratch] = await readVolumeSpace([
      { role: "scratch", root: storageRoles.scratchRoot },
    ]);
    const [downloads] = await readVolumeSpace([
      {
        role: "scratch",
        root: importConfig?.downloadRoot ?? storageRoles.scratchRoot,
        skip: !downloadsWorker || !importConfig?.downloadRoot,
      },
    ]);
    const mediaHeld = worker
      .activeJobs()
      .filter((job) => MEDIA_LANE_JOB_TYPES.includes(job.jobType)).length;
    return {
      name: workerName,
      capabilities: workerCapabilities,
      rank: workerRank,
      platform: process.platform,
      encoder: machineEncoder,
      release: environment.SEYIRLIK_RELEASE?.trim() || null,
      freeScratchBytes: scratch?.freeBytes ?? null,
      freeDownloadBytes: downloads?.freeBytes ?? null,
      mediaSlotsFree: processingWorker
        ? Math.max(0, mediaConcurrency - mediaHeld)
        : null,
      // A machine whose storage is held must not be waited for.
      accepting: !staleRelease && storageGuard.mayStartWork(),
      sabnzbdUrl: downloadsWorker ? (sabnzbdConfig?.baseUrl ?? null) : null,
    };
  };
  const machineHeartbeat = async (starting = false) => {
    try {
      const { enabled } = await machineRegistry.heartbeat(
        await describeMachine(),
        { starting },
      );
      /*
       * Freed from the processing page. The queue already refuses this
       * machine new work; what is left is an encode it claimed in the instant
       * before, which this pauses. Repeated every beat because it costs one
       * statement that changes nothing once done.
       */
      if (!enabled && processingWorker) {
        await processingJobs.pauseForMachine(workerName);
      }
    } catch (error) {
      console.warn(
        "[Seyirlik] Could not record this machine in the pool:",
        error instanceof Error ? error.message : String(error),
      );
    }
  };
  const announcesMachine = runWorker && !bridgeWorker;
  const machineTimer = announcesMachine
    ? setInterval(() => void machineHeartbeat(), MACHINE_HEARTBEAT_MS)
    : undefined;
  machineTimer?.unref();

  /*
   * Encodes pinned to a machine that has been silent for half a day go to
   * whichever machine takes them next (`ORPHAN_AFTER_MS`). Any encoder on a
   * pool runs the sweep; it is one guarded statement, so several at once
   * release each job once.
   */
  const orphanTimer =
    announcesMachine && inPool && processingWorker
      ? setInterval(() => {
          void queue
            .releaseMachinePins({
              jobTypes: MACHINE_STICKY_JOB_TYPES,
              absentForMs: ORPHAN_AFTER_MS,
            })
            .then((released) => {
              for (const job of released) {
                console.info(
                  `[Seyirlik] ${job.machine} has been away for 12 hours; its waiting ${job.jobType} ${job.id} may now run on another machine.`,
                );
              }
            })
            .catch(() => undefined);
        }, 10 * 60_000)
      : undefined;
  orphanTimer?.unref();
  if (announcesMachine) {
    void machineHeartbeat(true);
    if (processingWorker) {
      // Once, off the startup path: which encoder this machine would use.
      const detectEncoder = createHardwareDetector(
        ffmpegPath ?? environment.SEYIRLIK_FFMPEG_PATH ?? "ffmpeg",
      );
      const encoderTimer = setTimeout(() => {
        void detectEncoder()
          .then((report) => {
            machineEncoder = `${report.selectedAdapter.hevc}:${report.selected.hevc}`;
            return machineHeartbeat();
          })
          .catch(() => undefined);
      }, 20_000);
      encoderTimer.unref();
    }
  }
  startup?.complete("processing");

  /**
   * Bridges the cookie session to the router's principal. Resolving it here,
   * once per request, keeps every route free of cookie handling and guarantees
   * a disabled user or revoked session is rejected uniformly.
   */
  const resolveSession = async (
    request: IncomingMessage,
  ): Promise<RoutePrincipal | null> => {
    const token = uniqueCookie(
      parseCookies(request),
      authConfig.sessionCookieName,
    );
    if (!token) return null;

    try {
      const session = await auth.getCurrentSession(token);
      return {
        userId: session.user.id,
        username: session.user.username,
        displayName: session.user.displayName,
        isAdministrator: session.user.isAdministrator,
        sessionId: session.sessionId,
        sessionTokenHash: session.tokenHash,
      };
    } catch {
      return null;
    }
  };

  // Where the media volume is a Google Drive mount, title folders are moved
  // and deleted on Drive's side rather than file by file through the mount.
  const driveFoldersConfig = driveFoldersConfigFromEnvironment(environment);
  const titleRemoval = createTitleRemoval({
    pool,
    mediaRoot,
    renditionRoot,
    stateRoot: renditionStateRoot,
    registry: renditionRegistry,
    removeImage: (storageKey) => imageStorage.remove(storageKey),
    ...(driveFoldersConfig
      ? { driveFolders: createDriveFolders(driveFoldersConfig) }
      : {}),
    ...(acquisition
      ? {
          cancelAcquisition: (acquisitionId: string) =>
            acquisition.service.cancel(acquisitionId),
        }
      : {}),
  });
  // A deploy in the middle of a removal leaves its folder staged; finish it.
  void titleRemoval
    .sweepInterrupted()
    .catch((error: unknown) =>
      console.error("title.removal.sweep_failed", { error }),
    );

  // One reading of the media volume, so the library and the processing page
  // cannot disagree about which titles are processed.
  const packageIndex = createPackageIndex();

  const routes: RouteDefinition[] = [
    ...createCatalogueRoutes({
      service: catalogueService,
      catalogue,
      packagedSubtitles: async (file) =>
        (await renditions?.findPackagedSubtitles?.({
          mediaId: file.id,
          filePath: path.resolve(mediaRoot, ...file.relativePath.split("/")),
          size: Number(file.sizeBytes),
          mtimeMs: Number(file.mtimeMs),
        })) ?? [],
    }),
    ...createCurationRoutes({ curation, catalogue }),
    ...createProgressRoutes({ userState, catalogue }),
    ...createBookPositionRoutes({ positions: bookPositions, catalogue }),
    ...createBookMarkRoutes({ marks: bookMarks, catalogue }),
    ...createPlaybackRoutes({
      catalogue,
      sessions: playbackSessions,
      sessionManager,
      mediaRoot,
      ...(ffmpegPath ? { ffmpegPath } : {}),
      renditions,
    }),
    ...createDownloadRoutes({
      catalogue,
      users,
      renditions,
      mediaRoot,
      ...(ffmpegPath ? { ffmpegPath } : {}),
    }),
    ...createAlertRoutes(alerts),
    ...createImageRoutes({ images, imageStorage, catalogue }),
    ...createShareRoutes(shareCards),
    ...createClipRoutes(clips, clipRepository, resolveSession),
    ...createBookRoutes({
      catalogue,
      mediaRoot,
      uploads: bookUploads,
      ...(bookPreindexing
        ? { onBooksChanged: () => void bookPreindexing.sweep() }
        : {}),
    }),
    ...createBookSearchRoutes({ search: bookSearch, catalogue, mediaRoot }),
    ...createNarrationRoutes({
      narrations,
      store: narrationStore,
      catalogue,
      mediaRoot,
    }),
    ...createTrickplayRoutes({ trickplay, catalogue, queue }),
    ...createSyncplayRoutes({ runtime: syncplay, catalogue }),
    ...(subtitles
      ? createSubtitleRoutes(
          subtitles.repository,
          queue,
          subtitleVault && subtitleConfig
            ? {
                providers: availableSubtitleProviders.filter((provider) =>
                  subtitleConfig.providerIds.includes(provider.id),
                ),
                vault: subtitleVault,
                ...(openSubtitlesAccounts &&
                subtitleConfig.providerIds.includes(OPENSUBTITLES_ID)
                  ? { openSubtitles: { accounts: openSubtitlesAccounts } }
                  : {}),
              }
            : undefined,
          subtitleConfig
            ? createSubtitleUploader({
                libraryRoot: subtitleConfig.libraryRoot,
                repository: subtitles.repository,
                // Recorded against the file at once, so an uploaded subtitle is
                // offered by the player without waiting for a library scan.
                catalogue: scanStore,
                onFilesChanged: (relativePath) =>
                  libraryChanges.notifyPath(relativePath),
                ...(subtitles.revisions
                  ? { revisions: subtitles.revisions }
                  : {}),
              })
            : undefined,
          subtitles.sync,
        )
      : []),
    ...createUserRoutes({
      users,
      sessions,
      passwords: createArgon2PasswordHasher(),
    }),
    ...createInviteRoutes({
      invites: createInviteRepository(pool),
      inviteHashSecret: authConfig.sessionHashSecret,
    }),
    ...createTaskRoutes({
      queue,
      libraries,
      processingJobs,
      /*
       * The catalogue's own naming fields, passed on unjoined. Composing the
       * line here would put a page's presentation inside the runtime, and the
       * task endpoint is the one place that knows how a card names a title.
       */
      resolveMediaLabel: async (userId, itemId) => {
        const item = await catalogue.getItem(userId, itemId);
        return item
          ? {
              kind: item.kind,
              title: item.title,
              seriesTitle: item.seriesTitle ?? null,
              seasonNumber: item.parentIndexNumber ?? null,
              episodeNumber: item.indexNumber ?? null,
            }
          : null;
      },
    }),
    ...createNfoRoutes({ service: nfoService, queue }),
    ...createIndexerRoutes({
      registry: indexerRegistry,
      search: indexerSearch,
    }),
    ...createReleaseRoutes({
      search: indexerSearch,
      policies: releasePolicies,
      blocklist: releaseBlocklist,
      ...(tmdb ? { tmdb } : {}),
    }),
    ...createMonitoringRoutes(monitoringRepository),
    ...createMachineRoutes({ registry: machineRegistry, queue }),
    ...createWantedRoutes(pool, tmdb),
    ...createLibraryAdminRoutes({
      repository: libraryAdminRepository,
      tmdb,
      queue,
      removal: titleRemoval,
      packages: { index: packageIndex, mediaRoot },
    }),
    ...(acquisition
      ? createAcquisitionRoutes({
          repository: acquisition.repository,
          service: acquisition.service,
          indexers: indexerRegistry,
          queue,
          sab: acquisition.sab,
          search: indexerSearch,
          policies: releasePolicies,
          blocklist: releaseBlocklist,
          episodesOf: seasonEpisodes,
          missingEpisodes: missingPlanOf,
          ...(titleIdentity ? { identify: titleIdentity } : {}),
          profileOf: async (itemId) =>
            (await monitoringRepository.readTitle(itemId))?.profileId,
          seriesByTmdb: async (tmdbId) =>
            (
              await pool.query<{ id: string }>(
                `SELECT id FROM items
                  WHERE kind = 'series' AND provider_ids->>'tmdb' = $1
                  ORDER BY date_created LIMIT 1`,
                [tmdbId],
              )
            ).rows[0]?.id,
        })
      : []),
    ...(importing && importStarter
      ? createImportRoutes({
          repository: importing.repository,
          service: importing.service,
          queue,
          startImport: importStarter,
        })
      : []),
    ...createConfigurationRoutes({
      pool,
      backups: createBackupRepository(pool),
      /*
       * Built from the same parsed configuration the runtime uses, so what an
       * operator is told is configured is what is actually configured. Every
       * value here is a name or a host — the keys live in the secrets file and
       * are never read back out over HTTP.
       */
      integrations: () => [
        {
          id: "indexers",
          configured: indexerEntries.length > 0,
          ...(indexerEntries.length > 0
            ? {
                detail: indexerEntries.map((entry) => entry.name).join(", "),
              }
            : {}),
        },
        {
          id: "downloadClient",
          configured: sabnzbdConfig !== undefined,
          ...(sabnzbdConfig
            ? {
                detail: [
                  describeHost(sabnzbdConfig.baseUrl),
                  sabnzbdConfig.category,
                ]
                  .filter(Boolean)
                  .join(" · "),
              }
            : {}),
        },
        {
          id: "importer",
          configured: importConfig !== undefined,
          ...(importConfig
            ? {
                detail: importConfig.forceCopy ? "copy" : "link where possible",
              }
            : {}),
        },
        {
          id: "subtitles",
          configured: subtitleConfig !== undefined,
          ...(subtitleConfig
            ? { detail: subtitleConfig.providerIds.join(", ") }
            : {}),
        },
      ],
    }),
    ...(restartController
      ? createSystemRoutes({ restart: restartController })
      : []),
    ...createProcessingRoutes({
      catalogue,
      storageAvailable: () => storageWatchdog.available,
      storageGuard,
      storageIncidents,
      store: processingJobs,
      queue,
      mediaRoot,
      workRoot: storageRoles.jobsRoot,
      ...(ffmpegPath ? { ffmpegPath } : {}),
      // Encodes may run on another machine, whose own scratch is what a job
      // will spend: always on a pool, and whenever this one cannot encode.
      processingElsewhere: inPool || !workerCapabilities.includes("encode"),
      registry: renditionRegistry,
      originalLanguageFor,
      packageIndex,
      machines: machineRegistry,
    }),
    ...(tmdb
      ? [
          ...createMetadataRoutes({
            metadata: metadataRepository,
            tmdb,
            queue,
          }),
          ...createArtworkRoutes({
            metadata: metadataRepository,
            images,
            imageStorage,
            tmdb,
            queue,
            onLogoLayoutChanged: (itemId) => {
              void shareCards.warm(itemId);
            },
          }),
        ]
      : []),
  ];

  const router = createOwnApiRouter({
    routes,
    resolveSession,
    resolveNarrator: createNarratorResolver(narrations),
    csrfSecret: authConfig.csrfSecret,
    csrfCookieName: authConfig.csrfCookieName,
    ...(publicOrigin ? { publicOrigin } : {}),
    ...(trustedOrigins ? { trustedOrigins } : {}),
  });

  const authHandler = createNativeAuthHttpHandler({
    auth,
    ...(authConfig.turnstile
      ? {
          signup: {
            service: createSignupService({
              pool,
              passwords: createArgon2PasswordHasher(),
              // Keyed apart from session tokens by its own HMAC label.
              inviteHashSecret: authConfig.sessionHashSecret,
            }),
            turnstile: createTurnstileVerifier({
              secretKey: authConfig.turnstile.secretKey,
            }),
            turnstileSiteKey: authConfig.turnstile.siteKey,
          },
        }
      : {}),
    csrfSecret: authConfig.csrfSecret,
    secureCookies: authConfig.secureCookies,
    sessionCookieName: authConfig.sessionCookieName,
    csrfCookieName: authConfig.csrfCookieName,
    ...(authConfig.cookieDomain
      ? { cookieDomain: authConfig.cookieDomain }
      : {}),
    ...(publicOrigin ? { publicOrigin } : {}),
    ...(trustedOrigins ? { trustedOrigins } : {}),
  });

  /*
   * The alert service's only evidence that this server is alive. It carries
   * the two facts the service watches for on its own: whether the media
   * storage is held, and how old the last verified backup is.
   */
  const backupsForHeartbeat = createBackupRepository(pool);
  const sendHeartbeat = async () => {
    if (!alerts) return;
    const lastVerified = await backupsForHeartbeat
      .latestVerified()
      .catch(() => undefined);
    await alerts.heartbeat({
      storage: storageGuard.health.state,
      ...(lastVerified === undefined
        ? {}
        : {
            lastVerifiedBackupAt: lastVerified
              ? (lastVerified.finishedAtMs ?? lastVerified.startedAtMs)
              : null,
          }),
      ...(environment.SEYIRLIK_RELEASE
        ? { version: environment.SEYIRLIK_RELEASE }
        : {}),
    });
  };
  const heartbeatTimer =
    heartbeat && alerts
      ? setInterval(() => void sendHeartbeat(), 60_000)
      : null;
  heartbeatTimer?.unref?.();
  if (heartbeatTimer) void sendHeartbeat();

  const sessionCleanupTimer = setInterval(() => {
    void auth.cleanupExpiredSessions().catch(() => undefined);
  }, EXPIRED_SESSION_CLEANUP_INTERVAL_MS);
  sessionCleanupTimer.unref();

  // Stopping the FFmpeg process is what actually frees the machine; the row is
  // only the record of it. See reapPlaybackRuntime for why workers never reap.
  const playbackCleanupTimer = servesPlayback
    ? setInterval(() => {
        void reapPlaybackRuntime({
          store: playbackSessions,
          holder: sessionManager,
          idleMs: PLAYBACK_SESSION_IDLE_MS,
        }).catch(() => undefined);
      }, 60_000)
    : null;
  playbackCleanupTimer?.unref();

  if (servesPlayback) {
    void clips.start().catch((error: unknown) => {
      console.error(
        "[Seyirlik Clips] The clip encoder could not start:",
        error instanceof Error ? error.message : String(error),
      );
    });
  }

  syncplay.start();

  /*
   * Asks SABnzbd what became of the jobs Seyirlik handed it.
   *
   * A poll rather than a subscription, because SABnzbd offers no callback that
   * survives a restart of either side. The job is enqueued rather than run
   * here so it holds a lease like any other work, and the dedupe key means a
   * tick that arrives while the last one is still running is collapsed instead
   * of stacking up behind an unreachable client.
   */
  /*
   * Asks the filesystem what became of the imports nobody can account for.
   *
   * Rarer than the download reconciler, because the rows it looks at only
   * appear when a process died inside an activation — and its work is reading,
   * not polling something that changes on its own.
   */
  const importReconcileTimer =
    importing && downloadsWorker
      ? setInterval(() => {
          void queue
            .enqueue({
              jobType: IMPORT_JOB_TYPES.reconcile,
              dedupeKey: perMachineDedupeKey(
                IMPORT_JOB_TYPES.reconcile,
                workerName,
              ),
              machine: workerName,
            })
            .catch(() => undefined);
        }, IMPORT_RECONCILE_INTERVAL_MS)
      : undefined;
  importReconcileTimer?.unref();

  /*
   * Collect Seyirlik's leftovers a few minutes after the worker starts and
   * every six hours after that. Rare on purpose: what it removes accumulates
   * over days, and every pass walks the scratch volume.
   */
  const enqueueGarbageCollection = () =>
    void queue
      .enqueue({
        jobType: GARBAGE_JOB_TYPES.collect,
        dedupeKey: perMachineDedupeKey(GARBAGE_JOB_TYPES.collect, workerName),
        machine: workerName,
      })
      .catch(() => undefined);
  const collectsScratch = processingWorker || downloadsWorker;
  const garbageFirstPass = collectsScratch
    ? setTimeout(enqueueGarbageCollection, GARBAGE_FIRST_PASS_DELAY_MS)
    : undefined;
  garbageFirstPass?.unref();
  const garbageTimer = collectsScratch
    ? setInterval(enqueueGarbageCollection, GARBAGE_INTERVAL_MS)
    : undefined;
  garbageTimer?.unref();

  const acquisitionReconcileTimer =
    acquisition && downloadsWorker
      ? setInterval(() => {
          void queue
            .enqueue({
              jobType: ACQUISITION_JOB_TYPES.reconcile,
              dedupeKey: perMachineDedupeKey(
                ACQUISITION_JOB_TYPES.reconcile,
                workerName,
              ),
              machine: workerName,
            })
            .catch(() => undefined);
          // A download the reconciler has just seen finish is imported on a
          // later tick, never more than one interval after.
          if (handOffFinishedDownloads) {
            void queue
              .enqueue({
                jobType: IMPORT_JOB_TYPES.handoff,
                dedupeKey: perMachineDedupeKey(
                  IMPORT_JOB_TYPES.handoff,
                  workerName,
                ),
                machine: workerName,
              })
              .catch(() => undefined);
          }
        }, ACQUISITION_RECONCILE_INTERVAL_MS)
      : undefined;
  acquisitionReconcileTimer?.unref();

  const importProcessingTimer = queueImportedProcessing
    ? setInterval(() => {
        void queue
          .enqueue({
            jobType: IMPORT_JOB_TYPES.process,
            dedupeKey: IMPORT_JOB_TYPES.process,
          })
          .catch(() => undefined);
      }, IMPORT_PROCESSING_INTERVAL_MS)
    : undefined;
  importProcessingTimer?.unref();

  /*
   * Every library, on a timer, where the library lives on a cloud mount.
   *
   * There the scan is the availability check: the mount shows a file only once
   * it has finished uploading, so a title appears when its bytes are really on
   * Drive and is hidden again if they go. The same job the Library page starts,
   * collapsed onto one already queued or running for that library.
   */
  const libraryRescanTimer =
    libraryWorker && libraryRescanMs !== null
      ? setInterval(() => {
          void (async () => {
            for (const library of await libraries.listAll()) {
              await queue.enqueue({
                jobType: JOB_TYPES.libraryScan,
                payload: { libraryId: library.id },
                dedupeKey: `${JOB_TYPES.libraryScan}:${library.id}`,
              });
            }
          })().catch(() => undefined);
        }, libraryRescanMs)
      : undefined;
  libraryRescanTimer?.unref();

  let closed = false;

  return {
    routeHandler: async (request, response, context) =>
      (await authHandler(request, response, context)) ||
      (await router.handler(request, response, context)),

    resolveRouteTemplate: router.resolveTemplate,

    ...(runWorker ? { worker } : {}),

    databaseCheck: () => checkDatabaseReadiness(pool),

    jobsCheck: async () => {
      try {
        await pool.query("SELECT 1 FROM jobs LIMIT 1");
        return "available";
      } catch {
        return "unavailable";
      }
    },

    close: async () => {
      if (closed) return;
      closed = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (machineTimer) clearInterval(machineTimer);
      if (orphanTimer) clearInterval(orphanTimer);
      clearInterval(sessionCleanupTimer);
      if (playbackCleanupTimer) clearInterval(playbackCleanupTimer);
      await clips.stop().catch(() => undefined);
      syncplay.stop();
      bookPreindexing?.stop();
      bookSearch.close();
      if (acquisitionReconcileTimer) clearInterval(acquisitionReconcileTimer);
      if (importReconcileTimer) clearInterval(importReconcileTimer);
      if (importProcessingTimer) clearInterval(importProcessingTimer);
      if (libraryRescanTimer) clearInterval(libraryRescanTimer);
      if (garbageFirstPass) clearTimeout(garbageFirstPass);
      if (garbageTimer) clearInterval(garbageTimer);
      storageWatchdog.stop();
      if (releaseTimer) clearInterval(releaseTimer);
      await libraryChanges.close();
      await worker.stop();
      await pool.end();
    },
  };
}
