import papi, { logger } from '@papi/backend';
import type { ExecutionToken } from '@papi/core';
import type {
  DraftProject,
  InterlinearProject,
  ProjectConfig,
  SegmentationDelta,
  TextAnalysis,
} from 'interlinearizer';
import type {
  DraftAnalysisRepository,
  DraftExport,
  KeyValueStorage,
} from '../types/analysis-repository';
import { UnreadableBooksError } from '../types/analysis-repository';
import { emptyAnalysis } from '../types/empty-factories';
import { toProjectSummary } from '../types/interlinear-project-summary';
import type { InterlinearProjectSummary } from '../types/interlinear-project-summary';
import { assertSupportedModelVersion, CURRENT_MODEL_VERSION } from '../types/model-version';
import { hasLinkWithoutId, isStringArray } from '../types/type-guards';
import { removeBookFromSegmentation } from '../utils/analysis-book';
import { reportAnalysisViolations } from '../utils/analysis-violations';
import { perfTime, perfTimeAsync } from '../utils/perf-marks';
import { DraftRepository } from './draftRepository';
import { Pt9ImportRepository } from './pt9ImportRepository';
import { ProjectSummaries, storedSummaryOf } from './projectSummaries';
import type { StoredProjectSummary } from './projectSummaries';
import { activeProjectKey, draftKey, projectKey, storeProjectKey } from './storageKeys';

/**
 * Storage key holding the set of project IDs whose records were orphaned by a failed rollback (see
 * {@link createProject}) or a failed deletion (see {@link deleteProject}). Each entry is an unlisted
 * `project:{id}` record that could not be deleted at the time; {@link sweepPendingCleanup} retries
 * their deletion.
 */
const PENDING_CLEANUP_KEY = 'pendingCleanup';

/** Storage key holding whether sessions open their interlinear projects on the C# store. */
const C_SHARP_STORE_KEY = 'cSharpStore';

/**
 * Serializes all read-modify-write operations on the shared project summaries. Every operation that
 * reads then writes them must be enqueued here so concurrent calls (e.g. from two open WebView
 * tabs) cannot interleave at await boundaries and silently overwrite each other's updates.
 */
let indexQueue: Promise<unknown> = Promise.resolve();

/**
 * Serializes all read-modify-write operations on the shared `pendingCleanup` set. Recording a new
 * orphan (from a failed rollback) and the sweep that retries deletions must not interleave at await
 * boundaries, or one could overwrite the other's changes to the set.
 */
let pendingCleanupQueue: Promise<unknown> = Promise.resolve();

/**
 * Per-project serialization queues. Keyed by project ID; each entry serializes all
 * read-modify-write operations on that project's storage record so concurrent update and delete
 * calls cannot interleave and create orphaned or stale records.
 */
const projectQueues = new Map<string, Promise<unknown>>();

/**
 * Per-source draft serialization queues. Keyed by `sourceProjectId`; serializes the calls on a
 * single draft so a session's rapid edits cannot interleave at await boundaries and persist out of
 * order.
 */
const draftQueues = new Map<string, Promise<unknown>>();

/**
 * Per-source serialization queues for the remembered active project, keyed by `sourceProjectId`.
 * They keep reads and writes for one source in the order they were made.
 */
const activeProjectQueues = new Map<string, Promise<unknown>>();

/**
 * Each source project's draft repository, kept across calls until released, so a save rewrites only
 * the books that changed since the last load or save.
 */
const draftRepositories = new Map<string, DraftRepository>();

/**
 * How many draft writes each source project has been sent, so a copy into a project can tell
 * whether the draft it read is still the stored one.
 */
const draftWriteCounts = new Map<string, number>();

/**
 * How many times a sync has replaced or a deletion removed each project, so a repository over a
 * Paratext 9 import can tell its kept records are out of date.
 */
const importRevisions = new Map<string, number>();

/** A project created from a copy of the stored draft, and the books the copy left out. */
export type NewProjectFromDraft = {
  project: InterlinearProject;
  /** Book codes whose stored draft analysis could not be read, so the new project lacks them. */
  omittedBooks: string[];
};

/** Extension user data as {@link KeyValueStorage}, reading a never-written key as absent. */
function userDataStorage(token: ExecutionToken): KeyValueStorage {
  return {
    read: (key) => readRecord(token, key),
    write: (key, data) => papi.storage.writeUserData(token, key, data),
    async delete(key) {
      try {
        await papi.storage.deleteUserData(token, key);
      } catch (e) {
        if (!isNotFound(e)) throw e;
      }
    },
  };
}

function projectSummaries(token: ExecutionToken): ProjectSummaries {
  return new ProjectSummaries(userDataStorage(token));
}

/**
 * Brings the listed summary of a project whose record was just written up to date. A failure is
 * logged rather than thrown, leaving the summary stale until the project's next write.
 *
 * @returns `false` when the project is unlisted, so deleted, and `true` when it is listed or the
 *   refresh failed.
 */
async function refreshSummary(
  token: ExecutionToken,
  summary: StoredProjectSummary,
): Promise<boolean> {
  try {
    return await enqueueIndexOp(() => projectSummaries(token).replace(summary));
  } catch (e) {
    logger.error(
      `Interlinearizer: failed to refresh the listed summary of project ${summary.id}:`,
      e,
    );
    return true;
  }
}

/**
 * Stops project `id`'s listed summary from standing in for its record until the record's next write
 * refreshes the summary. This holds across a restart, so a refresh that fails or never runs cannot
 * leave a summary that rebuilds the older record. Summaries that are damaged or written by a newer
 * build are left alone, because no record is rebuilt from them.
 *
 * @throws If storage rejects the read or the write of the summaries.
 */
async function detachSummary(token: ExecutionToken, id: string): Promise<void> {
  await enqueueIndexOp(async () => {
    const summaries = projectSummaries(token);
    const summary = (await summaries.listUnlessDamaged())?.find((listed) => listed.id === id);
    if (summary?.alignmentLinks === undefined) return;
    await summaries.replace({ ...summary, alignmentLinks: undefined });
  });
}

/** Whether `config` differs from the analysis languages or target of `project`. */
function changesConfig(project: Omit<InterlinearProject, 'analysis'>, config: ProjectConfig) {
  return (
    project.targetProjectId !== config.targetProjectId ||
    project.analysisLanguages.length !== config.analysisLanguages.length ||
    project.analysisLanguages.some((tag, i) => tag !== config.analysisLanguages[i])
  );
}

/** The source project's draft repository, created over `token`'s user data on first use. */
function draftRepositoryFor(token: ExecutionToken, sourceProjectId: string): DraftRepository {
  const existing = draftRepositories.get(sourceProjectId);
  if (existing) return existing;
  const created = new DraftRepository(userDataStorage(token), sourceProjectId, logger);
  draftRepositories.set(sourceProjectId, created);
  return created;
}

/**
 * Enqueues `fn` on a single shared serialization queue and returns a promise that resolves or
 * rejects with `fn`'s result. The queue always advances regardless of whether `fn` throws, so a
 * failed operation does not block later ones.
 *
 * @param get - Returns the current tail of the queue to chain `fn` after.
 * @param set - Stores the new tail of the queue (a promise that settles once `fn` settles).
 * @param fn - The async function to serialize.
 * @throws Whatever `fn` throws; the queue advances past the error so later operations are not
 *   blocked.
 */
