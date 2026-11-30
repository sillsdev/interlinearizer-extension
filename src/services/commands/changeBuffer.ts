import type {
  AssignmentStatus,
  PhraseAnalysis,
  PhraseAnalysisLink,
  SegmentAnalysis,
  SegmentAnalysisLink,
  TextAnalysis,
  TokenAnalysis,
} from 'interlinearizer';
import type {
  AnalysisLinks,
  AnalysisRepository,
  ChangeSet,
  RecordUpdate,
  ScopeRecord,
} from '../../types/analysis-repository';
import { LinkedAnalysisDeleteError } from '../../types/linked-analysis-delete-error';
import { bookOfRef } from '../../utils/analysis-book';
import { deepEqual, normalizeSurfaceForm } from '../../utils/analysis-identity';
import { jsonCopy } from '../../utils/json-copy';

/** A record kind, named as {@link TextAnalysis} names its list. */
export type RecordKind = keyof TextAnalysis;

/** A record of one kind. */
export type RecordOf<Kind extends RecordKind> = TextAnalysis[Kind][number];

/** One kind's staged changes. */
type Staged<T> = {
  /** Records to store, by id. */
  puts: Map<string, T>;
  /** Records to remove, as they were staged, by id. */
  deletes: Map<string, T>;
  /** Ids of the staged puts that no stored record shares, so removing one stages nothing. */
  created: Set<string>;
  /** Stored records as first read through the buffer, by id. */
  read: Map<string, T>;
};

function emptyStaged<T>(): Staged<T> {
  return { puts: new Map(), deletes: new Map(), created: new Set(), read: new Map() };
}

/**
 * A command's changes, staged over a repository until they apply. Reads through the buffer answer
 * as if the changes had applied. Each read returns copies that the command may change. A stored
 * record is staged as an update from the record as first read to the record as last put. So
 * {@link ChangeBuffer.put} takes a stored record only once it is read through the buffer.
 * {@link ChangeBuffer.update} takes the record as its caller read it.
 */
export class ChangeBuffer {
  private readonly repository: AnalysisRepository;

  private readonly staged: { [Kind in RecordKind]: Staged<RecordOf<Kind>> } = {
    segmentAnalyses: emptyStaged(),
    segmentAnalysisLinks: emptyStaged(),
    tokenAnalyses: emptyStaged(),
    tokenAnalysisLinks: emptyStaged(),
    phraseAnalyses: emptyStaged(),
    phraseAnalysisLinks: emptyStaged(),
  };

  /** The scope's record to store; absent while none is staged. */
  private stagedScope?: ScopeRecord;

  /** The scope's record as first read through the buffer; absent until then. */
  private readScope?: ScopeRecord;

  constructor(repository: AnalysisRepository) {
    this.repository = repository;
  }

  /** The token analyses stored under `ids` once the staged changes apply. */
  async getTokenAnalyses(ids: string[]): Promise<TokenAnalysis[]> {
    const wanted = new Set(ids);
    const stored = await this.repository.getTokenAnalyses(ids);
    return this.overlay('tokenAnalyses', stored, ({ id }) => wanted.has(id));
  }

  /** The phrase analyses stored under `ids` once the staged changes apply. */
  async getPhraseAnalyses(ids: string[]): Promise<PhraseAnalysis[]> {
    const wanted = new Set(ids);
    const stored = await this.repository.getPhraseAnalyses(ids);
    return this.overlay('phraseAnalyses', stored, ({ id }) => wanted.has(id));
  }

  /** The segment analyses stored under `ids` once the staged changes apply. */
  async getSegmentAnalyses(ids: string[]): Promise<SegmentAnalysis[]> {
    const wanted = new Set(ids);
    const stored = await this.repository.getSegmentAnalyses(ids);
    return this.overlay('segmentAnalyses', stored, ({ id }) => wanted.has(id));
  }

  /** The phrase links stored under `ids` once the staged changes apply. */
  async getPhraseAnalysisLinks(ids: string[]): Promise<PhraseAnalysisLink[]> {
    const wanted = new Set(ids);
    const stored = await this.repository.getPhraseAnalysisLinks(ids);
    return this.overlay('phraseAnalysisLinks', stored, ({ id }) => wanted.has(id));
  }

