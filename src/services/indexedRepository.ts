import type {
  AssignmentStatus,
  DraftProject,
  MultiString,
  PhraseAnalysis,
  PhraseAnalysisLink,
  SegmentAnalysis,
  SegmentAnalysisLink,
  TokenAnalysis,
} from 'interlinearizer';
import type {
  AnalysisLinks,
  AnalysisPayloads,
  AnalysisState,
  ApprovalsByForm,
  DraftAnalysisRepository,
  DraftState,
  IndexDifference,
  ScopeRecord,
  TokenAnalysisSummary,
} from '../types/analysis-repository';
import { isEmptyDraft } from '../utils/empty-draft';
import { scopeRecordOf } from '../utils/change-set';
import { analysisHasFreeTranslations } from '../utils/free-translations';
import { jsonCopy } from '../utils/json-copy';
import { countTextOfEveryTag, type TextCountsByTag } from '../utils/text-counts';
import type { AnalysisIndex } from './analysisIndex';

/** Whether `text` holds a value under `tag`, blank or not. */
function holdsTag(text: MultiString | undefined, tag: string): boolean {
  return text?.[tag] !== undefined;
}

/** An index, with the draft whose records it is kept over. */
export type IndexedDraft = {
  draft: DraftProject;
  index: AnalysisIndex;
};

/** The reads of a repository that answers lookups from an {@link AnalysisIndex} over its records. */
export abstract class IndexedRepository implements Pick<
  DraftAnalysisRepository,
  | 'getWholeDraft'
  | 'getScope'
  | 'getState'
  | 'getDraftState'
  | 'getTokenAnalyses'
  | 'getPhraseAnalyses'
  | 'getSegmentAnalyses'
  | 'getPhraseAnalysisLinks'
  | 'findLinksByToken'
  | 'findLinksBySegment'
  | 'findLinksToAnalyses'
  | 'findLinksInBooks'
  | 'findLinkedBooks'
  | 'findApprovalsByForm'
  | 'findUnlinkedPayloads'
  | 'findTokenAnalysesByForm'
  | 'findPhraseAnalysesByForm'
  | 'countApprovals'
  | 'summarizeTokenAnalyses'
  | 'countTextByTag'
  | 'findPayloadsWithTextIn'
  | 'checkIndexes'
