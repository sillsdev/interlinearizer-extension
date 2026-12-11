/// <reference types="jest" />

import type { DraftProject, TextAnalysis, TokenAnalysis, TokenAnalysisLink } from 'interlinearizer';
import {
  type AnalysisLinks,
  type AnalysisRepository,
  type ChangeSet,
  type DraftAnalysisRepository,
  type TokenAnalysisSummary,
} from '../types/analysis-repository';
import { emptyAnalysis, emptyDraft } from '../types/empty-factories';
import { CURRENT_MODEL_VERSION } from '../types/model-version';
import { ReadOnlyAnalysisError } from '../types/read-only-analysis-error';
import { normalizeSurfaceForm } from '../utils/analysis-identity';
import { invertChangeSet, scopeRecordOf } from '../utils/change-set';
import {
  asDraftRepository,
  creating,
  deleting,
  FIXTURE_STAMPS,
  makePhraseLink,
  makeSegmentLink,
  makeTokenLink,
  recordOf,
  updating,
} from './test-helpers';

/**
 * A group of conformance tests an implementation opts into. The required tests, of records by id,
 * lookups, and all-or-nothing applies, always run.
 *
 * - `scope`: {@link AnalysisRepository.getScope} and {@link ChangeSet.scope}.
 * - `undo`: applying the changes that {@link invertChangeSet} builds from an apply. They undo its
 *   creates and deletes as well as its updates, and bring back the links that a deleted analysis
 *   took with it.
 * - `draftState`: the members that {@link DraftAnalysisRepository} adds; the implementation must be
 *   one.
 * - `wholeRead`: {@link AnalysisRepository.exportAll} and {@link AnalysisRepository.getWholeDraft}
 *   themselves, and loading a draft again through `exportAll` after another repository changes it.
 * - `danglingLinks`: storing a link that names an analysis not stored, and passing over it in
 *   lookups. Without it, `apply` must refuse such a link, applying nothing. Either way, `apply`
 *   refuses a link that names a stored analysis the same changes delete.
 * - `storage`: how today's storage keeps a draft: unreadable books, the refusal of a newer build's
 *   draft, cleanup and leftovers, and the whole-draft save. It runs only alongside `scope`,
 *   `draftState`, and `wholeRead`, and needs {@link ConformanceStore.storage}.
 */
export type ConformanceGroup =
  'scope' | 'undo' | 'draftState' | 'wholeRead' | 'danglingLinks' | 'storage';

/** One empty store an {@link AnalysisRepository} implementation keeps its analysis in. */
export interface ConformanceStore {
  /** Reaches into how drafts are stored, for the `storage` group. */
  storage?: StorageHooks;

  /**
   * Opens a repository for `sourceProjectId`. Every repository this store opens reaches the same
   * stored analysis, as one opened after a restart would.
   */
  open(sourceProjectId: string): Promise<AnalysisRepository>;

  /**
   * Stores `draft` for `sourceProjectId`, which has nothing stored yet. An implementation may drop
   * any part of `draft` that only a group it leaves out covers, such as the draft's own record
   * without `scope`, or its unsaved mark without `draftState`.
   */
  seed(sourceProjectId: string, draft: DraftProject): Promise<void>;

  /**
   * Reads every record stored for `sourceProjectId`, for a test to check what its calls left. It
   * need not go through a repository. It fills only the parts that a group the implementation opts
   * into covers.
   *
   * @throws If part of what is stored cannot be read.
   */
  readAll(sourceProjectId: string): Promise<DraftProject>;
}

/** How the `storage` group reaches into the drafts a {@link ConformanceStore} keeps. */
export interface StorageHooks {
  /** Stores a draft for `sourceProjectId` as a build with a newer model version would write it. */
  storeNewerBuildDraft(sourceProjectId: string): Promise<void>;

  /**
   * Leaves the stored analysis of one book of the draft for `sourceProjectId` unreadable, corrupt
   * or lost outright, with the rest of the draft as it stands.
   */
  damageBook(sourceProjectId: string, bookCode: string, damage: 'corrupt' | 'lost'): Promise<void>;

  /**
   * Leaves the stored draft for `sourceProjectId` well-formed but unusable, so no book in it can be
   * vouched for.
   */
  damageDraft(sourceProjectId: string): Promise<void>;

  /**
   * Makes the cleanup each save of the draft for `sourceProjectId` does after its content lands
   * fail, leaving storage that {@link StorageHooks.holdsLeftovers} reports, until the returned
   * function is called.
   */
  failCleanup(sourceProjectId: string): () => void;

  /** Whether storage holds anything for `sourceProjectId` that its stored draft no longer needs. */
  holdsLeftovers(sourceProjectId: string): Promise<boolean>;
}

/** A store whose drafts a read-only {@link AnalysisRepository} keeps apart from. */
export type ReadOnlyConformanceStore = ConformanceStore & {
  /**
   * Stores `draft`'s analysis where only a read-only repository reaches it, as for a Paratext 9
   * import of `draft`'s source project, and opens that repository.
   */
  openReadOnly: (draft: DraftProject) => Promise<DraftAnalysisRepository>;
};

/** The timestamps on every record, which an implementation may stamp itself rather than keep. */
type Stamps = 'createdAt' | 'updatedAt';

/** {@link TextAnalysis} with its records' timestamps left out. */
type UnstampedAnalysis = {
  [Kind in keyof TextAnalysis]: Omit<TextAnalysis[Kind][number], Stamps>[];
};

/** The parts of a draft that a test may compare under the groups that an implementation opts into. */
type ComparableDraft = Partial<Omit<DraftProject, 'analysis'>> & { analysis: UnstampedAnalysis };

/** `records` without their timestamps, in id order because lookups promise no order. */
function unstampedInIdOrder<T extends { id: string } & Record<Stamps, string>>(
  records: readonly T[],
) {
  return [...records].sort((a, b) => a.id.localeCompare(b.id)).map(unstamped);
}

/** `record` without its timestamps. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- named only to leave them out
function unstamped<T extends Record<Stamps, string>>({ createdAt, updatedAt, ...rest }: T) {
  return rest;
}

const SOURCE = 'source-project';

/** The `n`th fixture id, as a GUID string. */
function guid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

/**
 * The fixtures' record ids, as GUID strings and distinct across record kinds, because an
 * implementation may store ids as GUIDs in one table. Each is named for its record: `sa` a segment
 * analysis, `sl` a segment link, `ta` a token analysis, `tl` a token link, `pa` a phrase analysis,
 * `pl` a phrase link, `m` a morpheme. They sort in declaration order.
 */
const ID = {
  saExo: guid(1),
  slExo: guid(2),
  taAnd: guid(3),
  taBeginning: guid(4),
  m1: guid(5),
  m2: guid(6),
  taUnlinked: guid(7),
  tlGenAnd: guid(8),
  tlExoAnd: guid(9),
  tlGenBeginning: guid(10),
  paInThe: guid(11),
  saGen: guid(12),
  slGen: guid(13),
  taCreated: guid(14),
  tlGenCreated: guid(15),
  paTheBeginning: guid(16),
  taLater: guid(17),
  tlAnd: guid(18),
  tlZzzAnd: guid(19),
  tlGenMissing: guid(20),
  /** Ids nothing is stored under. */
  saMissing: guid(21),
  taMissing: guid(22),
  plMissing: guid(23),
  plInThe: guid(24),
  plTheBeginning: guid(25),
  taAndCapitalized: guid(26),
  tlGen1aAnd: guid(27),
  tlGen1bAnd: guid(28),
};

/** A token analysis stored under no repository's draft. */
const MISSING_TOKEN: TokenAnalysis = {
  id: ID.taMissing,
  ...FIXTURE_STAMPS,
  surfaceText: 'missing',
};

/**
 * Every record kind and every optional field, spread over GEN and EXO. One payload is linked from
 * both books and one from neither. Arrays inside records are out of sorted order, so a repository
 * that sorts them fails.
 */
function fullAnalysis(): TextAnalysis {
  return {
    segmentAnalyses: [
      {
        id: ID.saExo,
        ...FIXTURE_STAMPS,
        surfaceText: 'And these',
        confidence: 'high',
        producer: 'human',
        sourceUser: 'consultant',
        freeTranslation: { en: 'And these are the names.' },
        literalTranslation: { en: 'And these the names.' },
      },
    ],
    segmentAnalysisLinks: [
      {
        id: ID.slExo,
        analysisId: ID.saExo,
        ...FIXTURE_STAMPS,
        status: 'approved',
        confidence: 'high',
        segmentId: 'EXO 1:1',
      },
    ],
    tokenAnalyses: [
      { id: ID.taAnd, ...FIXTURE_STAMPS, surfaceText: 'and', gloss: { en: 'and', fr: 'et' } },
      {
        id: ID.taBeginning,
        ...FIXTURE_STAMPS,
        surfaceText: 'beginning',
        confidence: 'medium',
        producer: 'pt9-import',
        sourceUser: 'translator',
        morphemes: [
          {
            id: ID.m2,
            form: 'begin',
            writingSystem: 'en',
            entryRef: { authority: 'fwlite', projectId: 'lex', entryId: 'e-begin' },
            senseRef: { authority: 'fwlite', senseId: 's-begin' },
            allomorphRef: { authority: 'fwlite', allomorphId: 'a-begin' },
            grammarRef: { authority: 'fwlite', msaId: 'msa-verb' },
            gloss: { en: 'start' },
          },
          { id: ID.m1, form: '-ning', writingSystem: 'en' },
        ],
        morphemesStale: true,
        pos: 'noun',
        features: { case: 'nominative', number: 'singular' },
        gloss: { en: 'start' },
        glossSenseRef: { authority: 'fwlite', senseId: 's-start' },
      },
      { id: ID.taUnlinked, ...FIXTURE_STAMPS, surfaceText: 'spare', gloss: { en: 'spare' } },
    ],
    tokenAnalysisLinks: [
      makeTokenLink(ID.taAnd, 'GEN 1:1:0', { id: ID.tlGenAnd, surfaceText: 'and', formCount: 2 }),
      makeTokenLink(ID.taAnd, 'EXO 1:1:0', { id: ID.tlExoAnd, surfaceText: 'and' }),
      {
        ...makeTokenLink(ID.taBeginning, 'GEN 1:1:9', {
          id: ID.tlGenBeginning,
          surfaceText: 'beginning',
          status: 'suggested',
        }),
        confidence: 'low',
      },
    ],
    phraseAnalyses: [
      {
        id: ID.paInThe,
        ...FIXTURE_STAMPS,
        surfaceText: 'in the',
        confidence: 'guess',
        producer: 'eflomal',
        sourceUser: 'reviewer',
        gloss: { en: 'in' },
        senseRef: { authority: 'fwlite', senseId: 's-in' },
      },
    ],
    phraseAnalysisLinks: [
      {
        ...makePhraseLink(ID.paInThe, ['GEN 1:1:4', 'GEN 1:1:2'], ['the', 'in']),
        tokens: [
          { tokenRef: 'GEN 1:1:4', surfaceText: 'the', formCount: 1 },
          { tokenRef: 'GEN 1:1:2', surfaceText: 'in' },
        ],
        id: ID.plInThe,
        confidence: 'guess',
      },
    ],
  };
}

/** A draft setting every optional field, around {@link fullAnalysis}. */
function fullDraft(): DraftProject {
  return {
    sourceProjectId: SOURCE,
    modelVersion: CURRENT_MODEL_VERSION,
    analysisLanguages: ['fr', 'en'],
    targetProjectId: 'target-project',
    suggestedDescription: 'A draft of Genesis and Exodus.',
    analysis: fullAnalysis(),
    dirty: true,
    segmentation: {
      removedVerseStarts: ['GEN 1:2'],
      addedStarts: [{ tokenRef: 'GEN 1:1:4', surfaceText: 'the' }],
    },
  };
}

/**
 * {@link fullDraft} cut to EXO's records, with the draft's optional fields dropped and its other
 * metadata changed, so a save that keeps any of the stored draft shows.
 */
function exodusOnlyDraft(): DraftProject {
  const { analysis } = fullDraft();
  return {
    sourceProjectId: SOURCE,
    modelVersion: CURRENT_MODEL_VERSION,
    analysisLanguages: ['en'],
    analysis: {
      ...emptyAnalysis(),
      segmentAnalyses: analysis.segmentAnalyses,
      segmentAnalysisLinks: analysis.segmentAnalysisLinks,
      tokenAnalyses: analysis.tokenAnalyses.filter(({ id }) => id === ID.taAnd),
      tokenAnalysisLinks: analysis.tokenAnalysisLinks.filter(({ id }) => id === ID.tlExoAnd),
    },
    dirty: false,
  };
}

