import { createHash } from 'crypto';
import type {
  DraftProject,
  InterlinearProject,
  ProjectConfig,
  TextAnalysis,
} from 'interlinearizer';
import type {
  AnalysisRepository,
  ChangeSet,
  RecordUpdate,
  ScopeRecord,
} from '../types/analysis-repository';
import type { InterlinearProjectSummary } from '../types/interlinear-project-summary';
import { deepEqual } from '../utils/analysis-identity';
import { isEmptyDraft } from '../utils/empty-draft';
import { isEmptyDelta } from '../utils/segmentation';
import { type CommandSender, CSharpRepository, openHostProject } from './csharpRepository';

/** What {@link copyAnalysisInto} copies: an analysis and the fields of a scope that go with it. */
export type CopiedAnalysis = Pick<
  DraftProject,
  'analysis' | 'analysisLanguages' | 'targetProjectId' | 'segmentation'
>;

/**
 * `analysis` with a fresh id for every record and morpheme, each link naming its analysis by the
 * analysis's fresh id. A link to an analysis that `analysis` lacks keeps the id it names. `mint` is
 * given the id that it replaces, or `<fresh record id>/<morpheme id>` for a morpheme.
 */
export function withFreshIds(
  analysis: TextAnalysis,
  mint: (id: string) => string = () => crypto.randomUUID(),
): TextAnalysis {
  const fresh = new Map<string, string>();
  const payloads = <T extends { id: string }>(records: readonly T[]): T[] =>
    records.map((record) => {
      const id = mint(record.id);
      fresh.set(record.id, id);
      return { ...record, id };
    });
  const links = <T extends { id: string; analysisId: string }>(records: readonly T[]): T[] =>
    records.map((record) => ({
      ...record,
      id: mint(record.id),
      analysisId: fresh.get(record.analysisId) ?? record.analysisId,
    }));
  const tokenAnalyses = payloads(analysis.tokenAnalyses).map((record) =>
    record.morphemes
      ? {
          ...record,
          morphemes: record.morphemes.map((morpheme) => ({
            ...morpheme,
            id: mint(`${record.id}/${morpheme.id}`),
          })),
        }
      : record,
  );
  const phraseAnalyses = payloads(analysis.phraseAnalyses);
  const segmentAnalyses = payloads(analysis.segmentAnalyses);
  return {
    tokenAnalyses,
    phraseAnalyses,
    segmentAnalyses,
    tokenAnalysisLinks: links(analysis.tokenAnalysisLinks),
    phraseAnalysisLinks: links(analysis.phraseAnalysisLinks),
    segmentAnalysisLinks: links(analysis.segmentAnalysisLinks),
  };
}

const RECORD_KINDS = [
  'tokenAnalyses',
  'phraseAnalyses',
  'segmentAnalyses',
  'tokenAnalysisLinks',
  'phraseAnalysisLinks',
  'segmentAnalysisLinks',
] as const satisfies readonly (keyof TextAnalysis)[];

/** `draft`'s scope, and its scope as taking `copied`'s languages, target project and boundaries. */
function scopesFor(
  draft: DraftProject,
  { analysisLanguages, targetProjectId, segmentation }: CopiedAnalysis,
): { before: ScopeRecord; after: ScopeRecord } {
  const kept = {
    sourceProjectId: draft.sourceProjectId,
    modelVersion: draft.modelVersion,
    ...(draft.suggestedDescription !== undefined && {
      suggestedDescription: draft.suggestedDescription,
    }),
  };
  return {
    before: {
      ...kept,
      analysisLanguages: draft.analysisLanguages,
      ...(draft.targetProjectId !== undefined && { targetProjectId: draft.targetProjectId }),
      ...(draft.segmentation !== undefined && { segmentation: draft.segmentation }),
    },
    after: {
      ...kept,
      analysisLanguages,
      ...(targetProjectId !== undefined && { targetProjectId }),
      ...(segmentation !== undefined && { segmentation }),
    },
  };
}