function enqueueOnQueue<T>(
  get: () => Promise<unknown>,
  set: (queue: Promise<unknown>) => void,
  fn: () => Promise<T>,
): Promise<T> {
  const result = get().then(fn);
  set(result.catch(() => {}));
  return result;
}

/**
 * Enqueues `fn` on the index serialization queue, so it runs only once every index operation
 * enqueued before it has settled.
 *
 * @throws Whatever `fn` throws; the queue advances past the error so later operations are not
 *   blocked.
 */
function enqueueIndexOp<T>(fn: () => Promise<T>): Promise<T> {
  return enqueueOnQueue(
    () => indexQueue,
    (q) => {
      indexQueue = q;
    },
    fn,
  );
}

/**
 * Enqueues `fn` on the pending-cleanup serialization queue, so it runs only once every
 * pending-cleanup operation enqueued before it has settled.
 *
 * @throws Whatever `fn` throws; the queue advances past the error so later operations are not
 *   blocked.
 */
function enqueuePendingCleanupOp<T>(fn: () => Promise<T>): Promise<T> {
  return enqueueOnQueue(
    () => pendingCleanupQueue,
    (q) => {
      pendingCleanupQueue = q;
    },
    fn,
  );
}

/**
 * Enqueues `fn` on the serialization queue identified by `key` within `queues` and returns a
 * promise that resolves or rejects with `fn`'s result. Cleans up the queue entry when the operation
 * settles.
 *
 * @param queues - The queue map to serialize on; one chain per `key`.
 * @param key - The key whose queue `fn` should join.
 * @param fn - The async function to serialize.
 * @throws Whatever `fn` throws; the queue entry is removed and the rejection propagates to the
 *   caller.
 */
function enqueueSerialized<T>(
  queues: Map<string, Promise<unknown>>,
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const result = previous.then(fn);
  let settled: Promise<void>;
  const cleanup = () => {
    if (queues.get(key) === settled) queues.delete(key);
  };
  settled = result.then(cleanup, cleanup);
  queues.set(key, settled);
  return result;
}

/**
 * Enqueues `fn` on the serialization queue for project `id`, so it runs only once every operation
 * enqueued before it on that same project has settled; other projects proceed independently.
 *
 * @throws Whatever `fn` throws; the queue entry is removed and the rejection propagates to the
 *   caller.
 */
function enqueueProjectOp<T>(id: string, fn: () => Promise<T>): Promise<T> {
  return enqueueSerialized(projectQueues, id, fn);
}

/** The error rejecting a user write to a Paratext 9 import, whose content only sync replaces. */
function pt9ImportReadOnlyError(id: string): Error {
  return new Error(`Project ${id} is a Paratext 9 import and is read-only`);
}

/**
 * Reads the record stored at `key`.
 *
 * @returns `undefined` when `key` has never been written (ENOENT).
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason.
 */
async function readRecord(token: ExecutionToken, key: string): Promise<string | undefined> {
  try {
    return await papi.storage.readUserData(token, key);
  } catch (e) {
    if (isNotFound(e)) return undefined;
    throw e;
  }
}

/**
 * Returns true when `e` is a file-not-found error (ENOENT) from the Node.js file system, which is
 * what `papi.storage.readUserData` throws when the requested key has never been written.
 */
function isNotFound(e: unknown): boolean {
  return !!e && typeof e === 'object' && 'code' in e && e.code === 'ENOENT';
}

/**
 * Reads and JSON-parses the value stored at `key`, treating a never-written key as an empty array.
 * Returns the raw parsed value as `unknown` and does not validate that it is an array of strings.
 *
 * @throws {SyntaxError} If the stored value contains invalid JSON.
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason (e.g. permission denied,
 *   I/O error).
 */
async function readJsonArray(token: ExecutionToken, key: string): Promise<unknown> {
  try {
    return JSON.parse(await papi.storage.readUserData(token, key));
  } catch (e) {
    if (isNotFound(e)) return [];
    throw e;
  }
}

/**
 * Outcome of reading the pending-cleanup set, distinguishing a genuinely-empty (or well-formed) set
 * from a corrupt stored value. {@link sweepPendingCleanup} uses `corrupt` to decide whether it must
 * overwrite the stored value even when there are no ids to process, so a bad value is repaired
 * rather than re-read (and re-warned about) on every launch.
 */
interface PendingCleanupRead {
  /** The recovered pending-cleanup ids: the parsed array, or `[]` when the stored value was corrupt. */
  ids: string[];
  /** Whether the stored value was unparseable or not an array of strings. */
  corrupt: boolean;
}

/**
 * Reads the stored set of orphaned project IDs awaiting cleanup, tolerating corruption so a bad
 * value can never wedge {@link sweepPendingCleanup} (which runs fire-and-forget at activation, where
 * a thrown error would be invisible and would recur on every launch). A value that is missing
 * (ENOENT), unparseable, or not an array of strings is recovered as an empty set; when the value
 * was present but corrupt, `corrupt` is set so the caller can rewrite the key with a valid value,
 * self-healing it instead of re-reading (and re-warning about) the bad value on every launch.
 *
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason.
 */
async function readPendingCleanup(token: ExecutionToken): Promise<PendingCleanupRead> {
  let parsed: unknown;
  try {
    parsed = await readJsonArray(token, PENDING_CLEANUP_KEY);
  } catch (e) {
    if (e instanceof SyntaxError) {
      logger.warn('Interlinearizer: pending-cleanup set contains invalid JSON; resetting to empty');
      return { ids: [], corrupt: true };
    }
    throw e;
  }
  if (!isStringArray(parsed)) {
    logger.warn(
      'Interlinearizer: pending-cleanup set is not an array of strings; resetting to empty',
    );
    return { ids: [], corrupt: true };
  }
  return { ids: parsed, corrupt: false };
}

/**
 * Records `id` in the persistent `pendingCleanup` set so a later {@link sweepPendingCleanup} can
 * retry deleting its orphaned `project:{id}` record. Serialized with every other write to the set,
 * so concurrent updates cannot overwrite each other, and idempotent: an id already in the set is
 * not added twice.
 *
 * @throws If `papi.storage.readUserData` or `papi.storage.writeUserData` rejects for a non-ENOENT
 *   reason. A corrupt `pendingCleanup` value is not thrown; it is recovered as an empty set.
 */
function recordPendingCleanup(token: ExecutionToken, id: string): Promise<void> {
  return enqueuePendingCleanupOp(async () => {
    const { ids } = await readPendingCleanup(token);
    if (ids.includes(id)) return;
    await papi.storage.writeUserData(token, PENDING_CLEANUP_KEY, JSON.stringify([...ids, id]));
  });
}