  /**
   * The token links on the tokens `tokenRefs` names, and the phrase links touching any of them,
   * once the staged changes apply.
   */
  async findLinksByToken(
    tokenRefs: string[],
  ): Promise<Pick<AnalysisLinks, 'tokenAnalysisLinks' | 'phraseAnalysisLinks'>> {
    const wanted = new Set(tokenRefs);
    const stored = await this.repository.findLinksByToken(tokenRefs);
    return {
      tokenAnalysisLinks: this.overlay('tokenAnalysisLinks', stored.tokenAnalysisLinks, (link) =>
        wanted.has(link.token.tokenRef),
      ),
      phraseAnalysisLinks: this.overlay('phraseAnalysisLinks', stored.phraseAnalysisLinks, (link) =>
        link.tokens.some(({ tokenRef }) => wanted.has(tokenRef)),
      ),
    };
  }

  /** The segment links on the segments `segmentIds` names once the staged changes apply. */
  async findLinksBySegment(segmentIds: string[]): Promise<SegmentAnalysisLink[]> {
    const wanted = new Set(segmentIds);
    const stored = await this.repository.findLinksBySegment(segmentIds);
    return this.overlay('segmentAnalysisLinks', stored, (link) => wanted.has(link.segmentId));
  }

  /** The links of every kind to the analyses `analysisIds` names once the staged changes apply. */
  async findLinksToAnalyses(analysisIds: string[]): Promise<AnalysisLinks> {
    const wanted = new Set(analysisIds);
    const stored = await this.repository.findLinksToAnalyses(analysisIds);
    const linksTo = ({ analysisId }: { analysisId: string }) => wanted.has(analysisId);
    return {
      tokenAnalysisLinks: this.overlay('tokenAnalysisLinks', stored.tokenAnalysisLinks, linksTo),
      phraseAnalysisLinks: this.overlay('phraseAnalysisLinks', stored.phraseAnalysisLinks, linksTo),
      segmentAnalysisLinks: this.overlay(
        'segmentAnalysisLinks',
        stored.segmentAnalysisLinks,
        linksTo,
      ),
    };
  }

  /**
   * The links of every kind into any of `bookCodes`, limited to `statuses` when given, once the
   * staged changes apply.
   */
  async findLinksInBooks(
    bookCodes: string[],
    statuses?: AssignmentStatus[],
  ): Promise<AnalysisLinks> {
    const books = new Set(bookCodes);
    const stored = await this.repository.findLinksInBooks(bookCodes, statuses);
    const inBooks = (bookCode: string, status: AssignmentStatus) =>
      books.has(bookCode) && (!statuses || statuses.includes(status));
    return {
      tokenAnalysisLinks: this.overlay('tokenAnalysisLinks', stored.tokenAnalysisLinks, (link) =>
        inBooks(bookOfRef(link.token.tokenRef), link.status),
      ),
      phraseAnalysisLinks: this.overlay('phraseAnalysisLinks', stored.phraseAnalysisLinks, (link) =>
        inBooks(bookOfRef(link.tokens[0].tokenRef), link.status),
      ),
      segmentAnalysisLinks: this.overlay(
        'segmentAnalysisLinks',
        stored.segmentAnalysisLinks,
        (link) => inBooks(bookOfRef(link.segmentId), link.status),
      ),
    };
  }

  /** The scope's record once the staged changes apply. */
  async getScope(): Promise<ScopeRecord> {
    if (this.stagedScope) return jsonCopy(this.stagedScope);
    const stored = await this.repository.getScope();
    this.readScope ??= stored;
    return jsonCopy(stored);
  }

  /**
   * The token analyses whose surface text normalizes to one of `normalizedForms` once the staged
   * changes apply.
   */
  async findTokenAnalysesByForm(normalizedForms: string[]): Promise<TokenAnalysis[]> {
    const wanted = new Set(normalizedForms);
    const stored = await this.repository.findTokenAnalysesByForm(normalizedForms);
    return this.overlay('tokenAnalyses', stored, ({ surfaceText }) =>
      wanted.has(normalizeSurfaceForm(surfaceText)),
    );
  }

