import type {
  AssignmentStatus,
  DraftProject,
  PhraseAnalysis,
  PhraseAnalysisLink,
  SegmentAnalysis,
  SegmentationDelta,
  SegmentAnalysisLink,
  TextAnalysis,
  TokenAnalysis,
} from 'interlinearizer';
import type {
  AnalysisLinks,
  ApprovalsByForm,
  AnalysisPayloads,
  AnalysisRepository,
  ApplyResult,
  AppliedChangeSet,
  ChangeSet,
  DraftExport,
  AnalysisState,
  IndexDifference,
  RepositoryCapabilities,
  ScopeRecord,
  TokenAnalysisSummary,
} from '../types/analysis-repository';
import { SUMMARY_PLACE_COUNT } from '../types/analysis-repository';
import { emptyDraft } from '../types/empty-factories';
import type { InterlinearProjectSummary } from '../types/interlinear-project-summary';
import { CURRENT_MODEL_VERSION } from '../types/model-version';
import { deepEqual } from '../utils/analysis-identity';
import type { TextCountsByTag } from '../utils/text-counts';

/** Each command's name is this, then the repository method it serves. */
export const REPOSITORY_COMMAND_PREFIX = 'interlinearizer.repository.';

/**
 * Sends one of the C# host's repository commands with its one object of named fields, and resolves
 * with what the host answers.
 */
export type CommandSender = <T>(
  command: `${typeof REPOSITORY_COMMAND_PREFIX}${string}`,
  args: object,
) => Promise<T>;

/**
 * The project's own fields as the host stores them. The host's description holds the scope's
 * `suggestedDescription`, because the CRDT store has no project to save to apart from the one it
 * edits.
 */
type HostScope = {
  analysisLanguages: string[];
  targetProjectId?: string;
  description?: string;
  segmentation?: SegmentationDelta;
};

/** The parts of {@link AnalysisState} that the host reads from the project. */
type HostState = Pick<AnalysisState, 'empty' | 'hasFreeTranslations'>;

/** An interlinear project as the host lists it, with the fields that a metadata edit changes. */
type HostProject = {
  id: string;
  name?: string | null;
  description?: string | null;
  targetProjectId?: string | null;
};

/** {@link AppliedChangeSet} as the host replies with it. */
type HostAppliedChangeSet = Omit<AppliedChangeSet, 'scope'> & { scope?: HostScope };

/**
 * The C# host's slice of {@link AnalysisRepository}, reached one command per method. Every command
 * names the source project the host has open and the interlinear project in it, which the host must
 * already store. Every record id must be a GUID string, as the host stores ids.
 *
 * The scope's record is the interlinear project's own fields. The host stores no model version, so
 * a scope read carries this build's. The host records no anchor versions, so an apply ignores its
 * options. What an apply reports as applied carries each record as the host stored it, timestamps
 * included. An apply that changes nothing commits nothing.
 */
export class CSharpRepository implements AnalysisRepository {
  readonly capabilities: RepositoryCapabilities = { readOnly: false };

  /**
   * @param send - How each command reaches the host.
   * @param sourceProjectId - The source project the host has open, which every command names and
   *   the draft read whole is stamped with.
   * @param projectId - The interlinear project the host stores in that source, which every command
   *   names.
   * @param onLanguagesApplied - Called with the analysis languages that an apply leaves, after each
   *   apply that changes them; the apply waits for it.
   */
  constructor(
    private readonly send: CommandSender,
    private readonly sourceProjectId: string,
    private readonly projectId: string,
    private readonly onLanguagesApplied?: (analysisLanguages: string[]) => Promise<void>,
  ) {}

  /** Every record stored and the scope's record, in a draft marked saved, with no book unreadable. */
  async exportAll(): Promise<DraftExport> {
    const { scope, analysis } = await this.command<{ scope: HostScope; analysis: TextAnalysis }>(
      'exportAll',
      {},
    );
    return {
      draft: { ...emptyDraft(this.sourceProjectId), ...this.fromHostScope(scope), analysis },
      unreadableBooks: [],
    };
  }