/**
 * Retries deleting the orphaned project records recorded in the `pendingCleanup` set (see
 * {@link createProject} and {@link deleteProject}). For each recorded id:
 *
 * - If the id is still listed among the project summaries, it belongs to a live project — its record
 *   must not be deleted. The id is dropped from the set without touching its record.
 * - Otherwise the record is an orphan: its `project:{id}` deletion is attempted, treating ENOENT as
 *   success (already gone). On success the id is dropped from the set; on failure it is retained
 *   for the next attempt and logged.
 *
 * Consulting the summaries guards against destroying a live project's record when an id lands in
 * the set while still listed, as a failed unlisting or a summaries write that persists but reports
 * failure leaves it. Intended to run opportunistically at activation.
 *
 * The whole read-delete-rewrite cycle is serialized with every other write to the set, so it cannot
 * interleave with a concurrent {@link recordPendingCleanup} and drop a newly recorded orphan. The
 * per-record deletions run concurrently within the cycle; the set is small and each targets a
 * distinct key.
 *
 * @returns A promise resolving to the number of orphaned records successfully deleted this pass
 *   (live ids dropped from the set without deleting their record are not counted).
 * @throws {SyntaxError} If the stored project summaries contain invalid JSON.
 * @throws {Error} If the stored project summaries were written by a newer build, or are corrupt.
 * @throws If reading the set or the summaries, or rewriting the set (`papi.storage.writeUserData`),
 *   rejects for a non-ENOENT reason. A per-record delete failure is not thrown; the id is retained
 *   instead.
 */
export function sweepPendingCleanup(token: ExecutionToken): Promise<number> {
  return enqueuePendingCleanupOp(async () => {
    const { ids, corrupt } = await readPendingCleanup(token);
    if (ids.length === 0) {
      // Nothing to sweep. If the stored value was corrupt, overwrite it with a valid empty set so
      // it self-heals; otherwise it would be re-read and re-warned about on every launch.
      if (corrupt) await papi.storage.writeUserData(token, PENDING_CLEANUP_KEY, JSON.stringify([]));
      return 0;
    }
    // Read the summaries directly rather than on the index queue: this snapshot is consulted only
    // to protect live projects from deletion, and both directions of a stale read are safe. An id
    // is recorded only after its listing or unlisting has settled, so a read made after the set
    // cannot miss a listed one, and a read that still shows a since-deleted project only makes the
    // sweep conservatively skip a deletion. A stale snapshot can never make the sweep delete a
    // record it should keep, so serializing this read would add contention for no benefit.
    const indexed = new Set((await projectSummaries(token).list()).map(({ id }) => id));
    // For each id, decide whether to keep it in the set and whether its record was cleaned.
    const outcomes = await Promise.all(
      ids.map(async (id) => {
        if (indexed.has(id)) {
          // Live project: never delete its record. Drop it from the set as a non-orphan.
          logger.warn(
            `Interlinearizer: project ${id} is still listed; dropping it from pending cleanup and keeping its record`,
          );
          return { keep: false, cleaned: false };
        }
        try {
          await papi.storage.deleteUserData(token, projectKey(id));
          return { keep: false, cleaned: true };
        } catch (e) {
          if (isNotFound(e)) return { keep: false, cleaned: true };
          logger.error(`Interlinearizer: cleanup of orphaned project ${id} failed again:`, e);
          return { keep: true, cleaned: false };
        }
      }),
    );
    const remaining = ids.filter((_id, i) => outcomes[i].keep);
    if (remaining.length !== ids.length) {
      await papi.storage.writeUserData(token, PENDING_CLEANUP_KEY, JSON.stringify(remaining));
    }
    return outcomes.filter((o) => o.cleaned).length;
  });
}

/**
 * Creates a new interlinearizer project with empty analysis data and writes it to extension
 * storage, listing its summary after every other project's. `createdAt` and `updatedAt` are set to
 * the same creation timestamp.
 *
 * @param token - The execution token for storage access.
 * @param sourceProjectId - The Platform.Bible project ID of the source text.
 * @param analysisLanguages - BCP 47 tags for languages used in glosses and annotations. Required
 *   and must contain at least one entry.
 * @param targetProjectId - Optional Platform.Bible project ID of the target text. When provided,
 *   the project is created as a bilateral alignment project and `links` is initialized to `[]`;
 *   when omitted the project is analysis-only and `links` is left undefined.
 * @param name - Optional user-facing name for the project.
 * @param description - Optional user-facing description for the project.
 * @throws {SyntaxError} If the stored project summaries contain invalid JSON.
 * @throws {Error} If the stored project summaries were written by a newer build, or are corrupt.
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason when reading the
 *   summaries.
 * @throws If the project or summaries `papi.storage.writeUserData` rejects. On a summaries failure
 *   the original error is rethrown after best-effort rollback; a failed rollback does not throw —
 *   the orphaned record is instead recorded for a later {@link sweepPendingCleanup} (and a failure
 *   to even record it is logged and swallowed).
 */
export async function createProject(
  token: ExecutionToken,
  sourceProjectId: string,
  analysisLanguages: string[],
  targetProjectId?: string,
  name?: string,
  description?: string,
): Promise<InterlinearProject> {
  const project = buildNewProject(
    sourceProjectId,
    analysisLanguages,
    targetProjectId,
    name,
    description,
    emptyAnalysis(),
  );
  await persistNewProject(token, project);
  return project;
}

/**
 * Creates a new interlinearizer project holding a copy of the source project's stored draft: its
 * analysis and its custom segment boundaries. The project's configuration comes from the arguments,
 * as in {@link createProject}, since the stored draft may not yet carry the analysis languages the
 * WebView seeded in memory.
 *
 * The caller must first have written the draft it means to save; whatever the draft holds when its
 * queued read runs is what the project receives. A book whose stored draft analysis cannot be read
 * is left out with its boundaries rather than copied as empty, and named in the result: a new
 * project has no analysis of its own to lose, so the rest of the draft can still be saved. Once the
 * project is created, the stored draft is marked clean unless a book was left out or a draft write
 * was sent after it was read.
 *
 * @param token - The execution token for storage access.
 * @param sourceProjectId - The Platform.Bible project ID whose draft to copy.
 * @param analysisLanguages - BCP 47 tags for the project's analysis languages. Required and must
 *   contain at least one entry.
 * @param targetProjectId - Optional Platform.Bible project ID of the target text, as in
 *   {@link createProject}.
 * @param name - Optional user-facing name for the project.
 * @param description - Optional user-facing description for the project.
 * @throws {SyntaxError} If the draft's or the stored project summaries' value contains invalid
 *   JSON.
 * @throws {Error} If the stored draft or the stored project summaries were written by a newer
 *   build, or the summaries are corrupt.
 * @throws {Error} If the stored draft itself is unreadable; no project is created.
 * @throws If a storage read or write rejects as in {@link createProject}.
 */
export async function saveDraftAsNewProject(
  token: ExecutionToken,
  sourceProjectId: string,
  analysisLanguages: string[],
  targetProjectId?: string,
  name?: string,
  description?: string,
): Promise<NewProjectFromDraft> {
  const { draft, unreadableBooks, writesBefore } = await readDraftForCopy(token, sourceProjectId);
  const { analysis } = draft;
  const segmentation = unreadableBooks.reduce(
    (delta, bookCode) => removeBookFromSegmentation(delta, bookCode),
    draft.segmentation,
  );
  const project = buildNewProject(
    sourceProjectId,
    analysisLanguages,
    targetProjectId,
    name,
    description,
    analysis,
    segmentation,
  );
  await persistNewProject(token, project);
  if (unreadableBooks.length === 0)
    await markCopiedDraftClean(token, sourceProjectId, writesBefore);
  return { project, omittedBooks: unreadableBooks };
}

