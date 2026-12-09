import type {
  DraftProject,
  InterlinearProject,
  ProjectConfig,
  TextAnalysis,
} from 'interlinearizer';
import type { AnalysisRepository, ChangeSet, ScopeRecord } from '../types/analysis-repository';
import type { InterlinearProjectSummary } from '../types/interlinear-project-summary';
import { deepEqual } from '../utils/analysis-identity';
import { isEmptyDraft } from '../utils/empty-draft';
import { type CommandSender, CSharpRepository, openHostProject } from './csharpRepository';

/** What {@link copyAnalysisInto} copies: an analysis and the fields of a scope that go with it. */
export type CopiedAnalysis = Pick<
  DraftProject,
  'analysis' | 'analysisLanguages' | 'targetProjectId' | 'segmentation'
>;

/**
 * `analysis` with a fresh id for every record and morpheme, each link naming its analysis by the
 * analysis's fresh id. A link to an analysis that `analysis` lacks keeps the id it names.
 */
export function withFreshIds(
  analysis: TextAnalysis,
  mint: () => string = () => crypto.randomUUID(),
): TextAnalysis {
  const fresh = new Map<string, string>();
  const payloads = <T extends { id: string }>(records: readonly T[]): T[] =>
    records.map((record) => {
      const id = mint();
      fresh.set(record.id, id);
      return { ...record, id };
    });
  const links = <T extends { id: string; analysisId: string }>(records: readonly T[]): T[] =>
    records.map((record) => ({
      ...record,
      id: mint(),
      analysisId: fresh.get(record.analysisId) ?? record.analysisId,
    }));
  const tokenAnalyses = payloads(analysis.tokenAnalyses).map((record) =>
    record.morphemes
      ? { ...record, morphemes: record.morphemes.map((morpheme) => ({ ...morpheme, id: mint() })) }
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

/**
 * Replaces everything that `target` stores with a copy of `copied`'s analysis under fresh ids, in
 * one apply. The target's scope takes `copied`'s analysis languages, target project and boundaries,
 * and keeps its suggested description.
 *
 * @returns The changes that undo the copy, under `intent`.
 * @throws Whatever reading `target` or applying to it throws; nothing is applied.
 */
export async function copyAnalysisInto(
  target: AnalysisRepository,
  { analysis, analysisLanguages, targetProjectId, segmentation }: CopiedAnalysis,
  intent: string,
): Promise<ChangeSet> {
  const { draft } = await target.exportAll();
  const stored = draft.analysis;
  const scope: ScopeRecord = {
    sourceProjectId: draft.sourceProjectId,
    modelVersion: draft.modelVersion,
    analysisLanguages: draft.analysisLanguages,
    ...(draft.targetProjectId !== undefined && { targetProjectId: draft.targetProjectId }),
    ...(draft.suggestedDescription !== undefined && {
      suggestedDescription: draft.suggestedDescription,
    }),
    ...(draft.segmentation !== undefined && { segmentation: draft.segmentation }),
  };
  const after: ScopeRecord = {
    sourceProjectId: draft.sourceProjectId,
    modelVersion: draft.modelVersion,
    analysisLanguages,
    ...(targetProjectId !== undefined && { targetProjectId }),
    ...(draft.suggestedDescription !== undefined && {
      suggestedDescription: draft.suggestedDescription,
    }),
    ...(segmentation !== undefined && { segmentation }),
  };
  const copy = withFreshIds(analysis);
  const changes: ChangeSet = { intent, scope: { before: scope, after } };
  const undo: ChangeSet = { intent, scope: { before: after, after: scope } };
  RECORD_KINDS.forEach((kind) => {
    if (stored[kind].length === 0 && copy[kind].length === 0) return;
    // Each kind's records share its type; the union of kinds does not narrow per key.
    Object.assign(changes, { [kind]: { creates: copy[kind], updates: [], deletes: stored[kind] } });
    Object.assign(undo, { [kind]: { creates: stored[kind], updates: [], deletes: copy[kind] } });
  });
  await target.apply(changes);
  return undo;
}

/** The projects that `papi.storage` saves, as the C# store's projects need them. */
export interface SavedProjects {
  /** The saved project `id`, or `undefined` when none is saved under it. */
  getProject(id: string): Promise<InterlinearProject | undefined>;
  /** Marks the saved project `id` as one whose analysis the C# store holds. */
  markStoreProject(id: string): Promise<void>;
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
 * A repository over the interlinear project that `summary` describes, on the C# host. The saved
 * project is first marked as on the store. The host stores the project when it has none. When the
 * host's project is empty and the saved project holds analysis or boundaries, the analysis and
 * boundaries move to the host under fresh ids. The saved project is then emptied. If the copy
 * fails, both projects keep their analysis, so the next open tries the move again. A failed
 * emptying works the same way when the saved project still holds analysis or boundaries afterwards.
 * Any other failed emptying keeps the move, so that the analysis is never lost. Every later open
 * refuses the project when both projects end up holding the analysis. That happens when undoing the
 * copy fails, or when the emptying did not persist and the saved project cannot be read afterwards.
 * The saved project takes the host's analysis languages when they differ from the summary's. It
 * takes them again after each later apply that changes them, so that the project list shows them.
 *
 * @throws If both the host's project and the saved project hold analysis or boundaries, because
 *   either may hold work that the other lacks. Also whatever marking the saved project, opening or
 *   reading the host's project, reading or emptying the saved project, the move, or undoing the
 *   move throws.
 */
export async function openStoreProject(
  send: CommandSender,
  saved: SavedProjects,
  summary: InterlinearProjectSummary,
): Promise<CSharpRepository> {
  await saved.markStoreProject(summary.id);
  const setLanguages = (analysisLanguages: string[]) =>
    saved.setAnalysisLanguages(summary.id, analysisLanguages);
  // The move's applies leave the saved languages alone: undoing the move would otherwise write the host's old languages over a saved project that keeps its analysis.
  const moving = await openHostProject(send, summary);
  const project = await saved.getProject(summary.id);
  if (project && !isEmptyDraft(project)) {
    if (!(await moving.getState()).empty)
      throw new Error(
        `Interlinearizer: ${summary.id} holds analysis both on the C# store and in its saved project`,
      );
    const undo = await copyAnalysisInto(moving, project, 'moveSavedProject');
    try {
      await saved.clearAnalysis(summary.id);
    } catch (error) {
      // A write that rejects may still have persisted.
      const after = await saved.getProject(summary.id).catch(() => undefined);
      if (after && !isEmptyDraft(after)) await moving.apply(undo);
      throw error;
    }
  }
  const repository = new CSharpRepository(send, summary.sourceProjectId, summary.id, setLanguages);
  const { analysisLanguages } = await repository.getScope();
  if (!deepEqual(analysisLanguages, summary.analysisLanguages))
    await setLanguages(analysisLanguages);
  return repository;
}

/**
 * Copies everything that `from` stores into the interlinear project that `to` describes on the C#
 * host, replacing what the host stored there, under fresh ids. The saved project is marked as on
 * the store, then emptied and given the copy's languages and target project, so that it never moves
 * its old analysis over the copy.
 *
 * @returns The saved project as emptied, or `undefined` when it was no longer saved.
 * @throws Whatever reading `from`, marking the saved project, opening `to`, the copy, or emptying
 *   the saved project throws.
 */
export async function copyToStoreProject(
  send: CommandSender,
  saved: SavedProjects,
  from: AnalysisRepository,
  to: InterlinearProjectSummary,
): Promise<InterlinearProject | undefined> {
  const { draft } = await from.exportAll();
  await saved.markStoreProject(to.id);
  const repository = await openHostProject(send, to);
  await copyAnalysisInto(repository, draft, 'copyProject');
  return saved.clearAnalysis(to.id, {
    analysisLanguages: draft.analysisLanguages,
    ...(draft.targetProjectId !== undefined && { targetProjectId: draft.targetProjectId }),
  });
}