/** {@link fullDraft} without GEN's records, as it loads once GEN's stored analysis is unreadable. */
function fullDraftWithoutGenesis(): DraftProject {
  const draft = fullDraft();
  const { analysis } = draft;
  return {
    ...draft,
    analysis: {
      ...analysis,
      tokenAnalyses: analysis.tokenAnalyses.filter(({ id }) => id !== ID.taBeginning),
      tokenAnalysisLinks: analysis.tokenAnalysisLinks.filter(({ id }) => id === ID.tlExoAnd),
      phraseAnalyses: [],
      phraseAnalysisLinks: [],
    },
  };
}

/** One record of every kind in GEN, none of which {@link fullDraft} holds. */
function newRecords() {
  return {
    segmentAnalyses: [
      {
        id: ID.saGen,
        ...FIXTURE_STAMPS,
        surfaceText: 'In the beginning',
        freeTranslation: { en: 'At first' },
      },
    ],
    segmentAnalysisLinks: [makeSegmentLink(ID.saGen, 'GEN 1:1', { id: ID.slGen })],
    tokenAnalyses: [
      { id: ID.taCreated, ...FIXTURE_STAMPS, surfaceText: 'created', gloss: { en: 'made' } },
    ],
    tokenAnalysisLinks: [
      makeTokenLink(ID.taCreated, 'GEN 1:1:21', { id: ID.tlGenCreated, surfaceText: 'created' }),
    ],
    phraseAnalyses: [
      {
        id: ID.paTheBeginning,
        ...FIXTURE_STAMPS,
        surfaceText: 'the beginning',
        gloss: { en: 'start' },
      },
    ],
    phraseAnalysisLinks: [
      {
        ...makePhraseLink(ID.paTheBeginning, ['GEN 1:1:9', 'GEN 1:1:13'], ['the', 'beginning']),
        id: ID.plTheBeginning,
      },
    ],
  };
}

/** {@link fullAnalysis}'s record of `kind` under `id`. */
function fixture<Kind extends keyof TextAnalysis>(
  kind: Kind,
  id: string,
): TextAnalysis[Kind][number] {
  return recordOf(fullAnalysis(), kind, id);
}

/**
 * Each field that an update writes key by key, as its {@link fullAnalysis} record holds it, with a
 * key that the field lacks.
 */
function keyedFields(): {
  name: string;
  read: Record<string, string>;
  added: Record<string, string>;
  write: (field: Record<string, string>) => ChangeSet;
  stored: (repository: AnalysisRepository) => Promise<Record<string, string> | undefined>;
}[] {
  const segment = fixture('segmentAnalyses', ID.saExo);
  const token = fixture('tokenAnalyses', ID.taBeginning);
  const phrase = fixture('phraseAnalyses', ID.paInThe);
  return [
    {
      name: 'segment free translation',
      read: segment.freeTranslation ?? {},
      added: { fr: 'Et voici les noms.' },
      write: (freeTranslation: Record<string, string>): ChangeSet => ({
        intent: 'writeFreeTranslation',
        segmentAnalyses: updating({ before: segment, after: { ...segment, freeTranslation } }),
      }),
      stored: async (repository: AnalysisRepository) =>
        (await repository.getSegmentAnalyses([ID.saExo]))[0].freeTranslation,
    },
    {
      name: 'segment literal translation',
      read: segment.literalTranslation ?? {},
      added: { fr: 'Et voici les noms.' },
      write: (literalTranslation: Record<string, string>): ChangeSet => ({
        intent: 'writeLiteralTranslation',
        segmentAnalyses: updating({ before: segment, after: { ...segment, literalTranslation } }),
      }),
      stored: async (repository: AnalysisRepository) =>
        (await repository.getSegmentAnalyses([ID.saExo]))[0].literalTranslation,
    },
    {
      name: 'token gloss',
      read: token.gloss ?? {},
      added: { fr: 'début' },
      write: (gloss: Record<string, string>): ChangeSet => ({
        intent: 'writeGloss',
        tokenAnalyses: updating({ before: token, after: { ...token, gloss } }),
      }),
      stored: async (repository: AnalysisRepository) =>
        (await repository.getTokenAnalyses([ID.taBeginning]))[0].gloss,
    },
    {
      name: 'token features',
      read: token.features ?? {},
      added: { gender: 'neuter' },
      write: (features: Record<string, string>): ChangeSet => ({
        intent: 'writeFeatures',
        tokenAnalyses: updating({ before: token, after: { ...token, features } }),
      }),
      stored: async (repository: AnalysisRepository) =>
        (await repository.getTokenAnalyses([ID.taBeginning]))[0].features,
    },
    {
      name: 'phrase gloss',
      read: phrase.gloss ?? {},
      added: { fr: 'dans le' },
      write: (gloss: Record<string, string>): ChangeSet => ({
        intent: 'writeGloss',
        phraseAnalyses: updating({ before: phrase, after: { ...phrase, gloss } }),
      }),
      stored: async (repository: AnalysisRepository) =>
        (await repository.getPhraseAnalyses([ID.paInThe]))[0].gloss,
    },
  ];
}

/** Applies `changes` through `repository`, returning the changes that undo what it applied. */
async function applyUndoably(
  repository: AnalysisRepository,
  changes: ChangeSet,
): Promise<ChangeSet> {
  const { applied } = await repository.apply(changes);
  return invertChangeSet(changes, applied);
}

/** The changes that create {@link newRecords}, one list per record kind. */
function creatingNewRecords(): ChangeSet {
  const records = newRecords();
  return {
    intent: 'putNewRecords',
    segmentAnalyses: creating(records.segmentAnalyses),
    segmentAnalysisLinks: creating(records.segmentAnalysisLinks),
    tokenAnalyses: creating(records.tokenAnalyses),
    tokenAnalysisLinks: creating(records.tokenAnalysisLinks),
    phraseAnalyses: creating(records.phraseAnalyses),
    phraseAnalysisLinks: creating(records.phraseAnalysisLinks),
  };
}

/** {@link fullDraft} holding {@link newRecords} as well. */
function fullDraftWithNewRecords(): DraftProject {
  const draft = fullDraft();
  const records = newRecords();
  const { analysis } = draft;
  analysis.segmentAnalyses.push(...records.segmentAnalyses);
  analysis.segmentAnalysisLinks.push(...records.segmentAnalysisLinks);
  analysis.tokenAnalyses.push(...records.tokenAnalyses);
  analysis.tokenAnalysisLinks.push(...records.tokenAnalysisLinks);
  analysis.phraseAnalyses.push(...records.phraseAnalyses);
  analysis.phraseAnalysisLinks.push(...records.phraseAnalysisLinks);
  return draft;
}

/**
 * Changes to {@link fullDraft}'s records of every sort: new records and deleted ones in every kind,
 * and a replaced payload.
 */
function mixedChanges(): ChangeSet {
  const { analysis } = fullDraft();
  const records = newRecords();
  return {
    intent: 'mixedChanges',
    segmentAnalyses: {
      ...creating(records.segmentAnalyses),
      deletes: [fixture('segmentAnalyses', ID.saExo)],
    },
    segmentAnalysisLinks: {
      ...creating(records.segmentAnalysisLinks),
      deletes: [fixture('segmentAnalysisLinks', ID.slExo)],
    },
    tokenAnalyses: {
      creates: records.tokenAnalyses,
      updates: [
        {
          before: analysis.tokenAnalyses[0],
          after: { ...analysis.tokenAnalyses[0], gloss: { en: 'and then' } },
        },
      ],
      deletes: [fixture('tokenAnalyses', ID.taUnlinked)],
    },
    tokenAnalysisLinks: {
      ...creating(records.tokenAnalysisLinks),
      deletes: [fixture('tokenAnalysisLinks', ID.tlGenBeginning)],
    },
    phraseAnalyses: {
      ...creating(records.phraseAnalyses),
      deletes: [fixture('phraseAnalyses', ID.paInThe)],
    },
    phraseAnalysisLinks: {
      ...creating(records.phraseAnalysisLinks),
      deletes: [fixture('phraseAnalysisLinks', ID.plInThe)],
    },
  };
}

/** Boundaries {@link fullDraft} lacks: a segment starting at GEN 1:1's "beginning". */
function newSegmentation(): NonNullable<DraftProject['segmentation']> {
  return {
    removedVerseStarts: [],
    addedStarts: [{ tokenRef: 'GEN 1:1:9', surfaceText: 'beginning' }],
  };
}

/** Replaces {@link fullDraft}'s boundaries with {@link newSegmentation} in the scope's record. */
function resegmenting(): ChangeSet {
  const scope = scopeRecordOf(fullDraft());
  return {
    intent: 'splitSegment',
    scope: { before: scope, after: { ...scope, segmentation: newSegmentation() } },
  };
}

/** Updates EXO's segment payload with a new free translation. */
function translatingExodus(): ChangeSet {
  const [segment] = fullAnalysis().segmentAnalyses;
  return {
    intent: 'writeFreeTranslation',
    segmentAnalyses: updating({
      before: segment,
      after: { ...segment, freeTranslation: { en: 'And then.' } },
    }),
  };
}

/**
 * An approved link on GEN 1:1's "and" naming an analysis not stored, updated after the stored link
 * that it ties with.
 */
function missingAnalysisLink(): TokenAnalysisLink {
  const [genAnd] = fullAnalysis().tokenAnalysisLinks;
  return {
    ...genAnd,
    id: ID.tlGenMissing,
    analysisId: ID.taMissing,
    updatedAt: '2026-02-01T00:00:00.000Z',
  };
}

/** Puts {@link missingAnalysisLink}. */
function linkingMissingAnalysis(): ChangeSet {
  return {
    intent: 'linkMissing',
    tokenAnalysisLinks: creating([missingAnalysisLink()]),
  };
}

/** Deletes every record that only EXO holds, leaving EXO no stored analysis. */
function deletingExodus(): ChangeSet {
  return {
    intent: 'deleteExodus',
    segmentAnalyses: deleting([fixture('segmentAnalyses', ID.saExo)]),
    segmentAnalysisLinks: deleting([fixture('segmentAnalysisLinks', ID.slExo)]),
    tokenAnalysisLinks: deleting([fixture('tokenAnalysisLinks', ID.tlExoAnd)]),
  };
}

/** {@link fullDraft} after {@link deletingExodus}. */
function fullDraftWithoutExodus(): DraftProject {
  const draft = fullDraft();
  const { analysis } = draft;
  return {
    ...draft,
    analysis: {
      ...analysis,
      segmentAnalyses: [],
      segmentAnalysisLinks: [],
      tokenAnalysisLinks: analysis.tokenAnalysisLinks.filter(({ id }) => id !== ID.tlExoAnd),
    },
  };
}

/**
 * The draft with each record list sorted by id. Lists of records promise no order, but the arrays
 * inside a record keep theirs.
 */
function inIdOrder(draft: DraftProject): DraftProject {
  const byId = <T extends { id: string }>(records: readonly T[]): T[] =>
    [...records].sort((a, b) => a.id.localeCompare(b.id));
  const { analysis } = draft;
  return {
    ...draft,
    analysis: {
      ...analysis,
      segmentAnalyses: byId(analysis.segmentAnalyses),
      segmentAnalysisLinks: byId(analysis.segmentAnalysisLinks),
      tokenAnalyses: byId(analysis.tokenAnalyses),
      tokenAnalysisLinks: byId(analysis.tokenAnalysisLinks),
      phraseAnalyses: byId(analysis.phraseAnalyses),
      phraseAnalysisLinks: byId(analysis.phraseAnalysisLinks),
    },
  };
}

/**
 * Changes `draft` in place at each level of nesting, so a repository still holding part of it
 * shows.
 */