/** Builds a new project record, with a fresh id and both times set to now. */
function buildNewProject(
  sourceProjectId: string,
  analysisLanguages: string[],
  targetProjectId: string | undefined,
  name: string | undefined,
  description: string | undefined,
  analysis: TextAnalysis,
  segmentation?: SegmentationDelta,
): InterlinearProject {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    modelVersion: CURRENT_MODEL_VERSION,
    createdAt: now,
    updatedAt: now,
    ...(name !== undefined && { name }),
    ...(description !== undefined && { description }),
    sourceProjectId,
    ...(targetProjectId !== undefined && { targetProjectId }),
    analysisLanguages,
    analysis,
    ...(segmentation !== undefined && { segmentation }),
    ...(targetProjectId !== undefined && { links: [] }),
  };
}

/**
 * Writes a newly built project record and lists its summary, keeping the two in step: on a failure
 * to list it the project is unlisted and its record rolled back (or, failing that, recorded for a
 * later {@link sweepPendingCleanup}) before the error is rethrown. No outcome leaves a
 * listed-but-missing project behind, and no successful return leaves a written-but-unlisted one.
 */
async function persistNewProject(
  token: ExecutionToken,
  project: InterlinearProject,
): Promise<void> {
  const { id } = project;
  const summary = storedSummaryOf(project);
  await papi.storage.writeUserData(token, projectKey(id), JSON.stringify(project));
  try {
    await enqueueIndexOp(() => projectSummaries(token).add(summary));
  } catch (indexError) {
    try {
      // A failed summaries write may still have persisted, so the record goes only once unlisted.
      await enqueueIndexOp(() => projectSummaries(token).remove(id));
      await papi.storage.deleteUserData(token, projectKey(id));
    } catch (rollbackError) {
      logger.error(`Failed to roll back project ${id} after index write failure:`, rollbackError);
      // A later sweep deletes the record once the project is unlisted; a failure to record it must
      // not mask the listing error.
      await recordPendingCleanup(token, id).catch((recordError) => {
        logger.error(`Failed to record orphaned project ${id} for cleanup:`, recordError);
      });
    }
    throw indexError;
  }
}

/**
 * Reads the summary of the single Paratext 9 import project for the given source project, or
 * `undefined` when the source has none. At most one project per source carries `pt9Import` (the
 * import replaces it in place rather than creating another), so the first match is the only match.
 *
 * @throws {SyntaxError} If the stored project summaries contain invalid JSON.
 * @throws {Error} If the stored project summaries were written by a newer build, or are corrupt.
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason.
 */
export async function getPt9ImportForSource(
  token: ExecutionToken,
  sourceProjectId: string,
): Promise<InterlinearProjectSummary | undefined> {
  const summaries = await getProjectSummariesForSource(token, sourceProjectId);
  return summaries.find((summary) => summary.pt9Import !== undefined);
}

/**
 * Persists the outcome of a Paratext 9 interlinear import: creates the source project's import
 * record, or replaces it wholesale when one exists. This is the only write path for
 * `pt9Import`-carrying projects - the public update functions reject them - and every field except
 * `id` and `createdAt` is rebuilt from the arguments on replace, so nothing from the previous
 * import survives a sync, not even in a repository already opened over it.
 *
 * @param token - The execution token for storage access.
 * @param sourceProjectId - The Platform.Bible project ID the interlinear data was imported from.
 * @param name - Fixed, already-localized project name the import stamps on every run.
 * @param description - Fixed, already-localized project description, stamped like `name`.
 * @param analysisLanguages - Resolved gloss-language tags from the conversion.
 * @param analysis - The converted analysis layer.
 * @param pt9Import - Provenance to store: per-file hashes and the import timestamp.
 * @throws {SyntaxError} If a read storage value contains invalid JSON.
 * @throws {Error} If a stored record was written by a newer build, or the stored project summaries
 *   are corrupt.
 * @throws If `papi.storage.readUserData` or `papi.storage.writeUserData` rejects for a non-ENOENT
 *   reason. On a create, a failure to list the project rolls back the record as in
 *   {@link createProject}.
 */
export async function savePt9Import(
  token: ExecutionToken,
  sourceProjectId: string,
  name: string,
  description: string,
  analysisLanguages: string[],
  analysis: TextAnalysis,
  pt9Import: NonNullable<InterlinearProject['pt9Import']>,
): Promise<InterlinearProject> {
  const buildNew = (): InterlinearProject => {
    const now = new Date().toISOString();
    return {
      id: crypto.randomUUID(),
      modelVersion: CURRENT_MODEL_VERSION,
      createdAt: now,
      updatedAt: now,
      name,
      description,
      sourceProjectId,
      analysisLanguages,
      analysis,
      pt9Import,
    };
  };

  reportAnalysisViolations(logger, analysis, `Paratext 9 import of ${sourceProjectId} on save`);

  const existing = await getPt9ImportForSource(token, sourceProjectId);
  if (existing) {
    const replaced = await enqueueProjectOp(existing.id, async () => {
      const current = await getProject(token, existing.id);
      if (!current) {
        // Listed without a record: unlisted so later syncs stop finding it.
        await enqueueIndexOp(() => projectSummaries(token).remove(existing.id));
        return undefined;
      }
      const updated: InterlinearProject = {
        ...buildNew(),
        id: current.id,
        createdAt: current.createdAt,
      };
      await papi.storage.writeUserData(token, projectKey(current.id), JSON.stringify(updated));
      importRevisions.set(current.id, (importRevisions.get(current.id) ?? 0) + 1);
      return (await refreshSummary(token, storedSummaryOf(updated))) ? updated : undefined;
    });
    if (replaced) return replaced;
    // The import is deleted, or was listed without a record.
  }

  const project = buildNew();
  await persistNewProject(token, project);
  return project;
}

/**
 * Creates an editable project from a Paratext 9 import: a new record with a fresh id and timestamps
 * carrying the import's analysis and analysis languages verbatim, the same source project, and no
 * `pt9Import` - so the copy is an ordinary editable project that never syncs. The import itself is
 * untouched.
 *
 * @param token - The execution token for storage access.
 * @param projectId - The Paratext 9 import to copy.
 * @param name - User-facing name for the copy, chosen in the copy dialog.
 * @param description - Optional user-facing description for the copy.
 * @throws {Error} If no project with the given ID exists.
 * @throws {Error} If the project is not a Paratext 9 import - only frozen imports need an editable
 *   copy; ordinary projects are already editable.
 * @throws {SyntaxError} If the project's storage value or the stored project summaries contain
 *   invalid JSON.
 * @throws {Error} If the project's record or the stored project summaries were written by a newer
 *   build, or the summaries are corrupt.
 * @throws If storage reads or writes reject for a non-ENOENT reason. On a failure to list the copy
 *   the new record rolls back as in {@link createProject}.
 */
export async function createEditableCopy(
  token: ExecutionToken,
  projectId: string,
  name: string,
  description?: string,
): Promise<InterlinearProject> {
  const source = await getProject(token, projectId);
  if (!source) throw new Error(`Project ${projectId} does not exist`);
  if (!source.pt9Import)
    throw new Error(`Project ${projectId} is not a Paratext 9 import; it is already editable`);

  const now = new Date().toISOString();
  const project: InterlinearProject = {
    id: crypto.randomUUID(),
    modelVersion: CURRENT_MODEL_VERSION,
    createdAt: now,
    updatedAt: now,
    name,
    ...(description !== undefined && { description }),
    sourceProjectId: source.sourceProjectId,
    analysisLanguages: source.analysisLanguages,
    analysis: source.analysis,
  };
  await persistNewProject(token, project);
  return project;
}