  /**
   * Applies `changes` on the host as one commit, so whole or not at all.
   *
   * @throws {Error} If the scope's record names another source project; nothing is applied.
   * @throws If the host refuses the changes or cannot store them; nothing is applied.
   * @throws Whatever `onLanguagesApplied` throws; the changes stay applied.
   */
  async apply({ scope, ...records }: ChangeSet): Promise<ApplyResult> {
    if (scope && scope.after.sourceProjectId !== this.sourceProjectId) {
      throw new Error(
        `A change set for source project ${scope.after.sourceProjectId} cannot apply to ${this.sourceProjectId}`,
      );
    }
    const changes = {
      ...records,
      ...(scope && {
        scope: { before: toHostScope(scope.before), after: toHostScope(scope.after) },
      }),
    };
    const { scope: appliedScope, ...applied } = await this.command<HostAppliedChangeSet>('apply', {
      changes,
    });
    if (
      appliedScope &&
      scope &&
      !deepEqual(scope.before.analysisLanguages, scope.after.analysisLanguages)
    )
      await this.onLanguagesApplied?.(appliedScope.analysisLanguages);
    return {
      applied: { ...applied, ...(appliedScope && { scope: this.fromHostScope(appliedScope) }) },
    };
  }

  async getWholeDraft(): Promise<DraftProject> {
    return (await this.exportAll()).draft;
  }

  async getScope(): Promise<ScopeRecord> {
    return this.fromHostScope(await this.command<HostScope>('getScope', {}));
  }

  /** The state of the project's analysis on the host, which records no anchor versions. */
  async getState(): Promise<AnalysisState> {
    const { empty, hasFreeTranslations } = await this.command<HostState>('getState', {});
    return { empty, hasFreeTranslations, anchoredVersions: {} };
  }

  getTokenAnalyses(ids: string[]): Promise<TokenAnalysis[]> {
    return this.command('getTokenAnalyses', { ids });
  }

  getPhraseAnalyses(ids: string[]): Promise<PhraseAnalysis[]> {
    return this.command('getPhraseAnalyses', { ids });
  }

  getSegmentAnalyses(ids: string[]): Promise<SegmentAnalysis[]> {
    return this.command('getSegmentAnalyses', { ids });
  }

  getPhraseAnalysisLinks(ids: string[]): Promise<PhraseAnalysisLink[]> {
    return this.command('getPhraseAnalysisLinks', { ids });
  }

  findLinksByToken(
    tokenRefs: string[],
  ): Promise<Pick<AnalysisLinks, 'tokenAnalysisLinks' | 'phraseAnalysisLinks'>> {
    return this.command('findLinksByToken', { keys: tokenRefs });
  }

  findLinksBySegment(segmentIds: string[]): Promise<SegmentAnalysisLink[]> {
    return this.command('findLinksBySegment', { keys: segmentIds });
  }

  findLinksToAnalyses(
    analysisIds: string[],
    statuses?: AssignmentStatus[],
  ): Promise<AnalysisLinks> {
    return this.command('findLinksToAnalyses', { ids: analysisIds, statuses });
  }

  findLinksInBooks(bookCodes: string[], statuses?: AssignmentStatus[]): Promise<AnalysisLinks> {
    return this.command('findLinksInBooks', { bookCodes, statuses });
  }

  findLinkedBooks(): Promise<string[]> {
    return this.command('findLinkedBooks', {});
  }

  findTokenAnalysesByForm(normalizedForms: string[]): Promise<TokenAnalysis[]> {
    return this.command('findTokenAnalysesByForm', { keys: normalizedForms });
  }

  findPhraseAnalysesByForm(normalizedForms: string[]): Promise<PhraseAnalysis[]> {
    return this.command('findPhraseAnalysesByForm', { keys: normalizedForms });
  }

  countApprovals(analysisIds: string[]): Promise<Record<string, number>> {
    return this.command('countApprovals', { ids: analysisIds });
  }

  findApprovalsByForm(normalizedForms: string[]): Promise<ApprovalsByForm> {
    return this.command('findApprovalsByForm', { keys: normalizedForms });
  }

  summarizeTokenAnalyses(): Promise<readonly TokenAnalysisSummary[]> {
    return this.command('summarizeTokenAnalyses', { placeCount: SUMMARY_PLACE_COUNT });
  }

  countTextByTag(): Promise<TextCountsByTag> {
    return this.command('countTextByTag', {});
  }