function changeInPlace(draft: DraftProject): void {
  const { analysis, segmentation } = draft;
  draft.analysisLanguages.push('de');
  [
    ...analysis.segmentAnalyses,
    ...analysis.segmentAnalysisLinks,
    ...analysis.tokenAnalyses,
    ...analysis.tokenAnalysisLinks,
    ...analysis.phraseAnalyses,
    ...analysis.phraseAnalysisLinks,
  ].forEach((record) => {
    record.updatedAt = '2026-02-02T00:00:00.000Z';
  });
  analysis.segmentAnalyses.forEach((payload) => {
    if (payload.freeTranslation) payload.freeTranslation.en = 'changed';
  });
  analysis.tokenAnalyses.forEach((payload) => {
    if (payload.gloss) payload.gloss.en = 'changed';
    payload.morphemes?.forEach((morpheme) => {
      if (morpheme.gloss) morpheme.gloss.en = 'changed';
    });
  });
  analysis.phraseAnalyses.forEach((payload) => {
    if (payload.gloss) payload.gloss.en = 'changed';
  });
  analysis.tokenAnalysisLinks.forEach((link) => {
    link.token.surfaceText = 'changed';
  });
  analysis.phraseAnalysisLinks.forEach((link) => {
    link.tokens.forEach((token) => {
      token.surfaceText = 'changed';
    });
  });
  segmentation?.removedVerseStarts.push('EXO 1:2');
  segmentation?.addedStarts.forEach((start) => {
    start.surfaceText = 'changed';
  });
}

/** The ids of `records`, sorted, since lookups promise no order. */
function idsOf(records: readonly { id: string }[]): string[] {
  return records.map(({ id }) => id).sort();
}

/** Each summary's totals, keyed by its analysis's id. */
function summaryTotals(summaries: readonly TokenAnalysisSummary[]) {
  return Object.fromEntries(
    summaries.map(({ analysis, approvalsByBook, staleByBook, firstApprovals, firstStale }) => [
      analysis.id,
      [approvalsByBook, staleByBook, firstApprovals, firstStale],
    ]),
  );
}

/** The ids of each kind of link in `links`, sorted, since lookups promise no order. */
function linkIdsOf(links: Partial<AnalysisLinks>) {
  return {
    ...(links.tokenAnalysisLinks && { tokenAnalysisLinks: idsOf(links.tokenAnalysisLinks) }),
    ...(links.phraseAnalysisLinks && { phraseAnalysisLinks: idsOf(links.phraseAnalysisLinks) }),
    ...(links.segmentAnalysisLinks && {
      segmentAnalysisLinks: idsOf(links.segmentAnalysisLinks),
    }),
  };
}

/** Expects `value` to survive a JSON round trip unchanged and to hold no `null`. */
function expectJsonPlain(value: unknown): void {
  expect(JSON.parse(JSON.stringify(value))).toStrictEqual(value);
  expect(JSON.stringify(value)).not.toMatch(/\bnull\b/);
}

/** `analysis` with record lists in id order and each record's timestamps left out. */
function unstampedAnalysis(analysis: TextAnalysis): UnstampedAnalysis {
  const sorted = inIdOrder({ ...emptyDraft(SOURCE), analysis }).analysis;
  return {
    segmentAnalyses: sorted.segmentAnalyses.map(unstamped),
    segmentAnalysisLinks: sorted.segmentAnalysisLinks.map(unstamped),
    tokenAnalyses: sorted.tokenAnalyses.map(unstamped),
    tokenAnalysisLinks: sorted.tokenAnalysisLinks.map(unstamped),
    phraseAnalyses: sorted.phraseAnalyses.map(unstamped),
    phraseAnalysisLinks: sorted.phraseAnalysisLinks.map(unstamped),
  };
}

/**
 * The analysis that `repository` loads, expecting every book readable, with record lists in id
 * order.
 */
async function analysisLoadedBy(repository: AnalysisRepository): Promise<TextAnalysis> {
  const { draft, unreadableBooks } = await repository.exportAll();
  expect(unreadableBooks).toStrictEqual([]);
  return inIdOrder(draft).analysis;
}

/**
 * Declares the tests an {@link AnalysisRepository} implementation must pass, titled with the
 * implementation's name: the required tests, and those of each of `groups`. Each test runs against
 * a fresh store from `createStore`.
 */