/**
 * A project as storage may actually hold it. The record type declares both times as required, which
 * a project written before it carried a modification time — or one damaged outside the extension —
 * does not satisfy; this optional view is what lets the gaps be found and filled.
 */
type StoredProject = Omit<InterlinearProject, 'createdAt' | 'updatedAt'> & {
  createdAt?: string;
  updatedAt?: string;
};

/**
 * Reads one persisted interlinearizer project, supplying the timestamps a record stored without
 * them carries no value for: a project with no modification time is dated by its creation time, the
 * closest bound storage still holds on when it was last written. A project with no creation time,
 * which only damage outside the extension produces, falls back to the read time and is logged,
 * since that date is invented rather than recovered.
 *
 * A project holding a link with no id loads with an empty analysis, and is logged.
 *
 * A record written by a newer build is refused outright, so it survives on disk in the shape that
 * build wrote.
 *
 * @returns The project record, or `undefined` if it does not exist in storage (ENOENT).
 * @throws {SyntaxError} If the project's storage value contains invalid JSON.
 * @throws {Error} If the stored record's `modelVersion` is higher than this build's.
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason.
 */
export async function getProject(
  token: ExecutionToken,
  id: string,
): Promise<InterlinearProject | undefined> {
  const raw = await readRecord(token, projectKey(id));
  return raw === undefined ? undefined : parseProject(raw, id);
}

/**
 * Parses project `id`'s stored record as {@link getProject} describes.
 *
 * @throws {SyntaxError} If `raw` is not valid JSON.
 * @throws {Error} If the stored record's `modelVersion` is higher than this build's.
 */
function parseProject(raw: string, id: string): InterlinearProject {
  const stored: StoredProject = JSON.parse(raw);
  assertSupportedModelVersion(stored, `project ${id}`);
  if (!stored.createdAt)
    logger.warn(
      `Interlinearizer: project ${id} was stored without a creation time; dating it by the read time`,
    );
  const createdAt = stored.createdAt ?? new Date().toISOString();
  const lacksLinkIds = hasLinkWithoutId(stored.analysis);
  if (lacksLinkIds)
    logger.warn(`Interlinearizer: project ${id} has links without ids; loading it empty`);
  else reportAnalysisViolations(logger, stored.analysis, `project ${id} on load`);
  return {
    ...stored,
    ...(lacksLinkIds && { analysis: emptyAnalysis() }),
    createdAt,
    updatedAt: stored.updatedAt ?? createdAt,
  };
}

/**
 * Returns the summaries of the interlinearizer projects analyzing `sourceProjectId`, in creation
 * order, without reading any project record.
 *
 * @throws {SyntaxError} If the stored project summaries contain invalid JSON.
 * @throws {Error} If the stored project summaries were written by a newer build, or are corrupt.
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason.
 */
export async function getProjectSummariesForSource(
  token: ExecutionToken,
  sourceProjectId: string,
): Promise<InterlinearProjectSummary[]> {
  return (await projectSummaries(token).listForSource(sourceProjectId)).map(toProjectSummary);
}

/**
 * Returns the summary of project `id`, without reading its record.
 *
 * @returns `undefined` when no project by that id is listed.
 * @throws {SyntaxError} If the stored project summaries contain invalid JSON.
 * @throws {Error} If the stored project summaries were written by a newer build, or are corrupt.
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason.
 */
export async function getProjectSummary(
  token: ExecutionToken,
  id: string,
): Promise<InterlinearProjectSummary | undefined> {
  const summary = (await projectSummaries(token).list()).find((listed) => listed.id === id);
  return summary && toProjectSummary(summary);
}

/**
 * Returns the summary of the interlinear project the source project's view last had active.
 *
 * @returns `undefined` when none is remembered, or when the remembered project is no longer listed
 *   for the source.
 * @throws {SyntaxError} If the stored project summaries contain invalid JSON.
 * @throws {Error} If the stored project summaries were written by a newer build, or are corrupt.
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason.
 */
export async function getRememberedActiveProject(
  token: ExecutionToken,
  sourceProjectId: string,
): Promise<InterlinearProjectSummary | undefined> {
  const id = await enqueueSerialized(activeProjectQueues, sourceProjectId, () =>
    readRecord(token, activeProjectKey(sourceProjectId)),
  );
  if (id === undefined) return undefined;
  const summaries = await getProjectSummariesForSource(token, sourceProjectId);
  return summaries.find((summary) => summary.id === id);
}

/**
 * Remembers `interlinearProjectId` as the project the source project's view has active. Forgets the
 * remembered project when `interlinearProjectId` is `undefined`. Calls for one source land in the
 * order they were made.
 *
 * @throws If `papi.storage.writeUserData` rejects, or `papi.storage.deleteUserData` rejects for any
 *   non-ENOENT reason.
 */
export function rememberActiveProject(
  token: ExecutionToken,
  sourceProjectId: string,
  interlinearProjectId: string | undefined,
): Promise<void> {
  const key = activeProjectKey(sourceProjectId);
  return enqueueSerialized(activeProjectQueues, sourceProjectId, () =>
    interlinearProjectId === undefined
      ? userDataStorage(token).delete(key)
      : papi.storage.writeUserData(token, key, interlinearProjectId),
  );
}

/**
 * Whether sessions open their interlinear projects on the C# store, as {@link setCSharpStore} last
 * stored. `true` when it never stored a choice.
 *
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason.
 */
export async function getCSharpStore(token: ExecutionToken): Promise<boolean> {
  return (await readRecord(token, C_SHARP_STORE_KEY)) !== 'false';
}

/**
 * Stores whether sessions open their interlinear projects on the C# store, so that the choice
 * outlasts a restart.
 *
 * @throws If `papi.storage.writeUserData` rejects.
 */
export function setCSharpStore(token: ExecutionToken, on: boolean): Promise<void> {
  return papi.storage.writeUserData(token, C_SHARP_STORE_KEY, String(on));
}

/**
 * Marks the project `id` as one whose analysis the C# store holds, so that no draft is later saved
 * into it. The mark outlasts a restart and turning the store off.
 *
 * @throws If `papi.storage.writeUserData` rejects.
 */
export function markStoreProject(token: ExecutionToken, id: string): Promise<void> {
  return papi.storage.writeUserData(token, storeProjectKey(id), 'true');
}

/**
 * Whether {@link markStoreProject} marked the project `id`.
 *
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason.
 */
export async function isStoreProject(token: ExecutionToken, id: string): Promise<boolean> {
  return (await readRecord(token, storeProjectKey(id))) !== undefined;
}

/**
 * Thrown where a draft would be saved into a project marked as on the C# store. The saved copy must
 * stay empty, or the project no longer opens on the store.
 */
export class StoreProjectSaveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreProjectSaveError';
  }
}

