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
  AnalysisPayloads,
  ApprovalsByForm,
  AnalysisRepository,
  ApplyResult,
  AppliedChangeSet,
  ChangeSet,
  DraftExport,
  DraftState,
  IndexDifference,
  RepositoryCapabilities,
  ScopeRecord,
  TokenAnalysisSummary,
} from '../types/analysis-repository';
import { SUMMARY_PLACE_COUNT } from '../types/analysis-repository';
import { emptyDraft } from '../types/empty-factories';
import type { InterlinearProjectSummary } from '../types/interlinear-project-summary';
import { CURRENT_MODEL_VERSION } from '../types/model-version';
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

/** The parts of {@link DraftState} that the host reads from the project. */
type HostState = Pick<DraftState, 'empty' | 'hasFreeTranslations'>;

/** {@link AppliedChangeSet} as the host replies with it. */
type HostAppliedChangeSet = Omit<AppliedChangeSet, 'scope'> & { scope?: HostScope };

/**
 * The C# host's slice of {@link AnalysisRepository}, reached one command per method. Every command
 * names the source project the host has open and the interlinear project in it, which the host must
 * already store. Every record id must be a GUID string, as the host stores ids.
 *
 * The scope's record is the interlinear project's own fields. The host stores no model version, so
 * a scope read carries this build's. There is no unsaved mark, because every apply is stored at
 * once: an apply reports the draft as clean, and marking it clean does nothing. Nor does the host
 * record anchor versions: an apply ignores its options, and the draft state reports none. An apply
 * that changes nothing commits nothing. What an apply reports as applied carries each record as the
 * host stored it, timestamps included. Copying the draft whole, and finding the payloads that no
 * link names, throw.
 */
export class CSharpRepository implements AnalysisRepository {
  readonly capabilities: RepositoryCapabilities = { readOnly: false };

  /**
   * @param sourceProjectId - The source project the host has open, which every command names and
   *   the draft read whole is stamped with.
   * @param projectId - The interlinear project the host stores in that source, which every command
   *   names.
   */
  constructor(
    private readonly send: CommandSender,
    private readonly sourceProjectId: string,
    private readonly projectId: string,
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

  exportForCopy(): Promise<DraftExport> {
    return this.notStored('exportForCopy');
  }

  /** Does nothing, because every apply is stored at once. */
  // eslint-disable-next-line @typescript-eslint/class-methods-use-this -- the seam's method, with nothing to mark
  markClean(): Promise<void> {
    return Promise.resolve();
  }

  /**
   * Applies `changes` on the host as one commit, so whole or not at all.
   *
   * @throws {Error} If the scope's record names another source project; nothing is applied.
   * @throws If the host refuses the changes or cannot store them; nothing is applied.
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
    return {
      applied: { ...applied, ...(appliedScope && { scope: this.fromHostScope(appliedScope) }) },
      wasDirty: false,
      dirty: false,
    };
  }

  async getWholeDraft(): Promise<DraftProject> {
    return (await this.exportAll()).draft;
  }

  async getScope(): Promise<ScopeRecord> {
    return this.fromHostScope(await this.command<HostScope>('getScope', {}));
  }

  /** Never unsaved, with no book unreadable and no anchor versions recorded. */
  async getDraftState(): Promise<DraftState> {
    const { empty, hasFreeTranslations } = await this.command<HostState>('getDraftState', {});
    return { dirty: false, empty, hasFreeTranslations, unreadableBooks: [], anchoredVersions: {} };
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

  findUnlinkedPayloads(): Promise<AnalysisPayloads> {
    return this.notStored('findUnlinkedPayloads');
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

  private notStored(method: string): Promise<never> {
    return Promise.reject(
      new Error(
        `${method} is not supported: the C# host stores no draft record for ${this.projectId} yet`,
      ),
    );
  }
}

/**
 * A repository over the interlinear project that the summary describes, on the C# host. When the
 * host does not store that project, the summary's fields first create it there. When the host
 * stores it with another target project, the summary's target replaces the host's, because a
 * metadata update never changes the target on the host.
 *
 * @throws If the host cannot list, store or update the source's projects.
 */
export async function openHostProject(
  send: CommandSender,
  {
    id,
    sourceProjectId,
    name,
    description,
    targetProjectId,
    analysisLanguages,
  }: InterlinearProjectSummary,
): Promise<CSharpRepository> {
  const stored = await send<{ id: string; targetProjectId?: string }[]>(
    `${REPOSITORY_COMMAND_PREFIX}listProjects`,
    { sourceProjectId },
  );
  const hosted = stored.find((project) => project.id === id);
  if (hosted) {
    if (hosted.targetProjectId !== targetProjectId) {
      await send(`${REPOSITORY_COMMAND_PREFIX}updateProject`, {
        sourceProjectId,
        projectId: id,
        // A null clears the host's target; an absent field would leave it alone.
        // eslint-disable-next-line no-null/no-null
        targetProjectId: targetProjectId ?? null,
      });
    }
  } else {
    await send(`${REPOSITORY_COMMAND_PREFIX}createProject`, {
      sourceProjectId,
      projectId: id,
      name,
      description,
      targetProjectId,
      analysisLanguages,
    });
  }
  return new CSharpRepository(send, sourceProjectId, id);
}

function toHostScope({
  analysisLanguages,
  targetProjectId,
  suggestedDescription,
  segmentation,
}: ScopeRecord): HostScope {
  return { analysisLanguages, targetProjectId, description: suggestedDescription, segmentation };
}