export function describeAnalysisRepositoryConformance(
  implementationName: string,
  groups: readonly ConformanceGroup[],
  createStore: () => ConformanceStore,
): void {
  const supports = new Set(groups);
  if (
    supports.has('storage') &&
    !(supports.has('scope') && supports.has('draftState') && supports.has('wholeRead'))
  ) {
    throw new Error(
      "The 'storage' group runs only alongside 'scope', 'draftState', and 'wholeRead'.",
    );
  }

  /** `hook`, which the store must provide for a group that `groups` names. */
  function required<T>(hook: T | undefined, name: string): T {
    if (hook === undefined) {
      throw new Error(
        `${implementationName}'s store lacks ${name}, which a group it opts into needs.`,
      );
    }
    return hook;
  }

  /**
   * The parts of `draft` that a test may compare under the groups that were opted into: its
   * analysis with record lists in id order and no timestamps, its own record under `scope`, and its
   * unsaved mark under `draftState`.
   */
  function comparable(draft: DraftProject): ComparableDraft {
    return {
      ...(supports.has('scope') && scopeRecordOf(draft)),
      analysis: unstampedAnalysis(draft.analysis),
      ...(supports.has('draftState') && { dirty: draft.dirty }),
    };
  }

  /** Loads the draft through `repository`, expecting every book readable, as compared. */
  async function load(repository: AnalysisRepository): Promise<ComparableDraft> {
    const { draft, unreadableBooks } = await repository.exportAll();
    expect(unreadableBooks).toStrictEqual([]);
    return comparable(draft);
  }

  describe(`${implementationName} conforms to AnalysisRepository`, () => {
    let store: ConformanceStore;

    beforeEach(() => {
      store = createStore();
    });

    /** Every record stored for `sourceProjectId`, as compared. */
    async function readStored(sourceProjectId = SOURCE): Promise<ComparableDraft> {
      return comparable(await store.readAll(sourceProjectId));
    }

    /**
     * Loads the draft through a newly opened repository, expecting every book readable, as
     * compared.
     */
    async function reload(sourceProjectId = SOURCE): Promise<ComparableDraft> {
      return load(await store.open(sourceProjectId));
    }

    /** Loads the draft for copying through a newly opened repository, as compared. */
    async function reloadForCopy() {
      const { draft, unreadableBooks } = await (await openDraft()).exportForCopy();
      return { draft: comparable(draft), unreadableBooks };
    }

    /** Opens a repository for {@link SOURCE}, as one over a draft. */
    async function openDraft(): Promise<DraftAnalysisRepository> {
      return asDraftRepository(await store.open(SOURCE));
    }

    /**
     * A repository over {@link fullDraft}, opened after the seed so its first lookup loads the draft
     * from the store.
     */
    async function overFullDraft(): Promise<AnalysisRepository> {
      await store.seed(SOURCE, fullDraft());
      return store.open(SOURCE);
    }

    describe('required', () => {
      describe('apply', () => {
        it('creates new records of every kind', async () => {
          await store.seed(SOURCE, fullDraft());
          const repository = await store.open(SOURCE);

          await repository.apply(creatingNewRecords());

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraftWithNewRecords()));
        });

        it('removes a field that an update drops', async () => {
          await store.seed(SOURCE, fullDraft());
          const repository = await store.open(SOURCE);
          const stored = fixture('tokenAnalyses', ID.taBeginning);
          const bare = { id: ID.taBeginning, ...FIXTURE_STAMPS, surfaceText: 'beginning' };

          await repository.apply({
            intent: 'clear',
            tokenAnalyses: updating({ before: stored, after: bare }),
          });

          const { analysis } = await readStored();
          expect(analysis.tokenAnalyses.find(({ id }) => id === ID.taBeginning)).toStrictEqual(
            unstamped(bare),
          );
        });

        it('keeps the fields that an update leaves alone, though another apply changed them after its read', async () => {
          const repository = await overFullDraft();
          const read = fixture('tokenAnalyses', ID.taBeginning);
          await repository.apply({
            intent: 'tagPos',
            tokenAnalyses: updating({ before: read, after: { ...read, pos: 'verb' } }),
          });

          await repository.apply({
            intent: 'writeGloss',
            tokenAnalyses: updating({ before: read, after: { ...read, gloss: { en: 'origin' } } }),
          });

          const [stored] = await repository.getTokenAnalyses([ID.taBeginning]);
          expect(unstamped(stored)).toStrictEqual(
            unstamped({ ...read, pos: 'verb', gloss: { en: 'origin' } }),
          );
        });

        it.each(keyedFields())(
          'keeps the $name keys that an update leaves alone, though another apply changed them after its read',
          async ({ read, added, write, stored }) => {
            const repository = await overFullDraft();
            const [key] = Object.keys(read);
            await repository.apply(write({ ...read, ...added }));

            await repository.apply(write({ ...read, [key]: 'changed' }));

            await expect(stored(repository)).resolves.toStrictEqual({
              ...read,
              ...added,
              [key]: 'changed',
            });
          },
        );

        it.each(keyedFields())(
          'keeps a $name key that another apply changed after an update read it, though the update writes another key',
          async ({ read, added, write, stored }) => {
            const repository = await overFullDraft();
            const [key] = Object.keys(read);
            await repository.apply(write({ ...read, [key]: 'changed' }));

            await repository.apply(write({ ...read, ...added }));

            await expect(stored(repository)).resolves.toStrictEqual({
              ...read,
              ...added,
              [key]: 'changed',
            });
          },
        );

        it('undoes a gloss edit by writing back only the gloss', async () => {
          const repository = await overFullDraft();
          const read = fixture('tokenAnalyses', ID.taBeginning);
          const inverse = await applyUndoably(repository, {
            intent: 'writeGloss',
            tokenAnalyses: updating({ before: read, after: { ...read, gloss: { en: 'origin' } } }),
          });
          const [glossed] = await repository.getTokenAnalyses([ID.taBeginning]);
          expect(glossed.gloss).toStrictEqual({ en: 'origin' });
          await repository.apply({
            intent: 'tagPos',
            tokenAnalyses: updating({ before: read, after: { ...read, pos: 'verb' } }),
          });

          await repository.apply(inverse);

          const [stored] = await repository.getTokenAnalyses([ID.taBeginning]);
          expect(unstamped(stored)).toStrictEqual(unstamped({ ...read, pos: 'verb' }));
        });

        it("keeps a link's update whose read analysis another apply moved it off and deleted", async () => {
          const repository = await overFullDraft();
          const read = fixture('tokenAnalysisLinks', ID.tlGenBeginning);
          await repository.apply({
            intent: 'move',
            tokenAnalysisLinks: updating({
              before: read,
              after: { ...read, analysisId: ID.taUnlinked },
            }),
          });
          await repository.apply({
            intent: 'delete',
            tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taBeginning)]),
          });

          await repository.apply({
            intent: 'approve',
            tokenAnalysisLinks: updating({ before: read, after: { ...read, status: 'approved' } }),
          });

          const { tokenAnalysisLinks } = await repository.findLinksToAnalyses([ID.taUnlinked]);
          expect(tokenAnalysisLinks.map(unstamped)).toStrictEqual([
            unstamped({ ...read, analysisId: ID.taUnlinked, status: 'approved' }),
          ]);
        });

        it('skips an update of a record that is not stored, reporting nothing applied', async () => {
          const repository = await overFullDraft();

          const { applied } = await repository.apply({
            intent: 'editMissing',
            tokenAnalyses: updating({
              before: MISSING_TOKEN,
              after: { ...MISSING_TOKEN, pos: 'noun' },
            }),
          });

          expect(applied).toStrictEqual({ intent: 'editMissing' });
          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        it('refuses a create of a stored record, applying nothing', async () => {
          const repository = await overFullDraft();

          await expect(
            repository.apply({
              intent: 'createStored',
              tokenAnalyses: creating([{ ...fixture('tokenAnalyses', ID.taAnd), pos: 'noun' }]),
            }),
          ).rejects.toThrow();

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        it('deletes records of every kind', async () => {
          await store.seed(SOURCE, fullDraft());
          const repository = await store.open(SOURCE);

          await repository.apply(deletingExodus());

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraftWithoutExodus()));
        });

        it('skips a delete of a record that is not stored, reporting nothing applied', async () => {
          const repository = await overFullDraft();

          const { applied } = await repository.apply({
            intent: 'deleteMissing',
            tokenAnalyses: deleting([MISSING_TOKEN]),
          });

          expect(applied).toStrictEqual({ intent: 'deleteMissing' });
          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        it('reports a record it deletes as stored, not as the delete read it', async () => {
          const repository = await overFullDraft();
          const read = fixture('tokenAnalysisLinks', ID.tlGenAnd);
          const stale = { ...read, status: 'stale' as const };
          await repository.apply({
            intent: 'markStale',
            tokenAnalysisLinks: updating({ before: read, after: stale }),
          });

          const { applied } = await repository.apply({
            intent: 'deleteLink',
            tokenAnalysisLinks: deleting([read]),
          });

          expect(applied.tokenAnalysisLinks?.removed?.map(unstamped)).toStrictEqual([
            unstamped(stale),
          ]);
        });

        it('deletes the links of an analysis it deletes, reporting them as applied', async () => {
          const repository = await overFullDraft();

          const { applied } = await repository.apply({
            intent: 'deleteAnd',
            tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taAnd)]),
          });

          expect(applied.intent).toBe('deleteAnd');
          expect(applied.tokenAnalyses?.deletes).toStrictEqual([ID.taAnd]);
          expect([...(applied.tokenAnalysisLinks?.deletes ?? [])].sort()).toStrictEqual(
            [ID.tlGenAnd, ID.tlExoAnd].sort(),
          );
          expect(unstampedInIdOrder(applied.tokenAnalysisLinks?.taken ?? [])).toStrictEqual(
            unstampedInIdOrder([
              fixture('tokenAnalysisLinks', ID.tlGenAnd),
              fixture('tokenAnalysisLinks', ID.tlExoAnd),
            ]),
          );
          expect(unstampedInIdOrder(applied.tokenAnalysisLinks?.removed ?? [])).toStrictEqual(
            unstampedInIdOrder(applied.tokenAnalysisLinks?.taken ?? []),
          );
          await expect(repository.findLinksToAnalyses([ID.taAnd])).resolves.toStrictEqual({
            tokenAnalysisLinks: [],
            phraseAnalysisLinks: [],
            segmentAnalysisLinks: [],
          });
        });

        it('keeps a link that the same changes move off an analysis they delete, deleting the rest', async () => {
          const repository = await overFullDraft();
          const before = fixture('tokenAnalysisLinks', ID.tlGenAnd);

          const { applied } = await repository.apply({
            intent: 'merge',
            tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taAnd)]),
            tokenAnalysisLinks: {
              creates: [],
              updates: [{ before, after: { ...before, analysisId: ID.taBeginning } }],
              deletes: [],
            },
          });

          expect(idsOf(applied.tokenAnalysisLinks?.puts ?? [])).toStrictEqual([ID.tlGenAnd]);
          expect(applied.tokenAnalysisLinks?.deletes).toStrictEqual([ID.tlExoAnd]);
          await expect(repository.getTokenAnalyses([ID.taAnd])).resolves.toStrictEqual([]);
          const { tokenAnalysisLinks } = await repository.findLinksToAnalyses([
            ID.taAnd,
            ID.taBeginning,
          ]);
          expect(idsOf(tokenAnalysisLinks)).toStrictEqual([ID.tlGenAnd, ID.tlGenBeginning].sort());
        });

        it('reports the records it creates as applied, leaving out a kind it left alone', async () => {
          const repository = await overFullDraft();
          const { tokenAnalyses } = newRecords();

          const { applied } = await repository.apply({
            intent: 'put',
            tokenAnalyses: creating(tokenAnalyses),
          });

          expect(unstampedInIdOrder(applied.tokenAnalyses?.puts ?? [])).toStrictEqual(
            unstampedInIdOrder(tokenAnalyses),
          );
          expect(applied.tokenAnalyses?.deletes).toStrictEqual([]);
          expect(applied.tokenAnalysisLinks).toBeUndefined();
        });

        it('reports applied records that the caller may change without changing what is stored', async () => {
          const repository = await overFullDraft();
          const { tokenAnalyses } = newRecords();

          const { applied } = await repository.apply({
            intent: 'put',
            tokenAnalyses: creating(tokenAnalyses),
          });
          expect(applied.tokenAnalyses?.puts).toHaveLength(tokenAnalyses.length);
          (applied.tokenAnalyses?.puts ?? []).forEach((record) => {
            record.surfaceText = 'changed';
          });

          await expect(
            repository.getTokenAnalyses(tokenAnalyses.map(({ id }) => id)).then(unstampedInIdOrder),
          ).resolves.toStrictEqual(unstampedInIdOrder(newRecords().tokenAnalyses));
        });

        it('applies to a draft this repository never loaded', async () => {
          await store.seed(SOURCE, fullDraft());

          await (await store.open(SOURCE)).apply(creatingNewRecords());

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraftWithNewRecords()));
        });

        it('applies to a draft never saved as to an empty one', async () => {
          await (await store.open(SOURCE)).apply(creatingNewRecords());

          await expect(readStored()).resolves.toStrictEqual(
            comparable({
              ...emptyDraft(SOURCE),
              dirty: true,
              analysis: { ...emptyAnalysis(), ...newRecords() },
            }),
          );
        });

        it('builds each apply on the one before it', async () => {
          const repository = await store.open(SOURCE);
          const { tokenAnalyses, tokenAnalysisLinks } = newRecords();

          await repository.apply({
            intent: 'first',
            tokenAnalyses: creating(tokenAnalyses),
          });
          await repository.apply({
            intent: 'second',
            tokenAnalysisLinks: creating(tokenAnalysisLinks),
          });

          await expect(readStored()).resolves.toStrictEqual(
            comparable({
              ...emptyDraft(SOURCE),
              dirty: true,
              analysis: { ...emptyAnalysis(), tokenAnalyses, tokenAnalysisLinks },
            }),
          );
        });

        it('saves an edit to a payload linked from several books, for both books to load', async () => {
          await store.seed(SOURCE, fullDraft());
          const repository = await store.open(SOURCE);
          const [read] = fullAnalysis().tokenAnalyses;
          const edited = { ...read, gloss: { en: 'and then' } };

          await repository.apply({
            intent: 'writeGloss',
            tokenAnalyses: updating({ before: read, after: edited }),
          });

          const { analysis } = await readStored();
          expect(analysis.tokenAnalyses.filter(({ id }) => id === ID.taAnd)).toStrictEqual([
            unstamped(edited),
          ]);
          expect(
            analysis.tokenAnalysisLinks.filter(({ analysisId }) => analysisId === ID.taAnd),
          ).toHaveLength(2);
        });

        it('stores what it was given, unaffected by later changes to the changes', async () => {
          const repository = await store.open(SOURCE);
          const changes = creatingNewRecords();
          await repository.apply(changes);

          changes.tokenAnalyses?.creates.push({
            id: ID.taLater,
            ...FIXTURE_STAMPS,
            surfaceText: 'later',
          });
          const [created] = changes.tokenAnalyses?.creates ?? [];
          created.surfaceText = 'changed';

          await expect(
            repository.getTokenAnalyses([ID.taCreated, ID.taLater]).then(unstampedInIdOrder),
          ).resolves.toStrictEqual(unstampedInIdOrder(newRecords().tokenAnalyses));
        });

        it('refuses an id named twice in one record kind, applying nothing', async () => {
          await store.seed(SOURCE, fullDraft());
          const repository = await store.open(SOURCE);
          const [and] = fullAnalysis().tokenAnalyses;

          await expect(
            repository.apply({
              intent: 'conflicting',
              tokenAnalyses: {
                creates: [],
                updates: [{ before: and, after: { ...and, gloss: { en: 'also' } } }],
                deletes: [and],
              },
            }),
          ).rejects.toThrow();

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        if (!supports.has('danglingLinks')) {
          it('refuses a link naming an analysis not stored, applying nothing', async () => {
            const repository = await overFullDraft();

            await expect(repository.apply(linkingMissingAnalysis())).rejects.toThrow();

            await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
          });
        }

        it('refuses a link naming an analysis the same changes delete, applying nothing', async () => {
          const repository = await overFullDraft();

          await expect(
            repository.apply({
              intent: 'linkAndDelete',
              tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taUnlinked)]),
              tokenAnalysisLinks: creating([
                { ...missingAnalysisLink(), analysisId: ID.taUnlinked },
              ]),
            }),
          ).rejects.toThrow();

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        it('refuses an update keeping a link on an analysis the same changes delete, applying nothing', async () => {
          const repository = await overFullDraft();
          const read = fixture('tokenAnalysisLinks', ID.tlGenBeginning);

          await expect(
            repository.apply({
              intent: 'approveAndDelete',
              tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taBeginning)]),
              tokenAnalysisLinks: updating({
                before: read,
                after: { ...read, status: 'approved' },
              }),
            }),
          ).rejects.toThrow();

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        it('refuses an update keeping a link on its stored analysis, which the same changes delete, though the read link names another, applying nothing', async () => {
          const repository = await overFullDraft();
          const read = fixture('tokenAnalysisLinks', ID.tlGenBeginning);
          await repository.apply({
            intent: 'move',
            tokenAnalysisLinks: updating({
              before: read,
              after: { ...read, analysisId: ID.taUnlinked },
            }),
          });
          const moved = await readStored();

          await expect(
            repository.apply({
              intent: 'approveAndDelete',
              tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taUnlinked)]),
              tokenAnalysisLinks: updating({
                before: read,
                after: { ...read, status: 'approved' },
              }),
            }),
          ).rejects.toThrow();

          await expect(readStored()).resolves.toStrictEqual(moved);
        });

        it('keeps the drafts of different source projects apart', async () => {
          await store.seed(SOURCE, fullDraft());

          await (await store.open('other-project')).apply(creatingNewRecords());

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
          await expect(readStored('other-project')).resolves.toStrictEqual(
            comparable({
              ...emptyDraft('other-project'),
              dirty: true,
              analysis: { ...emptyAnalysis(), ...newRecords() },
            }),
          );
        });
      });

      describe('lookups', () => {
        it('gets each payload kind by id, once per id, skipping ids with nothing stored', async () => {
          const repository = await overFullDraft();

          await expect(
            repository.getTokenAnalyses([ID.taAnd, ID.taMissing, ID.taAnd]).then(idsOf),
          ).resolves.toStrictEqual([ID.taAnd]);
          await expect(
            repository.getPhraseAnalyses([ID.paInThe]).then((found) => found.map(unstamped)),
          ).resolves.toStrictEqual(fullAnalysis().phraseAnalyses.map(unstamped));
          await expect(
            repository
              .getSegmentAnalyses([ID.saExo, ID.saMissing])
              .then((found) => found.map(unstamped)),
          ).resolves.toStrictEqual(fullAnalysis().segmentAnalyses.map(unstamped));
        });

        // Callers compare timestamps as strings, with each other and with ones they stamp.
        it('hands back timestamps as toISOString writes them', async () => {
          const repository = await overFullDraft();

          const [{ createdAt, updatedAt }] = await repository.getTokenAnalyses([ID.taAnd]);

          expect([createdAt, updatedAt]).toStrictEqual([
            new Date(createdAt).toISOString(),
            new Date(updatedAt).toISOString(),
          ]);
        });

        it('gets phrase links by id, once per id, skipping ids with nothing stored', async () => {
          const repository = await overFullDraft();

          await expect(
            repository
              .getPhraseAnalysisLinks([ID.plInThe, ID.plMissing, ID.plInThe])
              .then((found) => found.map(unstamped)),
          ).resolves.toStrictEqual(fullAnalysis().phraseAnalysisLinks.map(unstamped));
        });

        it('finds the token links on tokens, and the phrase links touching them, each once', async () => {
          const repository = await overFullDraft();

          await expect(
            repository.findLinksByToken(['GEN 1:1:0', 'GEN 1:1:2', 'GEN 1:1:4']).then(linkIdsOf),
          ).resolves.toStrictEqual({
            tokenAnalysisLinks: [ID.tlGenAnd],
            phraseAnalysisLinks: [ID.plInThe],
          });
        });

        it('finds the segment links on segments', async () => {
          const repository = await overFullDraft();

          await expect(
            repository.findLinksBySegment(['EXO 1:1', 'GEN 1:1']).then(idsOf),
          ).resolves.toStrictEqual([ID.slExo]);
        });

        it('finds the links of every kind to analyses', async () => {
          const repository = await overFullDraft();

          await expect(
            repository.findLinksToAnalyses([ID.taAnd, ID.paInThe, ID.saExo]).then(linkIdsOf),
          ).resolves.toStrictEqual({
            tokenAnalysisLinks: [ID.tlGenAnd, ID.tlExoAnd],
            phraseAnalysisLinks: [ID.plInThe],
            segmentAnalysisLinks: [ID.slExo],
          });
        });

        it('finds the links to analyses with the statuses asked for', async () => {
          const repository = await overFullDraft();

          await expect(
            repository
              .findLinksToAnalyses([ID.taAnd, ID.taBeginning, ID.paInThe, ID.saExo], ['suggested'])
              .then(linkIdsOf),
          ).resolves.toStrictEqual({
            tokenAnalysisLinks: [ID.tlGenBeginning],
            phraseAnalysisLinks: [],
            segmentAnalysisLinks: [],
          });
        });

        it('finds the links of every kind into books', async () => {
          const repository = await overFullDraft();

          await expect(repository.findLinksInBooks(['GEN']).then(linkIdsOf)).resolves.toStrictEqual(
            {
              tokenAnalysisLinks: [ID.tlGenAnd, ID.tlGenBeginning],
              phraseAnalysisLinks: [ID.plInThe],
              segmentAnalysisLinks: [],
            },
          );
        });

        it('finds the links into books with the statuses asked for', async () => {
          const repository = await overFullDraft();

          await expect(
            repository.findLinksInBooks(['GEN', 'EXO'], ['suggested']).then(linkIdsOf),
          ).resolves.toStrictEqual({
            tokenAnalysisLinks: [ID.tlGenBeginning],
            phraseAnalysisLinks: [],
            segmentAnalysisLinks: [],
          });
        });

        it('finds the books the links point into, each once', async () => {
          const repository = await overFullDraft();

          await expect(repository.findLinkedBooks().then((books) => books.sort())).resolves.toEqual(
            ['EXO', 'GEN'],
          );
        });

        it('finds a book only a phrase or segment link points into', async () => {
          const repository = await overFullDraft();

          await repository.apply({
            intent: 'unlinkTokens',
            tokenAnalysisLinks: deleting([
              fixture('tokenAnalysisLinks', ID.tlGenAnd),
              fixture('tokenAnalysisLinks', ID.tlExoAnd),
              fixture('tokenAnalysisLinks', ID.tlGenBeginning),
            ]),
          });

          await expect(repository.findLinkedBooks().then((books) => books.sort())).resolves.toEqual(
            ['EXO', 'GEN'],
          );
        });

        it('finds a linked book whose code is outside the canon', async () => {
          const repository = await overFullDraft();

          await repository.apply({
            intent: 'linkOutsideCanon',
            tokenAnalysisLinks: creating([
              makeTokenLink(ID.taAnd, 'ZZZ front1:0', { id: ID.tlZzzAnd, surfaceText: 'and' }),
            ]),
          });

          await expect(repository.findLinkedBooks().then((books) => books.sort())).resolves.toEqual(
            ['EXO', 'GEN', 'ZZZ'],
          );
        });

        it('drops a book once no link points into it', async () => {
          const repository = await overFullDraft();

          await repository.apply({
            intent: 'unlinkExodus',
            tokenAnalysisLinks: deleting([fixture('tokenAnalysisLinks', ID.tlExoAnd)]),
            segmentAnalysisLinks: deleting([fixture('segmentAnalysisLinks', ID.slExo)]),
          });

          await expect(repository.findLinkedBooks()).resolves.toEqual(['GEN']);
        });

        it('finds no linked books in a draft never saved', async () => {
          await expect((await store.open(SOURCE)).findLinkedBooks()).resolves.toEqual([]);
        });

        it('finds the payloads whose surface text normalizes to a form', async () => {
          const repository = await overFullDraft();
          await repository.apply({
            intent: 'addCapitalized',
            tokenAnalyses: creating([
              { id: ID.taAndCapitalized, ...FIXTURE_STAMPS, surfaceText: 'And' },
            ]),
          });

          await expect(
            repository.findTokenAnalysesByForm([normalizeSurfaceForm('AND')]).then(idsOf),
          ).resolves.toStrictEqual([ID.taAnd, ID.taAndCapitalized]);
          await expect(
            repository.findPhraseAnalysesByForm([normalizeSurfaceForm('In The')]).then(idsOf),
          ).resolves.toStrictEqual([ID.paInThe]);
        });

        it('counts the tokens approving each analysis, leaving out those none approves', async () => {
          const repository = await overFullDraft();

          await expect(
            repository.countApprovals([ID.taAnd, ID.taBeginning, ID.taUnlinked, ID.taMissing]),
          ).resolves.toStrictEqual({ [ID.taAnd]: 2 });
        });

        it('counts a token once, for the approved link an approval tie picks', async () => {
          const repository = await overFullDraft();
          const [genAnd, , beginning] = fullAnalysis().tokenAnalysisLinks;

          await repository.apply({
            intent: 'approveTwice',
            tokenAnalysisLinks: updating({
              before: beginning,
              after: {
                ...beginning,
                token: genAnd.token,
                status: 'approved',
                updatedAt: '2026-02-01T00:00:00.000Z',
              },
            }),
          });

          await expect(
            repository.countApprovals([ID.taAnd, ID.taBeginning]),
          ).resolves.toStrictEqual({ [ID.taAnd]: 1, [ID.taBeginning]: 1 });
        });

        it('counts from the records the applied changes leave', async () => {
          // One repository takes every apply in turn, because the count warmed here must stay right
          // through each of them.
          const repository = await overFullDraft();
          await repository.countApprovals([ID.taAnd]);
          const [, , beginning] = fullAnalysis().tokenAnalysisLinks;
          const approvedBeginning = { ...beginning, status: 'approved' as const };

          await repository.apply({
            intent: 'approveAndDelete',
            tokenAnalysisLinks: {
              creates: [],
              updates: [{ before: beginning, after: approvedBeginning }],
              deletes: [fixture('tokenAnalysisLinks', ID.tlExoAnd)],
            },
          });
          await expect(
            repository.countApprovals([ID.taAnd, ID.taBeginning]),
          ).resolves.toStrictEqual({ [ID.taAnd]: 1, [ID.taBeginning]: 1 });
          await repository.apply({
            intent: 'deleteAnalysis',
            tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taBeginning)]),
            tokenAnalysisLinks: deleting([fixture('tokenAnalysisLinks', ID.tlGenBeginning)]),
          });
          await expect(
            repository.countApprovals([ID.taAnd, ID.taBeginning]),
          ).resolves.toStrictEqual({ [ID.taAnd]: 1 });
          await repository.apply({
            intent: 'restoreAnalysis',
            tokenAnalyses: creating([fullAnalysis().tokenAnalyses[1]]),
            tokenAnalysisLinks: creating([approvedBeginning]),
          });
          await expect(
            repository.countApprovals([ID.taAnd, ID.taBeginning]),
          ).resolves.toStrictEqual({ [ID.taAnd]: 1, [ID.taBeginning]: 1 });
        });

        it('finds the approvals filed under each form, leaving out a form with none', async () => {
          const repository = await overFullDraft();

          await expect(
            repository.findApprovalsByForm(['and', 'beginning', 'spare', 'missing']),
          ).resolves.toStrictEqual({ and: { 'GEN 1:1:0': ID.taAnd, 'EXO 1:1:0': ID.taAnd } });
        });

        it("files an approval under its link's surface text, normalized", async () => {
          const repository = await overFullDraft();
          const [, , beginning] = fullAnalysis().tokenAnalysisLinks;

          await repository.apply({
            intent: 'approveCapitalized',
            tokenAnalysisLinks: updating({
              before: beginning,
              after: {
                ...beginning,
                token: { ...beginning.token, surfaceText: 'Beginning' },
                status: 'approved',
              },
            }),
          });

          await expect(
            repository.findApprovalsByForm([normalizeSurfaceForm('BEGINNING')]),
          ).resolves.toStrictEqual({ beginning: { 'GEN 1:1:9': ID.taBeginning } });
        });

        it('files a token once, under the approved link an approval tie picks', async () => {
          const repository = await overFullDraft();
          const [genAnd, , beginning] = fullAnalysis().tokenAnalysisLinks;

          await repository.apply({
            intent: 'approveTwice',
            tokenAnalysisLinks: updating({
              before: beginning,
              after: {
                ...beginning,
                token: { tokenRef: genAnd.token.tokenRef, surfaceText: 'beginning' },
                status: 'approved',
                updatedAt: '2026-02-01T00:00:00.000Z',
              },
            }),
          });

          await expect(repository.findApprovalsByForm(['and', 'beginning'])).resolves.toStrictEqual(
            {
              and: { 'EXO 1:1:0': ID.taAnd },
              beginning: { 'GEN 1:1:0': ID.taBeginning },
            },
          );
        });

        it('finds approvals from the records the applied changes leave', async () => {
          const repository = await overFullDraft();
          await repository.findApprovalsByForm(['and']);
          const [genAnd] = fullAnalysis().tokenAnalysisLinks;

          await repository.apply({
            intent: 'relabelAndDelete',
            tokenAnalysisLinks: {
              creates: [],
              updates: [
                {
                  before: genAnd,
                  after: { ...genAnd, token: { ...genAnd.token, surfaceText: 'beginning' } },
                },
              ],
              deletes: [fixture('tokenAnalysisLinks', ID.tlExoAnd)],
            },
          });

          await expect(repository.findApprovalsByForm(['and', 'beginning'])).resolves.toStrictEqual(
            {
              beginning: { 'GEN 1:1:0': ID.taAnd },
            },
          );
        });

        it('summarizes every token analysis with totals of the token links to it', async () => {
          const repository = await overFullDraft();

          await expect(
            repository.summarizeTokenAnalyses().then(summaryTotals),
          ).resolves.toStrictEqual({
            [ID.taAnd]: [{ GEN: 1, EXO: 1 }, {}, ['GEN 1:1:0', 'EXO 1:1:0'], []],
            [ID.taBeginning]: [{}, {}, [], []],
            [ID.taUnlinked]: [{}, {}, [], []],
          });
        });

        it('counts suffixed verses apart, ordering first approvals that tie in document order by ref', async () => {
          const repository = await overFullDraft();

          await repository.apply({
            intent: 'linkSuffixedVerses',
            tokenAnalysisLinks: creating([
              makeTokenLink(ID.taAnd, 'GEN 1:1b:0', { id: ID.tlGen1bAnd, surfaceText: 'and' }),
              makeTokenLink(ID.taAnd, 'GEN 1:1a:0', { id: ID.tlGen1aAnd, surfaceText: 'and' }),
            ]),
          });

          const totals = summaryTotals(await repository.summarizeTokenAnalyses());

          expect(totals[ID.taAnd]).toStrictEqual([
            { GEN: 3, EXO: 1 },
            {},
            ['GEN 1:1:0', 'GEN 1:1a:0', 'GEN 1:1b:0', 'EXO 1:1:0'],
            [],
          ]);
        });

        it('summarizes each token analysis from its stored record', async () => {
          const repository = await overFullDraft();

          const summaries = await repository.summarizeTokenAnalyses();

          expect(
            unstampedAnalysis({
              ...emptyAnalysis(),
              tokenAnalyses: summaries.map(({ analysis }) => analysis),
            }).tokenAnalyses,
          ).toStrictEqual(unstampedAnalysis(fullAnalysis()).tokenAnalyses);
        });

        it('summarizes from the records the applied changes leave', async () => {
          const repository = await overFullDraft();
          await repository.summarizeTokenAnalyses();
          const [, exoAnd] = fullAnalysis().tokenAnalysisLinks;

          await repository.apply({
            intent: 'staleAndDelete',
            tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taUnlinked)]),
            tokenAnalysisLinks: updating({ before: exoAnd, after: { ...exoAnd, status: 'stale' } }),
          });

          await expect(
            repository.summarizeTokenAnalyses().then(summaryTotals),
          ).resolves.toStrictEqual({
            [ID.taAnd]: [{ GEN: 1 }, { EXO: 1 }, ['GEN 1:1:0'], ['EXO 1:1:0']],
            [ID.taBeginning]: [{}, {}, [], []],
          });
        });

        it('counts the text in each language, leaving out blank text', async () => {
          const repository = await overFullDraft();
          const [and] = fullAnalysis().tokenAnalyses;

          await repository.apply({
            intent: 'blankFrench',
            tokenAnalyses: updating({
              before: and,
              // JavaScript's trim strips U+FEFF but keeps U+0085, so the French gloss is blank and the
              // German one is not.
              after: { ...and, gloss: { en: 'and', fr: ' \uFEFF ', de: '\u0085' } },
            }),
          });

          // The English glosses: "and", the gloss and morpheme gloss of "beginning", "spare", and the
          // phrase's "in".
          await expect(repository.countTextByTag()).resolves.toStrictEqual({
            en: { glosses: 5, freeTranslations: 1 },
            de: { glosses: 1, freeTranslations: 0 },
          });
        });

        it('counts no text in a draft never saved', async () => {
          await expect((await store.open(SOURCE)).countTextByTag()).resolves.toStrictEqual({});
        });

        it('finds the payloads holding text under a tag, in morpheme glosses and blank text too', async () => {
          const repository = await overFullDraft();
          const beginning = fixture('tokenAnalyses', ID.taBeginning);
          const inThe = fixture('phraseAnalyses', ID.paInThe);
          const [begin, ning] = beginning.morphemes ?? [];

          await repository.apply({
            intent: 'french',
            tokenAnalyses: updating({
              before: beginning,
              after: { ...beginning, morphemes: [{ ...begin, gloss: { fr: 'commencer' } }, ning] },
            }),
            phraseAnalyses: updating({
              before: inThe,
              after: { ...inThe, gloss: { en: 'in', fr: ' ' } },
            }),
          });

          const found = await repository.findPayloadsWithTextIn('fr');
          expect({
            tokenAnalyses: idsOf(found.tokenAnalyses),
            phraseAnalyses: idsOf(found.phraseAnalyses),
            segmentAnalyses: idsOf(found.segmentAnalyses),
          }).toStrictEqual({
            // "and" already holds a French gloss.
            tokenAnalyses: [ID.taAnd, ID.taBeginning].sort(),
            phraseAnalyses: [ID.paInThe],
            segmentAnalyses: [],
          });
        });

        it('finds each payload holding text under a tag whole, free translations included', async () => {
          const repository = await overFullDraft();

          // Every payload of the full analysis holds English text.
          const found = await repository.findPayloadsWithTextIn('en');

          const { tokenAnalyses, phraseAnalyses, segmentAnalyses } = unstampedAnalysis({
            ...emptyAnalysis(),
            ...found,
          });
          const expected = unstampedAnalysis(fullAnalysis());
          expect({ tokenAnalyses, phraseAnalyses, segmentAnalyses }).toStrictEqual({
            tokenAnalyses: expected.tokenAnalyses,
            phraseAnalyses: expected.phraseAnalyses,
            segmentAnalyses: expected.segmentAnalyses,
          });
        });

        it('finds no payloads holding text in a draft never saved', async () => {
          await expect(
            (await store.open(SOURCE)).findPayloadsWithTextIn('en'),
          ).resolves.toStrictEqual({ tokenAnalyses: [], phraseAnalyses: [], segmentAnalyses: [] });
        });

        it('summarizes nothing in a draft never saved', async () => {
          await expect((await store.open(SOURCE)).summarizeTokenAnalyses()).resolves.toStrictEqual(
            [],
          );
        });

        it('finds nothing in a draft never saved', async () => {
          const repository = await store.open(SOURCE);

          await expect(repository.findLinksInBooks(['GEN']).then(linkIdsOf)).resolves.toStrictEqual(
            {
              tokenAnalysisLinks: [],
              phraseAnalysisLinks: [],
              segmentAnalysisLinks: [],
            },
          );
          await expect(repository.getTokenAnalyses([ID.taAnd])).resolves.toStrictEqual([]);
        });

        it('answers from the records the applied changes leave', async () => {
          const repository = await overFullDraft();
          await repository.findLinksInBooks(['GEN']);

          await repository.apply(mixedChanges());

          await expect(
            repository.findLinksToAnalyses([ID.taBeginning, ID.taCreated]).then(linkIdsOf),
          ).resolves.toStrictEqual({
            tokenAnalysisLinks: [ID.tlGenCreated],
            phraseAnalysisLinks: [],
            segmentAnalysisLinks: [],
          });
          await expect(
            repository.findLinksBySegment(['GEN 1:1', 'EXO 1:1']).then(idsOf),
          ).resolves.toStrictEqual([ID.slGen]);
          await expect(
            repository.findLinksByToken(['GEN 1:1:2', 'GEN 1:1:13']).then(linkIdsOf),
          ).resolves.toStrictEqual({
            tokenAnalysisLinks: [],
            phraseAnalysisLinks: [ID.plTheBeginning],
          });
          await expect(
            repository.getTokenAnalyses([ID.taAnd]).then((found) => found.map(unstamped)),
          ).resolves.toStrictEqual([
            unstamped({ ...fullAnalysis().tokenAnalyses[0], gloss: { en: 'and then' } }),
          ]);
        });

        it('files an edited record under its new keys only', async () => {
          const repository = await overFullDraft();
          await repository.findLinksInBooks(['GEN']);
          const [, , beginning] = fullAnalysis().tokenAnalysisLinks;

          await repository.apply({
            intent: 'approve',
            tokenAnalysisLinks: updating({
              before: beginning,
              after: { ...beginning, status: 'approved' },
            }),
          });

          await expect(
            repository.findLinksInBooks(['GEN'], ['suggested']).then(linkIdsOf),
          ).resolves.toMatchObject({ tokenAnalysisLinks: [] });
          await expect(
            repository.findLinksInBooks(['GEN'], ['approved']).then(linkIdsOf),
          ).resolves.toMatchObject({ tokenAnalysisLinks: [ID.tlGenAnd, ID.tlGenBeginning] });
        });

        it('keeps the records of different source projects apart', async () => {
          await overFullDraft();

          const other = await store.open('other-project');

          await expect(other.getTokenAnalyses([ID.taAnd])).resolves.toStrictEqual([]);
        });

        it('returns records the caller may change without changing what is stored', async () => {
          const repository = await overFullDraft();

          const [and] = await repository.getTokenAnalyses([ID.taAnd]);
          and.surfaceText = 'changed';
          const { tokenAnalysisLinks } = await repository.findLinksToAnalyses([ID.taAnd]);
          tokenAnalysisLinks[0].status = 'rejected';

          await expect(
            repository.getTokenAnalyses([ID.taAnd]).then((found) => found.map(unstamped)),
          ).resolves.toStrictEqual([unstamped(fullAnalysis().tokenAnalyses[0])]);
          await expect(
            repository.findLinksInBooks(['GEN', 'EXO'], ['rejected']).then(linkIdsOf),
          ).resolves.toMatchObject({ tokenAnalysisLinks: [] });
        });

        it('keeps indexes that match its records through applies', async () => {
          const repository = await overFullDraft();
          await repository.findLinksInBooks(['GEN']);

          const [genAnd] = fullAnalysis().tokenAnalysisLinks;

          await repository.apply(mixedChanges());
          await repository.apply(deletingExodus());
          await repository.apply({
            intent: 'relabel',
            tokenAnalysisLinks: updating({
              before: genAnd,
              after: { ...genAnd, token: { ...genAnd.token, surfaceText: 'beginning' } },
            }),
          });

          await expect(repository.checkIndexes()).resolves.toStrictEqual([]);
        });
      });

      describe('getState', () => {
        it('tells the state of stored analysis', async () => {
          const repository = await overFullDraft();

          await expect(repository.getState()).resolves.toStrictEqual({
            empty: false,
            hasFreeTranslations: true,
            anchoredVersions: {},
          });
        });

        it('tells an empty state when nothing is stored', async () => {
          await expect((await store.open(SOURCE)).getState()).resolves.toStrictEqual({
            empty: true,
            hasFreeTranslations: false,
            anchoredVersions: {},
          });
        });

        if (supports.has('scope')) {
          it('tells analysis that only moves boundaries as not empty', async () => {
            await store.seed(SOURCE, {
              ...emptyDraft(SOURCE),
              segmentation: { removedVerseStarts: ['GEN 1:2:0'], addedStarts: [] },
            });

            await expect((await store.open(SOURCE)).getState()).resolves.toMatchObject({
              empty: false,
            });
          });
        }

        it('tells a free translation that its own apply creates', async () => {
          const repository = await store.open(SOURCE);
          await expect(repository.getState()).resolves.toMatchObject({
            hasFreeTranslations: false,
          });
          const [segment] = fullAnalysis().segmentAnalyses;

          await repository.apply({
            intent: 'writeFreeTranslation',
            segmentAnalyses: creating([{ ...segment, freeTranslation: { en: 'And then.' } }]),
          });

          await expect(repository.getState()).resolves.toMatchObject({
            hasFreeTranslations: true,
          });
        });
      });

      describe('capabilities', () => {
        it("lets a source project's draft be written", async () => {
          expect((await store.open(SOURCE)).capabilities.readOnly).toBe(false);
        });
      });
    });

    if (supports.has('danglingLinks')) {
      describe('danglingLinks', () => {
        it('stores a link naming an analysis not stored', async () => {
          const repository = await overFullDraft();

          await repository.apply(linkingMissingAnalysis());

          await expect(
            repository
              .findLinksToAnalyses([ID.taMissing])
              .then(({ tokenAnalysisLinks }) => idsOf(tokenAnalysisLinks)),
          ).resolves.toStrictEqual([ID.tlGenMissing]);
        });

        it('passes over an approved link naming no stored payload when picking a tie', async () => {
          const repository = await overFullDraft();

          await repository.apply(linkingMissingAnalysis());

          await expect(repository.countApprovals([ID.taAnd, ID.taMissing])).resolves.toStrictEqual({
            [ID.taAnd]: 2,
          });
        });
      });
    }

    if (supports.has('scope')) {
      describe('scope', () => {
        it("reads the draft's own record", async () => {
          const repository = await overFullDraft();

          await expect(repository.getScope()).resolves.toStrictEqual(scopeRecordOf(fullDraft()));
        });

        it("reads the record of a draft never saved as an empty draft's", async () => {
          await expect((await store.open(SOURCE)).getScope()).resolves.toStrictEqual(
            scopeRecordOf(emptyDraft(SOURCE)),
          );
        });

        it('reads the record the applied changes leave', async () => {
          const repository = await overFullDraft();
          const read = scopeRecordOf(fullDraft());
          const scope = { ...read, analysisLanguages: ['de'] };

          await repository.apply({ intent: 'rescope', scope: { before: read, after: scope } });

          await expect(repository.getScope()).resolves.toStrictEqual(scope);
        });

        it("carries boundary changes in the scope's record", async () => {
          await store.seed(SOURCE, fullDraft());
          const repository = await store.open(SOURCE);

          await repository.apply(resegmenting());

          await expect(readStored()).resolves.toStrictEqual(
            comparable({ ...fullDraft(), segmentation: newSegmentation() }),
          );
        });

        it("clears the boundaries when the scope's record carries none", async () => {
          await store.seed(SOURCE, fullDraft());
          const repository = await store.open(SOURCE);
          const read = scopeRecordOf(fullDraft());
          const { segmentation, ...withoutBoundaries } = read;

          await repository.apply({
            intent: 'resetBoundaries',
            scope: { before: read, after: withoutBoundaries },
          });

          const stored = await readStored();
          expect(segmentation).toBeDefined();
          expect(stored).not.toHaveProperty('segmentation');
        });

        it("refuses a scope's record of another source project, applying nothing", async () => {
          await store.seed(SOURCE, fullDraft());
          const repository = await store.open(SOURCE);

          await expect(
            repository.apply({
              intent: 'wrongScope',
              scope: {
                before: scopeRecordOf(fullDraft()),
                after: { ...scopeRecordOf(fullDraft()), sourceProjectId: 'other-project' },
              },
            }),
          ).rejects.toThrow();

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        if (supports.has('undo')) {
          it('undoes and redoes boundary changes through the inverse', async () => {
            await store.seed(SOURCE, fullDraft());
            const repository = await store.open(SOURCE);
            const inverse = await applyUndoably(repository, resegmenting());
            const changed = await readStored();

            const redo = await applyUndoably(repository, inverse);

            await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
            await repository.apply(redo);
            await expect(readStored()).resolves.toStrictEqual(changed);
          });
        }
      });
    }

    if (supports.has('undo')) {
      describe('undo', () => {
        it('undoes the changes through their inverse', async () => {
          await store.seed(SOURCE, fullDraft());
          const repository = await store.open(SOURCE);

          const inverse = await applyUndoably(repository, mixedChanges());
          await repository.apply(inverse);

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        it("redoes the changes when the inverse's inverse is applied", async () => {
          await store.seed(SOURCE, fullDraft());
          const repository = await store.open(SOURCE);
          const inverse = await applyUndoably(repository, mixedChanges());
          const changed = await readStored();
          const redo = await applyUndoably(repository, inverse);

          await repository.apply(redo);

          await expect(readStored()).resolves.toStrictEqual(changed);
        });

        it('undoes the changes through a newly opened repository', async () => {
          await store.seed(SOURCE, fullDraft());
          const inverse = await applyUndoably(await store.open(SOURCE), mixedChanges());

          await (await store.open(SOURCE)).apply(inverse);

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        it('brings back the links that an analysis delete took with it', async () => {
          const repository = await overFullDraft();
          const inverse = await applyUndoably(repository, {
            intent: 'deleteAnd',
            tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taAnd)]),
          });

          await repository.apply(inverse);

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        it('takes the links again when the undo is redone', async () => {
          const repository = await overFullDraft();
          const deleteAnd: ChangeSet = {
            intent: 'deleteAnd',
            tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taAnd)]),
          };
          const inverse = await applyUndoably(repository, deleteAnd);
          const deleted = await readStored();
          const redo = await applyUndoably(repository, inverse);

          await repository.apply(redo);

          await expect(readStored()).resolves.toStrictEqual(deleted);
        });

        /** Moves GEN's "and" link onto "beginning" and deletes "and", as a catalog merge does. */
        function mergeAndIntoBeginning(): ChangeSet {
          const before = fixture('tokenAnalysisLinks', ID.tlGenAnd);
          return {
            intent: 'merge',
            tokenAnalyses: deleting([fixture('tokenAnalyses', ID.taAnd)]),
            tokenAnalysisLinks: {
              creates: [],
              updates: [{ before, after: { ...before, analysisId: ID.taBeginning } }],
              deletes: [],
            },
          };
        }

        it('moves a link back onto the analysis that the undo of a merge brings back', async () => {
          const repository = await overFullDraft();
          const inverse = await applyUndoably(repository, mergeAndIntoBeginning());

          await repository.apply(inverse);

          await expect(readStored()).resolves.toStrictEqual(comparable(fullDraft()));
        });

        it('moves the link off again when the undo of a merge is redone', async () => {
          const repository = await overFullDraft();
          const inverse = await applyUndoably(repository, mergeAndIntoBeginning());
          const merged = await readStored();
          const redo = await applyUndoably(repository, inverse);

          await repository.apply(redo);

          await expect(readStored()).resolves.toStrictEqual(merged);
        });

        it('keeps indexes that match its records through undo and redo', async () => {
          const repository = await overFullDraft();
          await repository.findLinksInBooks(['GEN']);

          const inverse = await applyUndoably(repository, mixedChanges());
          const redo = await applyUndoably(repository, inverse);
          await repository.apply(redo);

          await expect(repository.checkIndexes()).resolves.toStrictEqual([]);
        });
      });
    }

    if (supports.has('draftState')) {
      describe('draft state', () => {
        describe('exportForCopy', () => {
          it('exports a saved draft whole, naming no book', async () => {
            await store.seed(SOURCE, fullDraft());

            await expect(reloadForCopy()).resolves.toStrictEqual({
              draft: comparable(fullDraft()),
              unreadableBooks: [],
            });
          });

          it('exports an empty draft for its source project when none is saved', async () => {
            await expect(reloadForCopy()).resolves.toStrictEqual({
              draft: comparable(emptyDraft(SOURCE)),
              unreadableBooks: [],
            });
          });
        });

        describe('getDraftState', () => {
          it('tells the state of a saved draft', async () => {
            const repository = asDraftRepository(await overFullDraft());

            await expect(repository.getDraftState()).resolves.toStrictEqual({
              dirty: true,
              empty: false,
              hasFreeTranslations: true,
              unreadableBooks: [],
              anchoredVersions: {},
            });
          });

          it('tells a saved state when no draft is saved', async () => {
            await expect((await openDraft()).getDraftState()).resolves.toMatchObject({
              dirty: false,
              unreadableBooks: [],
            });
          });
        });

        describe('findUnlinkedPayloads', () => {
          it('finds the payloads that no link names', async () => {
            const repository = asDraftRepository(await overFullDraft());

            await expect(repository.findUnlinkedPayloads()).resolves.toStrictEqual({
              tokenAnalyses: fullAnalysis().tokenAnalyses.filter(({ id }) => id === ID.taUnlinked),
              phraseAnalyses: [],
              segmentAnalyses: [],
            });
          });
        });

        describe('markClean', () => {
          it('records the stored draft as clean, leaving its content as it stands', async () => {
            await store.seed(SOURCE, fullDraft());

            await (await openDraft()).markClean();

            await expect(readStored()).resolves.toStrictEqual(
              comparable({ ...fullDraft(), dirty: false }),
            );
          });

          it('leaves an already-clean draft as it stands', async () => {
            await store.seed(SOURCE, exodusOnlyDraft());

            await (await openDraft()).markClean();

            await expect(readStored()).resolves.toStrictEqual(comparable(exodusOnlyDraft()));
          });

          it('resolves when no draft is saved, which still loads as empty', async () => {
            await (await openDraft()).markClean();

            await expect(readStored()).resolves.toStrictEqual(comparable(emptyDraft(SOURCE)));
          });
        });

        describe('apply', () => {
          it('marks a clean draft unsaved, and reports it so', async () => {
            await store.seed(SOURCE, exodusOnlyDraft());

            const result = await (await openDraft()).apply(translatingExodus());

            const { dirty } = await readStored();
            expect(dirty).toBe(true);
            expect(result).toMatchObject({ dirty: true });
          });

          it.each([false, true])(
            'leaves a draft whose unsaved mark is %s as it was when asked to keep the mark, and reports it so',
            async (dirty) => {
              await store.seed(SOURCE, { ...exodusOnlyDraft(), dirty });

              const result = await (
                await openDraft()
              ).apply(translatingExodus(), {
                keepDirty: true,
              });

              expect(result).toMatchObject({ dirty });
              await expect(readStored()).resolves.toMatchObject({
                dirty,
                analysis: {
                  segmentAnalyses: [
                    expect.objectContaining({ freeTranslation: { en: 'And then.' } }),
                  ],
                },
              });
            },
          );

          it.each([false, true])(
            'reports whether the draft was marked unsaved before the apply, when that mark was %s',
            async (dirty) => {
              await store.seed(SOURCE, { ...exodusOnlyDraft(), dirty });

              await expect((await openDraft()).apply(translatingExodus())).resolves.toMatchObject({
                wasDirty: dirty,
              });
            },
          );

          it('keeps the clean mark markClean left when asked to keep the mark', async () => {
            await store.seed(SOURCE, exodusOnlyDraft());
            const repository = await openDraft();
            await repository.apply(translatingExodus());
            await repository.markClean();

            await repository.apply(deletingExodus(), { keepDirty: true });

            const { dirty } = await readStored();
            expect(dirty).toBe(false);
          });

          if (supports.has('wholeRead')) {
            it('keeps the clean mark markClean left after a load when asked to keep the mark', async () => {
              await store.seed(SOURCE, { ...exodusOnlyDraft(), dirty: true });
              const repository = await openDraft();
              await repository.exportAll();
              await repository.markClean();

              await repository.apply(translatingExodus(), { keepDirty: true });

              const { dirty } = await readStored();
              expect(dirty).toBe(false);
            });
          }

          if (supports.has('undo')) {
            it('leaves the draft unsaved when undoing an edit made before it was marked clean', async () => {
              await store.seed(SOURCE, exodusOnlyDraft());
              const repository = await openDraft();
              const inverse = await applyUndoably(repository, translatingExodus());
              await repository.markClean();

              await repository.apply(inverse);

              await expect(readStored()).resolves.toStrictEqual(
                comparable({ ...exodusOnlyDraft(), dirty: true }),
              );
            });
          }
        });

        if (supports.has('wholeRead')) {
          describe('getWholeDraft', () => {
            it('reads the whole draft as saved once marked clean', async () => {
              const repository = asDraftRepository(await overFullDraft());
              await repository.apply({
                intent: 'unlinkExodus',
                tokenAnalysisLinks: deleting([fixture('tokenAnalysisLinks', ID.tlExoAnd)]),
              });

              await repository.markClean();

              await expect(repository.getWholeDraft()).resolves.toMatchObject({ dirty: false });
            });
          });
        }
      });
    }

    if (supports.has('wholeRead')) {
      describe('whole read', () => {
        describe('exportAll', () => {
          it('loads an empty draft for its source project when none is saved', async () => {
            await expect(reload()).resolves.toStrictEqual(comparable(emptyDraft(SOURCE)));
          });

          it('returns a saved draft as JSON-plain values, omitting absent optional fields rather than nulling them', async () => {
            const minimal: DraftProject = {
              ...emptyDraft(SOURCE),
              analysis: {
                ...emptyAnalysis(),
                tokenAnalyses: [{ id: ID.taAnd, ...FIXTURE_STAMPS, surfaceText: 'and' }],
                tokenAnalysisLinks: [
                  makeTokenLink(ID.taAnd, 'GEN 1:1:0', { id: ID.tlAnd, surfaceText: 'and' }),
                ],
              },
            };
            await store.seed(SOURCE, minimal);

            expectJsonPlain(await (await store.open(SOURCE)).exportAll());
            await expect(reload()).resolves.toStrictEqual(comparable(minimal));
          });

          it('returns a never-saved draft as JSON-plain values', async () => {
            expectJsonPlain(await (await store.open(SOURCE)).exportAll());
          });

          it('returns a draft the caller may change without changing what is stored', async () => {
            await store.seed(SOURCE, fullDraft());
            const repository = await store.open(SOURCE);

            changeInPlace((await repository.exportAll()).draft);

            await expect(load(repository)).resolves.toStrictEqual(comparable(fullDraft()));
          });

          it('loads what its own applies leave', async () => {
            await store.seed(SOURCE, fullDraft());
            const repository = await store.open(SOURCE);
            await repository.exportAll();

            await repository.apply(creatingNewRecords());

            await expect(load(repository)).resolves.toStrictEqual(
              comparable(fullDraftWithNewRecords()),
            );
          });

          it('applies over a draft another repository changed, once reloaded', async () => {
            await store.seed(SOURCE, fullDraft());
            const repository = await store.open(SOURCE);
            await repository.exportAll();
            const translating = translatingExodus();
            await (await store.open(SOURCE)).apply(translating);
            await repository.exportAll();

            await repository.apply({
              intent: 'unlinkExodus',
              tokenAnalysisLinks: deleting([fixture('tokenAnalysisLinks', ID.tlExoAnd)]),
            });

            const expected = fullDraft();
            expected.analysis.segmentAnalyses = (translating.segmentAnalyses?.updates ?? []).map(
              ({ after }) => after,
            );
            expected.analysis.tokenAnalysisLinks = expected.analysis.tokenAnalysisLinks.filter(
              ({ id }) => id !== ID.tlExoAnd,
            );
            await expect(readStored()).resolves.toStrictEqual(comparable(expected));
          });

          it('answers from a draft another repository changed, once reloaded', async () => {
            const repository = await overFullDraft();
            await repository.findLinksInBooks(['GEN', 'EXO']);
            await (await store.open(SOURCE)).apply(deletingExodus());

            await repository.exportAll();

            await expect(
              repository.findLinksInBooks(['GEN', 'EXO']).then(linkIdsOf),
            ).resolves.toStrictEqual({
              tokenAnalysisLinks: [ID.tlGenAnd, ID.tlGenBeginning],
              phraseAnalysisLinks: [ID.plInThe],
              segmentAnalysisLinks: [],
            });
          });

          it('answers and applies unaffected by changes to a draft it exported', async () => {
            const repository = await overFullDraft();
            changeInPlace((await repository.exportAll()).draft);

            await expect(
              repository.getTokenAnalyses([ID.taAnd]).then(unstampedInIdOrder),
            ).resolves.toStrictEqual([unstamped(fullAnalysis().tokenAnalyses[0])]);
            await repository.apply(creatingNewRecords());

            await expect(
              readStored().then(({ analysis }) =>
                analysis.tokenAnalyses.find(({ id }) => id === ID.taAnd),
              ),
            ).resolves.toStrictEqual(unstamped(fullAnalysis().tokenAnalyses[0]));
          });
        });

        describe('getWholeDraft', () => {
          it('reads the whole draft the applied changes leave', async () => {
            const repository = await overFullDraft();

            await repository.apply({
              intent: 'unlinkExodus',
              tokenAnalysisLinks: deleting([fixture('tokenAnalysisLinks', ID.tlExoAnd)]),
            });

            const expected = fullDraft();
            expected.analysis.tokenAnalysisLinks = expected.analysis.tokenAnalysisLinks.filter(
              (link) => link.id !== ID.tlExoAnd,
            );
            await expect(repository.getWholeDraft().then(comparable)).resolves.toStrictEqual(
              comparable(expected),
            );
          });

          it('reads a draft the caller may change without changing later reads', async () => {
            const repository = await overFullDraft();

            changeInPlace(await repository.getWholeDraft());

            await expect(repository.getWholeDraft().then(comparable)).resolves.toStrictEqual(
              comparable(fullDraft()),
            );
          });

          it('reads a draft never saved as an empty one', async () => {
            await expect(
              (await store.open(SOURCE)).getWholeDraft().then(comparable),
            ).resolves.toStrictEqual(comparable(emptyDraft(SOURCE)));
          });
        });
      });
    }

    if (supports.has('storage')) {
      describe('storage', () => {
        let hooks: StorageHooks;

        beforeEach(() => {
          hooks = required(store.storage, 'storage hooks');
        });

        /** A repository that has loaded {@link fullDraft} with GEN's stored analysis unreadable. */
        async function loadedWithUnreadableGenesis(): Promise<AnalysisRepository> {
          await store.seed(SOURCE, fullDraft());
          await hooks.damageBook(SOURCE, 'GEN', 'corrupt');
          const repository = await openDraft();
          await repository.exportAll();
          return repository;
        }

        describe('exportAll', () => {
          it('refuses a draft written by a newer build', async () => {
            await hooks.storeNewerBuildDraft(SOURCE);

            await expect((await openDraft()).exportAll()).rejects.toThrow();
          });

          it.each(['corrupt', 'lost'] as const)(
            'names a book whose stored analysis is %s, and loads the rest',
            async (damage) => {
              await store.seed(SOURCE, fullDraft());
              await hooks.damageBook(SOURCE, 'GEN', damage);

              const { draft, unreadableBooks } = await (await openDraft()).exportAll();

              expect(unreadableBooks).toStrictEqual(['GEN']);
              expect(comparable(draft)).toStrictEqual(comparable(fullDraftWithoutGenesis()));
            },
          );

          it('names a book whose stored analysis is unreadable in the state it tells', async () => {
            await store.seed(SOURCE, fullDraft());
            await hooks.damageBook(SOURCE, 'GEN', 'corrupt');

            await expect((await openDraft()).getDraftState()).resolves.toMatchObject({
              unreadableBooks: ['GEN'],
            });
          });

          it('loads an unusable draft as an empty one', async () => {
            await store.seed(SOURCE, fullDraft());
            await hooks.damageDraft(SOURCE);

            await expect(reload()).resolves.toStrictEqual(comparable(emptyDraft(SOURCE)));
          });
        });

        describe('exportForCopy', () => {
          it.each(['corrupt', 'lost'] as const)(
            'names a book whose stored analysis is %s, and exports the rest',
            async (damage) => {
              await store.seed(SOURCE, fullDraft());
              await hooks.damageBook(SOURCE, 'GEN', damage);

              await expect(reloadForCopy()).resolves.toStrictEqual({
                draft: comparable(fullDraftWithoutGenesis()),
                unreadableBooks: ['GEN'],
              });
            },
          );

          it('refuses an unusable draft rather than exporting it empty', async () => {
            await store.seed(SOURCE, fullDraft());
            await hooks.damageDraft(SOURCE);

            await expect((await openDraft()).exportForCopy()).rejects.toThrow();
          });

          it('refuses a draft written by a newer build', async () => {
            await hooks.storeNewerBuildDraft(SOURCE);

            await expect((await openDraft()).exportForCopy()).rejects.toThrow();
          });
        });

        describe('markClean', () => {
          it('keeps a book that could not be read as stored', async () => {
            await store.seed(SOURCE, fullDraft());
            await hooks.damageBook(SOURCE, 'GEN', 'corrupt');

            await (await openDraft()).markClean();

            await expect(reloadForCopy()).resolves.toStrictEqual({
              draft: comparable({ ...fullDraftWithoutGenesis(), dirty: false }),
              unreadableBooks: ['GEN'],
            });
          });

          it('refuses a draft written by a newer build, leaving it in place', async () => {
            await hooks.storeNewerBuildDraft(SOURCE);

            await expect((await openDraft()).markClean()).rejects.toThrow();

            await expect((await openDraft()).exportAll()).rejects.toThrow();
          });

          it('refuses an unusable draft, leaving it in place', async () => {
            await store.seed(SOURCE, fullDraft());
            await hooks.damageDraft(SOURCE);

            await expect((await openDraft()).markClean()).rejects.toThrow();

            await expect((await openDraft()).exportForCopy()).rejects.toThrow();
          });
        });

        describe('apply', () => {
          it("saves an edit to a payload linked from several books into each book's stored analysis", async () => {
            await store.seed(SOURCE, fullDraft());
            const [read] = fullAnalysis().tokenAnalyses;
            const edited = { ...read, gloss: { en: 'and then' } };

            await (
              await store.open(SOURCE)
            ).apply({
              intent: 'writeGloss',
              tokenAnalyses: updating({ before: read, after: edited }),
            });

            await hooks.damageBook(SOURCE, 'GEN', 'corrupt');
            const { draft } = await reloadForCopy();
            expect(draft.analysis.tokenAnalyses.filter(({ id }) => id === ID.taAnd)).toStrictEqual([
              unstamped(edited),
            ]);
          });

          it('stamps what it applies with the current model version', async () => {
            await (
              await store.open(SOURCE)
            ).apply({
              intent: 'stamp',
              scope: {
                before: scopeRecordOf(fullDraft()),
                after: { ...scopeRecordOf(fullDraft()), modelVersion: CURRENT_MODEL_VERSION - 1 },
              },
            });

            const { modelVersion } = await reload();

            expect(modelVersion).toBe(CURRENT_MODEL_VERSION);
          });

          it('resolves once the changes have landed even if cleanup after them fails, and a later apply finishes that cleanup', async () => {
            await store.seed(SOURCE, fullDraft());
            const restore = hooks.failCleanup(SOURCE);

            await (await openDraft()).apply(deletingExodus());
            await expect(hooks.holdsLeftovers(SOURCE)).resolves.toBe(true);

            restore();
            await expect(reload()).resolves.toStrictEqual(comparable(fullDraftWithoutExodus()));
            await (await openDraft()).apply({ intent: 'nothing' });
            await expect(hooks.holdsLeftovers(SOURCE)).resolves.toBe(false);
          });

          it('leaves a draft written by a newer build in place, refusing to apply over it', async () => {
            await hooks.storeNewerBuildDraft(SOURCE);

            await expect((await openDraft()).apply(creatingNewRecords())).rejects.toThrow();

            await expect((await openDraft()).exportAll()).rejects.toThrow();
          });
        });

        describe('apply after loading a book that could not be read', () => {
          it('refuses changes that reach the book, applying nothing', async () => {
            const repository = await loadedWithUnreadableGenesis();

            await expect(repository.apply(creatingNewRecords())).rejects.toThrow();

            await expect(reloadForCopy()).resolves.toStrictEqual({
              draft: comparable(fullDraftWithoutGenesis()),
              unreadableBooks: ['GEN'],
            });
          });

          it('applies changes elsewhere, keeping the book as stored', async () => {
            const repository = await loadedWithUnreadableGenesis();
            const changes = translatingExodus();

            await repository.apply(changes);

            await expect(reloadForCopy()).resolves.toStrictEqual({
              draft: comparable({
                ...fullDraftWithoutGenesis(),
                analysis: {
                  ...fullDraftWithoutGenesis().analysis,
                  segmentAnalyses: (changes.segmentAnalyses?.updates ?? []).map(
                    ({ after }) => after,
                  ),
                },
              }),
              unreadableBooks: ['GEN'],
            });
          });
        });
      });
    }
  });
}