/**
 * Replaces the analysis of an existing interlinearizer project, and optionally its custom segment
 * boundaries and its configuration, in one atomic write. Refreshes `updatedAt` to the current time.
 * When given boundaries, the rest of the record comes from the project's listed summary wherever
 * the summary can stand in for the record, so the old record is not read.
 *
 * @param token - The execution token for storage access.
 * @param id - The interlinearizer project UUID to update.
 * @param analysis - The new `TextAnalysis` to persist.
 * @param segmentation - The new boundary delta to persist (`SegmentationDelta`), `null` to clear
 *   any stored boundaries, or `undefined` to leave the project's existing boundaries unchanged.
 * @param config - The new analysis languages and target to persist, a missing target clearing the
 *   binding, or `undefined` to leave the project's configuration unchanged.
 * @returns The updated project record, or `undefined` if no project with the given ID exists or it
 *   is unlisted.
 * @throws {SyntaxError} If the project's storage value contains invalid JSON.
 * @throws {Error} If the stored record was written by a newer build that restamped the summaries
 *   first, as every newer build must; nothing is written.
 * @throws {Error} If the project is a Paratext 9 import (`pt9Import` present); imports are
 *   read-only and only {@link savePt9Import} replaces their content.
 * @throws If `papi.storage.readUserData` or `papi.storage.writeUserData` rejects for a non-ENOENT
 *   reason.
 */
export async function updateAnalysis(
  token: ExecutionToken,
  id: string,
  analysis: TextAnalysis,
  segmentation?: SegmentationDelta | null,
  config?: ProjectConfig,
): Promise<InterlinearProject | undefined> {
  return enqueueProjectOp(id, async () => {
    // Without new boundaries, the record's own are kept, and only the record holds them.
    const listed =
      segmentation === undefined
        ? undefined
        : await perfTimeAsync('updateAnalysis:summary', () => recordFromSummary(token, id));
    if (listed === 'unlisted') return undefined;
    let project: Omit<InterlinearProject, 'analysis'>;
    if (listed) project = listed;
    else {
      const raw = await perfTimeAsync('updateAnalysis:read', () =>
        readRecord(token, projectKey(id)),
      );
      if (raw === undefined) return undefined;
      project = perfTime('updateAnalysis:parse', () => parseProject(raw, id));
      if (project.pt9Import) throw pt9ImportReadOnlyError(id);
    }
    if (config && changesConfig(project, config)) await detachSummary(token, id);
    const updated: InterlinearProject = {
      ...project,
      modelVersion: CURRENT_MODEL_VERSION,
      analysis,
      updatedAt: new Date().toISOString(),
    };
    // eslint-disable-next-line no-null/no-null -- null is the explicit "clear stored boundaries" sentinel
    if (segmentation === null) delete updated.segmentation;
    else if (segmentation !== undefined) updated.segmentation = segmentation;
    if (config) {
      updated.analysisLanguages = config.analysisLanguages;
      if (config.targetProjectId === undefined) delete updated.targetProjectId;
      else updated.targetProjectId = config.targetProjectId;
    }
    await perfTimeAsync('updateAnalysis:write', () =>
      papi.storage.writeUserData(token, projectKey(id), JSON.stringify(updated)),
    );
    const summary = perfTime('updateAnalysis:summary', () => storedSummaryOf(updated));
    return (await refreshSummary(token, summary)) ? updated : undefined;
  });
}

/**
 * Project `id`'s record less its analysis and boundaries, rebuilt from its listed summary so the
 * record need not be read and parsed. The summary stands in for the record only when it notes what
 * the record holds under `links` and the record holds none.
 *
 * Summaries written by a newer build are not read. A record written by a newer build is rebuilt
 * here only when that build did not first restamp the summaries. A newer build must therefore
 * restamp them before writing a record that this build cannot rebuild.
 *
 * @returns `'unlisted'` when no summary lists the project, or `undefined` when its summary cannot
 *   stand in for the record or the summaries cannot be read.
 * @throws {Error} If the project is a Paratext 9 import, as in {@link updateAnalysis}.
 */
async function recordFromSummary(
  token: ExecutionToken,
  id: string,
): Promise<Omit<InterlinearProject, 'analysis' | 'segmentation'> | 'unlisted' | undefined> {
  let summary: StoredProjectSummary | undefined;
  try {
    summary = (await projectSummaries(token).list()).find((listed) => listed.id === id);
  } catch {
    // Reading the record instead keeps a save working while the summaries are damaged.
    return undefined;
  }
  if (!summary) return 'unlisted';
  if (summary.pt9Import) throw pt9ImportReadOnlyError(id);
  const { alignmentLinks } = summary;
  if (alignmentLinks === undefined || alignmentLinks === 'present') return undefined;
  const rebuilt: RebuiltRecord = {
    id,
    modelVersion: CURRENT_MODEL_VERSION,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    name: summary.name,
    description: summary.description,
    sourceProjectId: summary.sourceProjectId,
    targetProjectId: summary.targetProjectId,
    analysisLanguages: summary.analysisLanguages,
    links: alignmentLinks === 'empty' ? [] : undefined,
    // An import was refused above.
    pt9Import: undefined,
  };
  return withoutUnsetFields(rebuilt);
}

/**
 * Every field of a project record but its analysis and boundaries, each one required and an unset
 * one `undefined`. A field added to {@link InterlinearProject} must then be set wherever a record is
 * rebuilt, rather than being dropped from the record on every save.
 */
type RebuiltRecord = {
  [K in Exclude<keyof InterlinearProject, 'analysis' | 'segmentation'>]: InterlinearProject[K];
};

/** A copy of `record` without its `undefined` fields, so it holds only the fields it sets. */
function withoutUnsetFields<T extends object>(record: T): T {
  const copy = { ...record };
  Object.entries(copy).forEach(([key, value]) => {
    if (value === undefined) Reflect.deleteProperty(copy, key);
  });
  return copy;
}

/**
 * Copies the source project's stored draft into an existing interlinearizer project: the draft's
 * analysis replaces the project's, and the draft's custom segment boundaries replace the project's,
 * cleared when the draft has none. Refreshes `updatedAt` to the current time. The project's name
 * and description are untouched.
 *
 * The project's configuration changes only when `config` is given and the draft has analysis
 * languages. The project then takes the draft's languages with the given target, so they match the
 * glosses it receives.
 *
 * The caller must first have written the draft it means to save; whatever the draft holds when its
 * queued read runs is what the project receives. The copy is refused while any book's stored draft
 * analysis cannot be read, because the draft would replace the project's analysis for that book
 * with nothing. Once the project is written, the stored draft is marked clean unless a draft write
 * was sent after it was read.
 *
 * @param token - The execution token for storage access.
 * @param sourceProjectId - The Platform.Bible project ID whose draft to copy.
 * @param id - The interlinearizer project UUID to save into.
 * @param config - The target to persist alongside, a missing target clearing the binding.
 * @returns The saved project, or `undefined` if no project with the given ID exists or it is
 *   unlisted.
 * @throws {StoreProjectSaveError} If {@link markStoreProject} marked the project; nothing is
 *   written.
 * @throws {UnreadableBooksError} If any book's stored draft analysis cannot be read; nothing is
 *   written.
 * @throws {SyntaxError} If the draft's or the project's storage value contains invalid JSON.
 * @throws {Error} If the stored draft was written by a newer build, or the project's record is
 *   refused as in {@link updateAnalysis}; nothing is written.
 * @throws {Error} If the stored draft itself is unreadable; nothing is written.
 * @throws {Error} If the project is a Paratext 9 import, as in {@link updateAnalysis}.
 * @throws If a storage read or write rejects as in {@link updateAnalysis}.
 */