/**
 * The most records that one apply of a move or copy writes, few enough that the apply finishes well
 * within PAPI's 30 s request timeout. The host takes under half a millisecond a record, however
 * large the record.
 */
export const APPLY_CHUNK_RECORDS = 10000;

/**
 * The id that the record or morpheme `id` takes in the project `projectId` when moved or copied to
 * the C# store: a GUID that depends only on the two, so that a move or copy that resumes recognizes
 * what it already wrote.
 */
export function movedId(projectId: string, id: string): string {
  const hex = createHash('sha256').update(`${projectId}/${id}`).digest('hex');
  const variant = ((parseInt(hex[16], 16) % 4) + 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A change set of one apply, and how many records it writes. */
type Chunk = { changes: ChangeSet; count: number };

/** `records` as the `part` of `kind` in change sets of at most {@link APPLY_CHUNK_RECORDS} records. */
function chunked(
  intent: string,
  kind: (typeof RECORD_KINDS)[number],
  part: 'creates' | 'updates' | 'deletes',
  records: readonly unknown[],
): Chunk[] {
  return Array.from({ length: Math.ceil(records.length / APPLY_CHUNK_RECORDS) }, (_, index) => {
    const slice = records.slice(index * APPLY_CHUNK_RECORDS, (index + 1) * APPLY_CHUNK_RECORDS);
    const changes: ChangeSet = { intent };
    // Each kind's records share its type; the union of kinds does not narrow per key.
    Object.assign(changes, { [kind]: { creates: [], updates: [], deletes: [], [part]: slice } });
    return { changes, count: slice.length };
  });
}

/**
 * Applies `chunks` to `target` one at a time, so that each finishes within the request timeout.
 * Passes each chunk's count to `onApplied` once that chunk is applied.
 */
function applyInTurn(
  target: AnalysisRepository,
  chunks: readonly Chunk[],
  onApplied: (count: number) => void = () => {},
): Promise<void> {
  return chunks.reduce<Promise<void>>(
    (previous, { changes, count }) =>
      previous.then(() => target.apply(changes)).then(() => onApplied(count)),
    Promise.resolve(),
  );
}

/** Whether two records hold the same content, their timestamps aside. */
function sameContent<T extends { createdAt: string; updatedAt: string }>(a: T, b: T): boolean {
  const unstamped = (record: T) => ({ ...record, createdAt: undefined, updatedAt: undefined });
  return deepEqual(unstamped(a), unstamped(b));
}

/**
 * Makes `target` store `copied`'s analysis, languages, target project and boundaries, keeping its
 * suggested description, each record and morpheme under the id that `mint` gives for its own.
 * Writes only the records that differ, timestamps aside, in applies of at most
 * {@link APPLY_CHUNK_RECORDS} records, so a copy that failed partway resumes when run again.
 *
 * @throws Whatever reading `target` or applying to it throws; the applies that finished before stay
 *   applied.
 */
export async function copyAnalysisInto(
  target: AnalysisRepository,
  copied: CopiedAnalysis,
  mint: (id: string) => string,
): Promise<void> {
  const { draft } = await target.exportAll();
  const copy = withFreshIds(copied.analysis, mint);
  const intent = 'copyProject';
  const kinds = RECORD_KINDS.map((kind) => {
    const stored = new Map<string, TextAnalysis[typeof kind][number]>(
      draft.analysis[kind].map((record) => [record.id, record]),
    );
    const kept = new Set(copy[kind].map((record) => record.id));
    const creates: TextAnalysis[typeof kind][number][] = [];
    const updates: RecordUpdate<TextAnalysis[typeof kind][number]>[] = [];
    copy[kind].forEach((record) => {
      const before = stored.get(record.id);
      if (!before) creates.push(record);
      else if (!sameContent(before, record)) updates.push({ before, after: record });
    });
    const deletes = draft.analysis[kind].filter((record) => !kept.has(record.id));
    return { kind, creates, updates, deletes };
  });
  await target.apply({ intent, scope: scopesFor(draft, copied) });
  const isLink = ({ kind }: (typeof kinds)[number]) => kind.endsWith('Links');
  const deletesOf = ({ kind, deletes }: (typeof kinds)[number]) =>
    chunked(intent, kind, 'deletes', deletes);
  // Links are deleted before analyses, so that no apply deletes a link that an analysis's delete
  // already took. Analyses are deleted after the updates, so that their deletes take no link that
  // an update moves off them.
  await applyInTurn(target, [
    ...kinds.filter(isLink).flatMap(deletesOf),
    ...kinds.flatMap(({ kind, creates, updates }) => [
      ...chunked(intent, kind, 'creates', creates),
      ...chunked(intent, kind, 'updates', updates),
    ]),
    ...kinds.filter((entry) => !isLink(entry)).flatMap(deletesOf),
  ]);
}

/**
 * Moves `project`'s analysis into `target` under ids from {@link movedId}, creating only the records
 * that `target` lacks, in applies of at most {@link APPLY_CHUNK_RECORDS} records. The target's scope
 * first takes `project`'s analysis languages, target project and boundaries. Reports to
 * `onProgress` how many of the project's records `target` holds, before the first apply of records
 * and after each one.
 *
 * @throws If `target` holds a record or boundaries that differ from what the move creates,
 *   timestamps aside, because they may be work that `project` lacks; nothing is applied. Also
 *   whatever reading `target` or applying to it throws; the applies that finished before stay
 *   applied.
 */
async function moveAnalysisInto(
  target: AnalysisRepository,
  project: InterlinearProject,
  onProgress: MoveProgressListener,
): Promise<void> {
  const { draft } = await target.exportAll();
  const moved = withFreshIds(project.analysis, (id) => movedId(project.id, id));
  const conflict = new Error(
    `Interlinearizer: ${project.id} holds analysis both on the C# store and in its saved project`,
  );
  // A move that resumes finds the boundaries that its first apply gave the target.
  if (!isEmptyDelta(draft.segmentation) && !deepEqual(draft.segmentation, project.segmentation))
    throw conflict;
  const pending = RECORD_KINDS.map((kind) => {
    const movedById = new Map<string, TextAnalysis[typeof kind][number]>(
      moved[kind].map((record) => [record.id, record]),
    );
    if (
      draft.analysis[kind].some((record) => {
        const expected = movedById.get(record.id);
        return !expected || !sameContent(expected, record);
      })
    )
      throw conflict;
    const stored = new Set(draft.analysis[kind].map((record) => record.id));
    return [kind, moved[kind].filter((record) => !stored.has(record.id))] as const;
  });
  const intent = 'moveSavedProject';
  await target.apply({ intent, scope: scopesFor(draft, project) });
  const chunks = pending.flatMap(([kind, records]) => chunked(intent, kind, 'creates', records));
  const total = RECORD_KINDS.reduce((sum, kind) => sum + moved[kind].length, 0);
  let held = total - chunks.reduce((sum, { count }) => sum + count, 0);
  onProgress({ moved: held, total });
  await applyInTurn(target, chunks, (count) => {
    held += count;
    onProgress({ moved: held, total });
  });
}

/** How far a move of a saved project to the C# store has got, in records. */
export interface MoveProgress {
  /** How many of the project's records the C# store holds. */
  moved: number;
  /** How many records the project holds. */
  total: number;
}

/** Hears a move's {@link MoveProgress}. */
export type MoveProgressListener = (progress: MoveProgress) => void;

/** The projects that `papi.storage` saves, as the C# store's projects need them. */
export interface SavedProjects {
  /** The saved project `id`, or `undefined` when none is saved under it. */
  getProject(id: string): Promise<InterlinearProject | undefined>;
  /**
   * Empties the analysis and boundaries of the saved project `id`, giving it `config` when given.
   * Resolves the project as written, or `undefined`, writing nothing, when no project is saved
   * under `id`.
   */
  clearAnalysis(id: string, config?: ProjectConfig): Promise<InterlinearProject | undefined>;
  /**
   * Sets the analysis languages of the saved project `id` to `analysisLanguages`. Never rejects; a
   * failed write is logged.
   */
  setAnalysisLanguages(id: string, analysisLanguages: string[]): Promise<void>;
}

/**
 * A repository over the interlinear project that `summary` describes, on the C# host. Opens the
 * project on the host, first moving any analysis that the saved project holds. A move that stops
 * partway is finished by the next open. The saved project takes the host's analysis languages when
 * they differ from the summary's. It takes them again after each apply that changes them, so that
 * the project list shows them.
 *
 * @throws If the host's project holds a record or boundaries that differ from what the move
 *   creates, timestamps aside, because either project may hold work that the other lacks; nothing
 *   is moved. Also whatever opening or reading the host's project, reading or emptying the saved
 *   project, or the move throws.
 */
export async function openStoreProject(
  send: CommandSender,
  saved: SavedProjects,
  summary: InterlinearProjectSummary,
  onProgress: MoveProgressListener,
): Promise<CSharpRepository> {
  const setLanguages = (analysisLanguages: string[]) =>
    saved.setAnalysisLanguages(summary.id, analysisLanguages);
  const moving = await openHostProject(send, summary);
  const project = await saved.getProject(summary.id);
  if (project && !isEmptyDraft(project)) {
    await moveAnalysisInto(moving, project, onProgress);
    await saved.clearAnalysis(summary.id);
  }
  const repository = new CSharpRepository(send, summary.sourceProjectId, summary.id, setLanguages);
  const { analysisLanguages } = await repository.getScope();
  if (!deepEqual(analysisLanguages, summary.analysisLanguages))
    await setLanguages(analysisLanguages);
  return repository;
}

/**
 * Thrown when a copy onto the C# store fails after emptying the saved project that it copies into.
 * That project may then hold only part of the copy until the copy runs again.
 */
export class IncompleteCopyError extends Error {
  constructor(projectId: string, options: ErrorOptions) {
    super(`Interlinearizer: the copy into ${projectId} stopped partway`, options);
    this.name = 'IncompleteCopyError';
  }
}

/**
 * Copies everything that `from` stores over the interlinear project that `to` describes on the C#
 * host, under ids from {@link movedId}. Before copying, the saved project is emptied and given the
 * copy's languages and target project, so that its old analysis never moves over the copy, even
 * when the copy fails partway. Nothing is copied when no project is saved under `to`'s id.
 *
 * @returns The saved project once copied, or `undefined` when it is missing before the copy or
 *   deleted during it.
 * @throws {IncompleteCopyError} If opening `to` or the copy fails, with that failure as its cause.
 * @throws Whatever reading `from`, or emptying or reading the saved project, throws.
 */
export async function copyToStoreProject(
  send: CommandSender,
  saved: SavedProjects,
  from: AnalysisRepository,
  to: InterlinearProjectSummary,
): Promise<InterlinearProject | undefined> {
  const { draft } = await from.exportAll();
  const emptied = await saved.clearAnalysis(to.id, {
    analysisLanguages: draft.analysisLanguages,
    ...(draft.targetProjectId !== undefined && { targetProjectId: draft.targetProjectId }),
  });
  if (!emptied) return undefined;
  try {
    const repository = await openHostProject(send, to);
    await copyAnalysisInto(repository, draft, (id) => movedId(to.id, id));
  } catch (e) {
    throw new IncompleteCopyError(to.id, { cause: e });
  }
  return saved.getProject(to.id);
}