> {
  async getWholeDraft(): Promise<DraftProject> {
    return jsonCopy((await this.indexed()).draft);
  }

  async getScope(): Promise<ScopeRecord> {
    return jsonCopy(scopeRecordOf((await this.indexed()).draft));
  }

  async getState(): Promise<AnalysisState> {
    const { draft } = await this.indexed();
    return {
      empty: isEmptyDraft(draft),
      hasFreeTranslations: analysisHasFreeTranslations(draft.analysis),
      anchoredVersions: this.anchoredVersions(),
    };
  }

  async getDraftState(): Promise<DraftState> {
    const state = await this.getState();
    const { draft } = await this.indexed();
    return { ...state, dirty: draft.dirty, unreadableBooks: this.unreadableBooks() };
  }

  getTokenAnalyses(ids: string[]): Promise<TokenAnalysis[]> {
    return this.query((index) => index.getTokenAnalyses(ids));
  }

  getPhraseAnalyses(ids: string[]): Promise<PhraseAnalysis[]> {
    return this.query((index) => index.getPhraseAnalyses(ids));
  }

  getSegmentAnalyses(ids: string[]): Promise<SegmentAnalysis[]> {
    return this.query((index) => index.getSegmentAnalyses(ids));
  }

  getPhraseAnalysisLinks(ids: string[]): Promise<PhraseAnalysisLink[]> {
    return this.query((index) => index.getPhraseAnalysisLinks(ids));
  }

  findLinksByToken(
    tokenRefs: string[],
  ): Promise<Pick<AnalysisLinks, 'tokenAnalysisLinks' | 'phraseAnalysisLinks'>> {
    return this.query((index) => index.findLinksByToken(tokenRefs));
  }

  findLinksBySegment(segmentIds: string[]): Promise<SegmentAnalysisLink[]> {
    return this.query((index) => index.findLinksBySegment(segmentIds));
  }

  findLinksToAnalyses(
    analysisIds: string[],
    statuses?: AssignmentStatus[],
  ): Promise<AnalysisLinks> {
    return this.query((index) => index.findLinksToAnalyses(analysisIds, statuses));
  }

  findLinksInBooks(bookCodes: string[], statuses?: AssignmentStatus[]): Promise<AnalysisLinks> {
    return this.query((index) => index.findLinksInBooks(bookCodes, statuses));
  }

  findLinkedBooks(): Promise<string[]> {
    return this.query((index) => index.linkedBooks());
  }

  findTokenAnalysesByForm(normalizedForms: string[]): Promise<TokenAnalysis[]> {
    return this.query((index) => index.findTokenAnalysesByForm(normalizedForms));
  }

  findPhraseAnalysesByForm(normalizedForms: string[]): Promise<PhraseAnalysis[]> {
    return this.query((index) => index.findPhraseAnalysesByForm(normalizedForms));
  }

  findUnlinkedPayloads(): Promise<AnalysisPayloads> {
    return this.query((index) => index.unlinkedPayloads());
  }

  countApprovals(analysisIds: string[]): Promise<Record<string, number>> {
    return this.query((index) => index.countApprovals(analysisIds));
  }

  findApprovalsByForm(normalizedForms: string[]): Promise<ApprovalsByForm> {
    return this.query((index) => index.findApprovalsByForm(normalizedForms));
  }

  /**
   * Every token analysis, with totals of the token links to it. The summaries are shared rather
   * than copied, so callers must not change them.
   *
   * @throws Whatever loading the stored records throws.
   */
  async summarizeTokenAnalyses(): Promise<readonly TokenAnalysisSummary[]> {
    return (await this.indexed()).index.summarizeTokenAnalyses();
  }

  /**
   * How much text the analysis holds in each language, leaving out languages with none. Blank text
   * counts as none.
   *
   * @throws Whatever loading the stored records throws.
   */
  async countTextByTag(): Promise<TextCountsByTag> {
    return countTextOfEveryTag((await this.indexed()).draft.analysis);
  }

  /**
   * The payloads holding text under `tag`, blank text included: a token analysis's gloss or one of
   * its morphemes' glosses, a phrase analysis's gloss, or a segment analysis's free translation.
   *
   * @throws Whatever loading the stored records throws.
   */
  async findPayloadsWithTextIn(tag: string): Promise<AnalysisPayloads> {
    const { tokenAnalyses, phraseAnalyses, segmentAnalyses } = (await this.indexed()).draft
      .analysis;
    return jsonCopy({
      tokenAnalyses: tokenAnalyses.filter(
        ({ gloss, morphemes }) =>
          holdsTag(gloss, tag) ||
          (morphemes ?? []).some((morpheme) => holdsTag(morpheme.gloss, tag)),
      ),
      phraseAnalyses: phraseAnalyses.filter(({ gloss }) => holdsTag(gloss, tag)),
      segmentAnalyses: segmentAnalyses.filter(({ freeTranslation }) =>
        holdsTag(freeTranslation, tag),
      ),
    });
  }

  /**
   * Reports where the kept index differs from one built afresh from the records, for debugging;
   * nothing while none is built.
   */
  async checkIndexes(): Promise<IndexDifference[]> {
    const kept = this.keptIndex();
    return kept ? kept.index.differencesFrom(kept.draft.analysis) : [];
  }

  /** Runs `read` against the index and returns a copy of its result, so callers may change it. */
  private async query<T>(read: (index: AnalysisIndex) => T): Promise<T> {
    return jsonCopy(read((await this.indexed()).index));
  }

  /**
   * The kept index and its draft, loaded from storage first when none is kept.
   *
   * @throws Whatever loading the stored records throws.
   */
  protected abstract indexed(): Promise<IndexedDraft>;

  /** The kept index and the draft it is kept over, or `undefined` when none is kept. */
  protected abstract keptIndex(): IndexedDraft | undefined;

  /** The books whose stored analysis the last load could not read, which it loaded as empty. */
  protected abstract unreadableBooks(): string[];

  /** As {@link AnalysisState.anchoredVersions}, for the draft as last loaded or applied to. */
  protected abstract anchoredVersions(): Record<string, string>;
}