export async function saveDraftToProject(
  token: ExecutionToken,
  sourceProjectId: string,
  id: string,
  config?: Pick<ProjectConfig, 'targetProjectId'>,
): Promise<InterlinearProject | undefined> {
  const { draft, unreadableBooks, writesBefore } = await readDraftForCopy(token, sourceProjectId);
  if (await isStoreProject(token, id))
    throw new StoreProjectSaveError(
      `Interlinearizer: ${id} is on the C# store, so the draft of ${sourceProjectId} was not saved to it`,
    );
  if (unreadableBooks.length > 0)
    throw new UnreadableBooksError(
      `Interlinearizer: the draft of ${sourceProjectId} could not be read for ${unreadableBooks.join(', ')}, so it was not saved to project ${id}`,
      unreadableBooks,
    );
  const project = await updateAnalysis(
    token,
    id,
    draft.analysis,
    // eslint-disable-next-line no-null/no-null -- null clears the project's stored boundaries
    draft.segmentation ?? null,
    // A draft never written has no languages, and a project needs at least one.
    config && draft.analysisLanguages.length > 0
      ? { analysisLanguages: draft.analysisLanguages, targetProjectId: config.targetProjectId }
      : undefined,
  );
  if (project) await markCopiedDraftClean(token, sourceProjectId, writesBefore);
  return project;
}

/**
 * Updates the metadata of an existing interlinearizer project. Refreshes `updatedAt` to the current
 * time.
 *
 * @param token - The execution token for storage access.
 * @param id - The interlinearizer project UUID to update.
 * @param name - New user-facing name, or `undefined` to clear it.
 * @param description - New user-facing description, or `undefined` to clear it.
 * @param targetProjectId - New target-project ID. `undefined` removes the target binding (the
 *   project becomes analysis-only); a string overwrites the existing value.
 * @returns The updated project record, or `undefined` if no project with the given ID exists or it
 *   is unlisted.
 * @throws {SyntaxError} If the project's storage value contains invalid JSON.
 * @throws {Error} If the stored record was written by a newer build; nothing is written.
 * @throws {Error} If the project is a Paratext 9 import (`pt9Import` present); imports are
 *   read-only, their name and description included - the import stamps fixed values.
 * @throws If a storage read or write rejects for a reason other than a missing file.
 */
export async function updateProjectMetadata(
  token: ExecutionToken,
  id: string,
  name: string | undefined,
  description: string | undefined,
  targetProjectId?: string,
): Promise<InterlinearProject | undefined> {
  return rewriteProject(token, id, (updated) => {
    if (name === undefined) {
      delete updated.name;
    } else {
      updated.name = name;
    }
    if (description === undefined) {
      delete updated.description;
    } else {
      updated.description = description;
    }
    if (targetProjectId === undefined) {
      delete updated.targetProjectId;
    } else {
      updated.targetProjectId = targetProjectId;
    }
  });
}

/**
 * Gives an existing interlinearizer project `analysisLanguages`, leaving its other fields alone.
 * Refreshes `updatedAt` to the current time.
 *
 * @returns The updated project record, or `undefined` if no project with the given ID exists or it
 *   is unlisted.
 * @throws {SyntaxError} If the project's storage value contains invalid JSON.
 * @throws {Error} If the stored record was written by a newer build; nothing is written.
 * @throws {Error} If the project is a Paratext 9 import (`pt9Import` present), because imports are
 *   read-only.
 * @throws If a storage read or write rejects for a reason other than a missing file.
 */
export async function updateAnalysisLanguages(
  token: ExecutionToken,
  id: string,
  analysisLanguages: string[],
): Promise<InterlinearProject | undefined> {
  return rewriteProject(token, id, (updated) => {
    updated.analysisLanguages = analysisLanguages;
  });
}

/**
 * Applies `change` in place to a restamped copy of a listed project's record, then writes the copy
 * and refreshes the project's summary. Answers `undefined` when the project is missing or
 * unlisted.
 *
 * @throws {Error} If the project is a Paratext 9 import, because imports are read-only.
 * @throws Whatever {@link getProject} or a storage write throws.
 */
async function rewriteProject(
  token: ExecutionToken,
  id: string,
  change: (updated: InterlinearProject) => void,
): Promise<InterlinearProject | undefined> {
  return enqueueProjectOp(id, async () => {
    const project = await getProject(token, id);
    if (!project) return undefined;
    if (project.pt9Import) throw pt9ImportReadOnlyError(id);
    const updated: InterlinearProject = {
      ...project,
      modelVersion: CURRENT_MODEL_VERSION,
      updatedAt: new Date().toISOString(),
    };
    change(updated);
    await detachSummary(token, id);
    await papi.storage.writeUserData(token, projectKey(id), JSON.stringify(updated));
    return (await refreshSummary(token, storedSummaryOf(updated))) ? updated : undefined;
  });
}

/**
 * Unlists the project with the given ID and deletes its record. No-ops silently if the project does
 * not exist. The deletion is committed once the project is unlisted: a record that then fails to
 * delete is logged and left to a later {@link sweepPendingCleanup}, not reported. A repository
 * already opened over a deleted Paratext 9 import stops answering from what it kept.
 *
 * @throws {SyntaxError} If the stored project summaries contain invalid JSON.
 * @throws {Error} If the stored project summaries were written by a newer build, or are corrupt.
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason when reading the
 *   summaries.
 * @throws If `papi.storage.writeUserData` rejects when updating the summaries; the record is kept
 *   for a later {@link sweepPendingCleanup}, which deletes it only once it is unlisted.
 */
export async function deleteProject(token: ExecutionToken, id: string): Promise<void> {
  const recordForCleanup = () =>
    recordPendingCleanup(token, id).catch((recordError) => {
      logger.error(`Failed to record undeleted project ${id} for cleanup:`, recordError);
    });
  await enqueueProjectOp(id, async () => {
    try {
      await enqueueIndexOp(() => projectSummaries(token).remove(id));
    } catch (e) {
      // A failed summaries write may still have persisted, leaving the record unlisted.
      await recordForCleanup();
      throw e;
    }
    try {
      await papi.storage.deleteUserData(token, projectKey(id));
    } catch (e) {
      if (!isNotFound(e)) {
        logger.error(`Failed to delete the record of unlisted project ${id}:`, e);
        await recordForCleanup();
      }
    }
    // Bumped after the deletion settles, so a repository drops whatever it read meanwhile.
    importRevisions.set(id, (importRevisions.get(id) ?? 0) + 1);
  });
}

/**
 * Whether a draft is stored for the source project. Unlike reading the draft, never synthesizes an
 * empty draft, so a caller can tell a never-opened source from an opened-but-unedited one.
 */
export async function hasDraft(token: ExecutionToken, sourceProjectId: string): Promise<boolean> {
  return enqueueSerialized(draftQueues, sourceProjectId, async () => {
    try {
      await papi.storage.readUserData(token, draftKey(sourceProjectId));
      return true;
    } catch (e) {
      if (isNotFound(e)) return false;
      throw e;
    }
  });
}

/**
 * Reads the stored draft for copying into a project, in turn with the source's draft writes. When
 * the source's draft repository keeps a draft it vouches for as stored, that draft is taken instead
 * of reading storage again. It is shared with the repository, so the caller must not change it.
 *
 * @returns The export, with the number of draft writes sent for the source before this read was
 *   queued.
 * @throws As {@link DraftRepository.exportForCopy} does.
 */