  /**
   * The phrase analyses whose surface text normalizes to one of `normalizedForms` once the staged
   * changes apply.
   */
  async findPhraseAnalysesByForm(normalizedForms: string[]): Promise<PhraseAnalysis[]> {
    const wanted = new Set(normalizedForms);
    const stored = await this.repository.findPhraseAnalysesByForm(normalizedForms);
    return this.overlay('phraseAnalyses', stored, ({ surfaceText }) =>
      wanted.has(normalizeSurfaceForm(surfaceText)),
    );
  }

  /** Stages a new record of `kind`, under an id no stored record has. */
  create<Kind extends RecordKind>(kind: Kind, record: RecordOf<Kind>): void {
    this.stagedOf(kind).created.add(record.id);
    this.put(kind, record);
  }

  /**
   * Stages `record` to be stored under its id: whole when the buffer created it, and otherwise as
   * an update from the stored record as first read.
   *
   * @throws {Error} If no create staged the record and the buffer never read it.
   */
  put<Kind extends RecordKind>(kind: Kind, record: RecordOf<Kind>): void {
    const staged = this.stagedOf(kind);
    if (!staged.created.has(record.id) && !staged.read.has(record.id)) {
      throw new Error(
        `Interlinearizer: ${kind} record ${record.id} is put without being read first`,
      );
    }
    staged.deletes.delete(record.id);
    staged.puts.set(record.id, jsonCopy(record));
  }

  /**
   * Stages an update of a stored record from `before` to `after`, for a caller that read `before`
   * other than through the buffer. Where the buffer has read the record, the update starts from the
   * record as it read it instead.
   */
  update<Kind extends RecordKind>(kind: Kind, before: RecordOf<Kind>, after: RecordOf<Kind>): void {
    const { read } = this.stagedOf(kind);
    if (!read.has(before.id)) read.set(before.id, jsonCopy(before));
    this.put(kind, after);
  }

  /**
   * Stages `record`'s removal, carrying the stored record as first read, or else `record`. Removing
   * a record that the buffer created stages nothing for it.
   */
  delete<Kind extends RecordKind>(kind: Kind, record: RecordOf<Kind>): void {
    const staged = this.stagedOf(kind);
    staged.puts.delete(record.id);
    if (staged.created.delete(record.id)) return;
    staged.deletes.set(record.id, jsonCopy(staged.read.get(record.id) ?? record));
  }

  /**
   * Stages an update of the scope's record from `before` to `after`, for a caller that read
   * `before` other than through the buffer. Where the buffer has read the scope's record, the
   * update starts from the record as it read it instead.
   */
  updateScope(before: ScopeRecord, after: ScopeRecord): void {
    this.readScope ??= jsonCopy(before);
    this.putScope(after);
  }

  /**
   * Stages `scope` as an update of the scope's record from the record as first read.
   *
   * @throws {Error} If the scope's record was never read through the buffer.
   */
  putScope(scope: ScopeRecord): void {
    if (!this.readScope)
      throw new Error('Interlinearizer: the scope is put without being read first');
    this.stagedScope = jsonCopy(scope);
  }

