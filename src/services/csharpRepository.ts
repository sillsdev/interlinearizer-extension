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
import { emptyDraft } from '../types/empty-factories';
import { CURRENT_MODEL_VERSION } from '../types/model-version';
import { countTextOfEveryTag, type TextCountsByTag } from '../utils/text-counts';
import { AnalysisIndex } from './analysisIndex';

/**
 * Sends one of the C# host's commands with its one object of named fields, and resolves with what
 * the host answers.
 */
export type CommandSender = <T>(command: string, args: object) => Promise<T>;

/** Each command's name is this, then the repository method it serves. */
export const REPOSITORY_COMMAND_PREFIX = 'interlinearizer.repository.';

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

/** {@link AppliedChangeSet} as the host replies with it. */
type HostAppliedChangeSet = Omit<AppliedChangeSet, 'scope'> & { scope?: HostScope };

/** The line the host writes once it has registered its commands. */
export const HOST_READY_LINE = 'Interlinearizer host ready';

/**
 * The C# host's slice of {@link AnalysisRepository}, reached one command per method. Every command
 * names the source project the host has open and the interlinear project in it, which the host must
 * already store. Every record id must be a GUID string, as the host stores ids.
 *
 * The scope's record is the interlinear project's own fields. The host stores no model version, so
 * a scope read carries this build's. There is no unsaved mark, because every apply is stored at
 * once: an apply reports the draft as clean, and marking it clean does nothing. What an apply
 * reports as applied carries each record as the host stored it, timestamps included. The calls that
 * copy or replace the draft whole throw.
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

  getDraftState(): Promise<DraftState> {
    return this.notStored('getDraftState');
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

  findLinksToAnalyses(analysisIds: string[]): Promise<AnalysisLinks> {
    return this.command('findLinksToAnalyses', { ids: analysisIds });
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

  /**
   * Every token analysis, with totals of the token links to it, derived from every record the host
   * holds, since the host keeps no totals.
   *
   * @throws If the host cannot read the records.
   */
  async summarizeTokenAnalyses(): Promise<readonly TokenAnalysisSummary[]> {
    return new AnalysisIndex(await this.readAll()).summarizeTokenAnalyses();
  }

  /**
   * How much text the analysis holds in each language, leaving out languages with none, counted
   * over every record the host holds. Blank text counts as none.
   *
   * @throws If the host cannot read the records.
   */
  async countTextByTag(): Promise<TextCountsByTag> {
    return countTextOfEveryTag(await this.readAll());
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

  private readAll(): Promise<TextAnalysis> {
    return this.command('readAll', {});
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

function toHostScope({
  analysisLanguages,
  targetProjectId,
  suggestedDescription,
  segmentation,
}: ScopeRecord): HostScope {
  return { analysisLanguages, targetProjectId, description: suggestedDescription, segmentation };
}