function readDraftForCopy(
  token: ExecutionToken,
  sourceProjectId: string,
): Promise<DraftExport & { writesBefore: number }> {
  // Counted when the read is queued: every write sent before it is queued ahead of it.
  const writesBefore = draftWriteCounts.get(sourceProjectId) ?? 0;
  return enqueueSerialized(draftQueues, sourceProjectId, async () => {
    const repository = draftRepositoryFor(token, sourceProjectId);
    const exported = repository.keptForCopy() ?? (await repository.exportForCopy());
    return { ...exported, writesBefore };
  });
}

/**
 * Marks the stored draft clean now that a copy of it has landed in a project, unless a draft write
 * was sent after the copy read it. A failure is logged rather than thrown: the project holds the
 * copy either way, and the draft only reopens marked unsaved.
 */
async function markCopiedDraftClean(
  token: ExecutionToken,
  sourceProjectId: string,
  writesBefore: number,
): Promise<void> {
  try {
    await enqueueSerialized(draftQueues, sourceProjectId, async () => {
      if ((draftWriteCounts.get(sourceProjectId) ?? 0) !== writesBefore) return;
      await draftRepositoryFor(token, sourceProjectId).markClean();
    });
  } catch (e) {
    logger.warn(
      `Interlinearizer: could not mark the draft of ${sourceProjectId} clean after saving it:`,
      e,
    );
  }
}

/**
 * Starts the source project's draft over as `draft`, as {@link DraftRepository.startOver} does.
 * Stored analysis that could not be read is discarded, so those books are written or wiped like any
 * other. Waits for every draft call already made for that source.
 *
 * @throws {Error} If the stored draft was written by a newer build; nothing is written.
 * @throws If `papi.storage.readUserData` rejects for any non-ENOENT reason; nothing is written.
 * @throws If `papi.storage.writeUserData` rejects.
 */
export function startDraftOver(
  token: ExecutionToken,
  sourceProjectId: string,
  draft: DraftProject,
): Promise<void> {
  return countedDraftCall(token, sourceProjectId, (repository) => repository.startOver(draft));
}

/** Runs `call` on the source project's draft repository once its earlier draft calls settle. */
function queuedDraftCall<T>(
  token: ExecutionToken,
  sourceProjectId: string,
  call: (repository: DraftRepository) => Promise<T>,
): Promise<T> {
  return enqueueSerialized(draftQueues, sourceProjectId, () =>
    call(draftRepositoryFor(token, sourceProjectId)),
  );
}

/**
 * Runs a draft write once the source's earlier draft calls settle. The write is counted when
 * queued, so that a copy can tell that a write was sent after the copy read the draft.
 */
function countedDraftCall<T>(
  token: ExecutionToken,
  sourceProjectId: string,
  call: (repository: DraftRepository) => Promise<T>,
): Promise<T> {
  draftWriteCounts.set(sourceProjectId, (draftWriteCounts.get(sourceProjectId) ?? 0) + 1);
  return queuedDraftCall(token, sourceProjectId, call);
}

/**
 * The source project's draft repository. Calls on it wait for every draft call already made for
 * that source, through any handle, so calls never overlap.
 */
export function openDraftRepository(
  token: ExecutionToken,
  sourceProjectId: string,
): DraftAnalysisRepository {
  const queued = <T>(call: (repository: DraftRepository) => Promise<T>) =>
    queuedDraftCall(token, sourceProjectId, call);
  const counted = <T>(call: (repository: DraftRepository) => Promise<T>) =>
    countedDraftCall(token, sourceProjectId, call);
  return {
    capabilities: { readOnly: false },
    keepsDraft: true,
    exportAll: () => queued((repository) => repository.exportAll()),
    exportForCopy: () => queued((repository) => repository.exportForCopy()),
    markClean: () => queued((repository) => repository.markClean()),
    apply: (changes, options) => counted((repository) => repository.apply(changes, options)),
    getWholeDraft: () => queued((repository) => repository.getWholeDraft()),
    getScope: () => queued((repository) => repository.getScope()),
    getState: () => queued((repository) => repository.getState()),
    getDraftState: () => queued((repository) => repository.getDraftState()),
    getTokenAnalyses: (ids) => queued((repository) => repository.getTokenAnalyses(ids)),
    getPhraseAnalyses: (ids) => queued((repository) => repository.getPhraseAnalyses(ids)),
    getSegmentAnalyses: (ids) => queued((repository) => repository.getSegmentAnalyses(ids)),
    getPhraseAnalysisLinks: (ids) => queued((repository) => repository.getPhraseAnalysisLinks(ids)),
    findLinksByToken: (tokenRefs) => queued((repository) => repository.findLinksByToken(tokenRefs)),
    findLinksBySegment: (segmentIds) =>
      queued((repository) => repository.findLinksBySegment(segmentIds)),
    findLinksToAnalyses: (analysisIds, statuses) =>
      queued((repository) => repository.findLinksToAnalyses(analysisIds, statuses)),
    findLinksInBooks: (bookCodes, statuses) =>
      queued((repository) => repository.findLinksInBooks(bookCodes, statuses)),
    findLinkedBooks: () => queued((repository) => repository.findLinkedBooks()),
    findUnlinkedPayloads: () => queued((repository) => repository.findUnlinkedPayloads()),
    findTokenAnalysesByForm: (normalizedForms) =>
      queued((repository) => repository.findTokenAnalysesByForm(normalizedForms)),
    findPhraseAnalysesByForm: (normalizedForms) =>
      queued((repository) => repository.findPhraseAnalysesByForm(normalizedForms)),
    countApprovals: (analysisIds) => queued((repository) => repository.countApprovals(analysisIds)),
    findApprovalsByForm: (normalizedForms) =>
      queued((repository) => repository.findApprovalsByForm(normalizedForms)),
    summarizeTokenAnalyses: () => queued((repository) => repository.summarizeTokenAnalyses()),
    countTextByTag: () => queued((repository) => repository.countTextByTag()),
    findPayloadsWithTextIn: (tag) => queued((repository) => repository.findPayloadsWithTextIn(tag)),
    checkIndexes: () => queued((repository) => repository.checkIndexes()),
  };
}

/**
 * Releases the source project's draft repository once the draft calls already made for that source
 * settle. The next call gets a new one, which knows nothing of what the released one loaded or
 * saved.
 */
export function releaseDraftRepository(sourceProjectId: string): Promise<void> {
  return enqueueSerialized(draftQueues, sourceProjectId, async () => {
    draftRepositories.delete(sourceProjectId);
  });
}

/** A read-only repository over the Paratext 9 import `interlinearProjectId`. */
export function openPt9ImportRepository(
  token: ExecutionToken,
  interlinearProjectId: string,
): DraftAnalysisRepository {
  return new Pt9ImportRepository(
    interlinearProjectId,
    () => getProject(token, interlinearProjectId),
    () => importRevisions.get(interlinearProjectId) ?? 0,
  );
}

/**
 * Resets module-level queue state between tests. Jest's `resetMocks` resets mock implementations
 * but does not re-execute modules, so the serialization queues would otherwise persist across tests
 * and allow promise chains from one test to bleed into the next.
 */
export function resetQueuesForTesting(): void {
  indexQueue = Promise.resolve();
  pendingCleanupQueue = Promise.resolve();
  projectQueues.clear();
  draftQueues.clear();
  activeProjectQueues.clear();
  draftRepositories.clear();
  draftWriteCounts.clear();
  importRevisions.clear();
}