  /**
   * Refuses the staged changes if a link they keep would name an analysis that isn't stored once
   * they apply.
   *
   * @throws {LinkedAnalysisDeleteError} If a kept link names an analysis that won't be stored.
   */
  async assertLinkedAnalysesStored(): Promise<void> {
    const removed = [
      ...this.staged.tokenAnalyses.deletes.keys(),
      ...this.staged.phraseAnalyses.deletes.keys(),
      ...this.staged.segmentAnalyses.deletes.keys(),
    ];
    const kept: AnalysisLinks =
      removed.length > 0
        ? await this.findLinksToAnalyses(removed)
        : { tokenAnalysisLinks: [], phraseAnalysisLinks: [], segmentAnalysisLinks: [] };
    const named = (links: { analysisId: string }[], staged: Staged<{ analysisId: string }>) => [
      ...new Set([...links, ...staged.puts.values()].map(({ analysisId }) => analysisId)),
    ];
    const tokenIds = named(kept.tokenAnalysisLinks, this.staged.tokenAnalysisLinks);
    const phraseIds = named(kept.phraseAnalysisLinks, this.staged.phraseAnalysisLinks);
    const segmentIds = named(kept.segmentAnalysisLinks, this.staged.segmentAnalysisLinks);
    const stored = new Set(
      [
        ...(tokenIds.length > 0 ? await this.getTokenAnalyses(tokenIds) : []),
        ...(phraseIds.length > 0 ? await this.getPhraseAnalyses(phraseIds) : []),
        ...(segmentIds.length > 0 ? await this.getSegmentAnalyses(segmentIds) : []),
      ].map(({ id }) => id),
    );
    const missing = [...tokenIds, ...phraseIds, ...segmentIds].filter((id) => !stored.has(id));
    if (missing.length > 0) throw new LinkedAnalysisDeleteError([...new Set(missing)].sort());
  }

  /**
   * Every staged record of `kind`: those to store as they will be stored, those to remove as they
   * were staged.
   */
  touched<Kind extends RecordKind>(kind: Kind): RecordOf<Kind>[] {
    const staged = this.stagedOf(kind);
    return [...staged.puts.values(), ...staged.deletes.values()].map((record) => jsonCopy(record));
  }

  /**
   * The staged changes as one change set. A put that leaves a stored record as read stages nothing.
   * A kind with nothing staged is left out, and so is the scope's record while none is staged.
   */
  toChangeSet(intent: string): ChangeSet {
    const changes: ChangeSet = { intent };
    if (this.readScope && this.stagedScope && !deepEqual(this.readScope, this.stagedScope)) {
      changes.scope = { before: jsonCopy(this.readScope), after: jsonCopy(this.stagedScope) };
    }
    const kinds: RecordKind[] = [
      'segmentAnalyses',
      'segmentAnalysisLinks',
      'tokenAnalyses',
      'tokenAnalysisLinks',
      'phraseAnalyses',
      'phraseAnalysisLinks',
    ];
    kinds.forEach((kind) => this.collect(changes, kind));
    return changes;
  }

  /**
   * `stored` as it stands once the staged changes of `kind` apply, keeping only the records
   * `matches` accepts; `stored` must hold every stored record `matches` accepts.
   */
  private overlay<Kind extends RecordKind>(
    kind: Kind,
    stored: readonly RecordOf<Kind>[],
    matches: (record: RecordOf<Kind>) => boolean,
  ): RecordOf<Kind>[] {
    const staged = this.stagedOf(kind);
    const latest = new Map<string, RecordOf<Kind>>();
    stored.forEach((record) => {
      if (!staged.read.has(record.id)) staged.read.set(record.id, record);
      if (!staged.deletes.has(record.id)) latest.set(record.id, record);
    });
    staged.puts.forEach((record, id) => latest.set(id, record));
    return [...latest.values()].filter(matches).map((record) => jsonCopy(record));
  }

  private collect<Kind extends RecordKind>(changes: ChangeSet, kind: Kind): void {
    const { puts, deletes, created, read } = this.stagedOf(kind);
    const creates: RecordOf<Kind>[] = [];
    const updates: RecordUpdate<RecordOf<Kind>>[] = [];
    puts.forEach((record, id) => {
      const before = read.get(id);
      if (created.has(id) || !before) creates.push(jsonCopy(record));
      else if (!deepEqual(before, record)) {
        updates.push({ before: jsonCopy(before), after: jsonCopy(record) });
      }
    });
    if (creates.length === 0 && updates.length === 0 && deletes.size === 0) return;
    Object.assign(changes, {
      [kind]: {
        creates,
        updates,
        deletes: [...deletes.values()].map((record) => jsonCopy(record)),
      },
    });
  }

  private stagedOf<Kind extends RecordKind>(kind: Kind): Staged<RecordOf<Kind>> {
    return this.staged[kind];
  }
}