/**
 * Declares the tests a read-only {@link AnalysisRepository} implementation must pass, as a Paratext
 * 9 import's does, titled with the implementation's name. Each test runs against a fresh store from
 * `createStore`.
 */
export function describeReadOnlyRepositoryConformance(
  implementationName: string,
  createStore: () => ReadOnlyConformanceStore,
): void {
  describe(`${implementationName} conforms to a read-only AnalysisRepository`, () => {
    let store: ReadOnlyConformanceStore;

    beforeEach(() => {
      store = createStore();
    });

    it('is marked read-only', async () => {
      expect((await store.openReadOnly(fullDraft())).capabilities.readOnly).toBe(true);
    });

    it('loads the analysis it was opened over', async () => {
      const repository = await store.openReadOnly(fullDraft());

      await expect(analysisLoadedBy(repository)).resolves.toStrictEqual(
        inIdOrder(fullDraft()).analysis,
      );
    });

    it('loads JSON-plain values', async () => {
      expectJsonPlain(await (await store.openReadOnly(fullDraft())).exportAll());
    });

    it('returns a draft the caller may change without changing what is stored', async () => {
      const repository = await store.openReadOnly(fullDraft());

      const { draft: loaded } = await repository.exportAll();
      loaded.analysis.tokenAnalyses[0].surfaceText = 'changed';

      await expect(analysisLoadedBy(repository)).resolves.toStrictEqual(
        inIdOrder(fullDraft()).analysis,
      );
    });

    it('answers lookups from the analysis it was opened over, with indexes that match it', async () => {
      const repository = await store.openReadOnly(fullDraft());

      await expect(
        repository.findLinksToAnalyses([ID.taAnd]).then(linkIdsOf),
      ).resolves.toStrictEqual({
        tokenAnalysisLinks: [ID.tlGenAnd, ID.tlExoAnd],
        phraseAnalysisLinks: [],
        segmentAnalysisLinks: [],
      });
      await expect(repository.checkIndexes()).resolves.toStrictEqual([]);
    });

    it('answers lookups unaffected by changes to a draft it exported', async () => {
      const repository = await store.openReadOnly(fullDraft());

      changeInPlace((await repository.exportAll()).draft);

      await expect(repository.getTokenAnalyses([ID.taAnd])).resolves.toStrictEqual([
        fullAnalysis().tokenAnalyses[0],
      ]);
    });

    it('tells the analysis it was opened over as not empty, naming no unreadable book', async () => {
      const repository = await store.openReadOnly(fullDraft());

      await expect(repository.getDraftState()).resolves.toMatchObject({
        empty: false,
        unreadableBooks: [],
      });
    });

    it('finds the payloads that no link names in the analysis it was opened over', async () => {
      const repository = await store.openReadOnly(fullDraft());

      await expect(
        repository.findUnlinkedPayloads().then(({ tokenAnalyses }) => tokenAnalyses),
      ).resolves.toStrictEqual(
        fullAnalysis().tokenAnalyses.filter(({ id }) => id === ID.taUnlinked),
      );
    });

    it('loads for copying what it loads', async () => {
      const repository = await store.openReadOnly(fullDraft());

      const { draft, unreadableBooks } = await repository.exportForCopy();

      expect(unreadableBooks).toStrictEqual([]);
      expect(inIdOrder(draft).analysis).toStrictEqual(inIdOrder(fullDraft()).analysis);
    });

    it('refuses to be marked clean', async () => {
      const repository = await store.openReadOnly(fullDraft());

      await expect(repository.markClean()).rejects.toThrow(ReadOnlyAnalysisError);
    });

    it('refuses to apply changes, leaving what it loads unchanged', async () => {
      const repository = await store.openReadOnly(fullDraft());

      await expect(repository.apply(creatingNewRecords())).rejects.toThrow(ReadOnlyAnalysisError);

      await expect(analysisLoadedBy(repository)).resolves.toStrictEqual(
        inIdOrder(fullDraft()).analysis,
      );
    });

    it("keeps apart from the source project's draft", async () => {
      await store.seed(SOURCE, exodusOnlyDraft());

      const repository = await store.openReadOnly(fullDraft());
      const translating = translatingExodus();
      await (await store.open(SOURCE)).apply(translating);

      await expect(analysisLoadedBy(repository)).resolves.toStrictEqual(
        inIdOrder(fullDraft()).analysis,
      );
      const { analysis } = exodusOnlyDraft();
      await expect(
        store.readAll(SOURCE).then((draft) => unstampedAnalysis(draft.analysis)),
      ).resolves.toStrictEqual(
        unstampedAnalysis({
          ...analysis,
          segmentAnalyses: (translating.segmentAnalyses?.updates ?? []).map(({ after }) => after),
        }),
      );
    });
  });
}