  findPayloadsWithTextIn(tag: string): Promise<AnalysisPayloads> {
    return this.command('findPayloadsWithTextIn', { tag });
  }

  /** Nothing, since the host answers every lookup from its tables rather than a kept index. */
  // eslint-disable-next-line @typescript-eslint/class-methods-use-this -- the seam's method, with nothing to check
  async checkIndexes(): Promise<IndexDifference[]> {
    return [];
  }

  private command<T>(method: string, args: object): Promise<T> {
    return this.send<T>(`${REPOSITORY_COMMAND_PREFIX}${method}`, {
      sourceProjectId: this.sourceProjectId,
      projectId: this.projectId,
      ...args,
    });
  }

  private fromHostScope({
    analysisLanguages,
    targetProjectId,
    description,
    segmentation,
  }: HostScope): ScopeRecord {
    return {
      sourceProjectId: this.sourceProjectId,
      modelVersion: CURRENT_MODEL_VERSION,
      analysisLanguages,
      ...(targetProjectId !== undefined && { targetProjectId }),
      ...(description !== undefined && { suggestedDescription: description }),
      ...(segmentation !== undefined && { segmentation }),
    };
  }
}

/**
 * A repository over the interlinear project that the summary describes, on the C# host. When the
 * host does not store that project, the summary's fields first create it there. When the host
 * stores it with another name, description or target project, the summary's values replace the
 * host's. The returned repository calls `onLanguagesApplied` after each apply that changes the
 * analysis languages.
 *
 * @throws If the host cannot list, store or update the source's projects.
 */
export async function openHostProject(
  send: CommandSender,
  summary: InterlinearProjectSummary,
  onLanguagesApplied?: (analysisLanguages: string[]) => Promise<void>,
): Promise<CSharpRepository> {
  const { id, sourceProjectId, name, description, targetProjectId, analysisLanguages } = summary;
  const hosted = await findHostProject(send, summary);
  if (hosted) await updateHosted(send, hosted, summary);
  else
    await send(`${REPOSITORY_COMMAND_PREFIX}createProject`, {
      sourceProjectId,
      projectId: id,
      name,
      description,
      targetProjectId,
      analysisLanguages,
    });
  return new CSharpRepository(send, sourceProjectId, id, onLanguagesApplied);
}

/**
 * Copies the summary's name, description and target project to the host's copy of the project that
 * the summary describes. Stores nothing when the host has no such project.
 *
 * @throws If the host cannot list or update the source's projects.
 */
export async function updateHostMetadata(
  send: CommandSender,
  summary: InterlinearProjectSummary,
): Promise<void> {
  const hosted = await findHostProject(send, summary);
  if (hosted) await updateHosted(send, hosted, summary);
}

async function findHostProject(
  send: CommandSender,
  { id, sourceProjectId }: InterlinearProjectSummary,
): Promise<HostProject | undefined> {
  const stored = await send<HostProject[]>(`${REPOSITORY_COMMAND_PREFIX}listProjects`, {
    sourceProjectId,
  });
  return stored.find((project) => project.id === id);
}

async function updateHosted(
  send: CommandSender,
  hosted: HostProject,
  { id, sourceProjectId, name, description, targetProjectId }: InterlinearProjectSummary,
): Promise<void> {
  const patch: Record<string, string | null> = {};
  const compare = (field: string, stored: string | null | undefined, wanted?: string) => {
    // A null clears the host's field; an absent field leaves it alone.
    // eslint-disable-next-line no-null/no-null
    if ((stored ?? undefined) !== wanted) patch[field] = wanted ?? null;
  };
  compare('name', hosted.name, name);
  compare('description', hosted.description, description);
  compare('targetProjectId', hosted.targetProjectId, targetProjectId);
  if (Object.keys(patch).length > 0)
    await send(`${REPOSITORY_COMMAND_PREFIX}updateProject`, {
      sourceProjectId,
      projectId: id,
      ...patch,
    });
}

function toHostScope({
  analysisLanguages,
  targetProjectId,
  suggestedDescription,
  segmentation,
}: ScopeRecord): HostScope {
  return { analysisLanguages, targetProjectId, description: suggestedDescription, segmentation };
}
