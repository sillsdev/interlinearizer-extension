/// <reference types="jest" />

import type {
  PhraseAnalysis,
  SegmentationDelta,
  TextAnalysis,
  TokenAnalysis,
  TokenAnalysisLink,
} from 'interlinearizer';
import { resegmentBook } from 'parsers/papi/resegmentBook';
import { DraftRepository } from '../../services/draftRepository';
import {
  readBookOutline,
  readDraftEnvelope,
  readPoolBuckets,
  readSegmentPage,
  readSegmentNeedingAttention,
  readSegmentsNeedingAttention,
  readSenseRefsToReview,
  readStaleSummary,
  readTouchedPoolBuckets,
} from '../../services/sessionPages';
import type { AppliedChangeSet, ChangeSet } from '../../types/analysis-repository';
import { emptyAnalysis, emptyDraft } from '../../types/empty-factories';
import { isWordToken } from '../../types/type-guards';
import { buildBookOutline } from '../../utils/book-outline';
import { selectResolvedTokenAnalysis } from '../../utils/analysis-selectors';
import { GLOSSED_SHOWN_UNFOCUSED, glossedSuggestionEntries } from '../../utils/suggestion-engine';
import {
  creating,
  deleting,
  FIXTURE_STAMPS,
  makePhraseLink,
  makeTokenLink,
  makeVerseBook,
  memoryStorage,
  rankedPool,
  seedRepository,
  silentLogger,
  tokenRefOf,
} from '../test-helpers';

function payload(id: string, surfaceText: string): TokenAnalysis {
  return { id, ...FIXTURE_STAMPS, surfaceText, gloss: { en: id } };
}

/** The ids of `records`, sorted, since lookups promise no order. */
function idsOf(records: readonly { id: string }[] | undefined): string[] | undefined {
  return records?.map(({ id }) => id).sort();
}

async function repositoryOver(
  analysis: Partial<TextAnalysis> = {},
  segmentation: SegmentationDelta | undefined = undefined,
): Promise<DraftRepository> {
  const { storage } = memoryStorage();
  const repository = new DraftRepository(storage, 'src', silentLogger());
  await seedRepository(repository, {
    ...emptyDraft('src'),
    analysis: { ...emptyAnalysis(), ...analysis },
    ...(segmentation && { segmentation }),
  });
  return repository;
}

describe('readPoolBuckets', () => {
  it('files each approved payload under its form, ranked by how many tokens approve it', async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-b', 'word'), payload('ta-a', 'Word'), payload('ta-c', 'other')],
      tokenAnalysisLinks: [
        makeTokenLink('ta-a', 'GEN 1:1:0'),
        makeTokenLink('ta-b', 'GEN 1:2:0'),
        makeTokenLink('ta-b', 'GEN 1:3:0'),
        makeTokenLink('ta-a', 'GEN 1:4:0', { status: 'suggested' }),
        makeTokenLink('ta-c', 'GEN 1:5:0'),
      ],
    });

    const { poolBuckets } = await readPoolBuckets(repository, ['word']);

    expect(poolBuckets).toStrictEqual({
      word: [
        { analysisId: 'ta-b', frequency: 2 },
        { analysisId: 'ta-a', frequency: 1 },
      ],
    });
  });

  it('answers [] for a form no approved payload has', async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-a', 'word')],
      tokenAnalysisLinks: [makeTokenLink('ta-a', 'GEN 1:1:0', { status: 'suggested' })],
    });

    const { poolBuckets, poolAnalyses } = await readPoolBuckets(repository, ['word', 'none']);

    expect(poolBuckets).toStrictEqual({ word: [], none: [] });
    expect(poolAnalyses).toStrictEqual([]);
  });

  it("counts a token's approval once, for the link an approval tie picks", async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-a', 'word'), payload('ta-b', 'word')],
      tokenAnalysisLinks: [
        makeTokenLink('ta-a', 'GEN 1:1:0'),
        { ...makeTokenLink('ta-b', 'GEN 1:1:0'), updatedAt: '2026-02-01T00:00:00.000Z' },
      ],
    });

    const { poolBuckets } = await readPoolBuckets(repository, ['word']);

    expect(poolBuckets).toStrictEqual({ word: [{ analysisId: 'ta-b', frequency: 1 }] });
  });

  it('passes over an approved link whose payload is not stored when picking a tie', async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-a', 'word')],
      tokenAnalysisLinks: [
        makeTokenLink('ta-a', 'GEN 1:1:0'),
        { ...makeTokenLink('ta-gone', 'GEN 1:1:0'), updatedAt: '2026-02-01T00:00:00.000Z' },
      ],
    });

    const { poolBuckets } = await readPoolBuckets(repository, ['word']);

    expect(poolBuckets).toStrictEqual({ word: [{ analysisId: 'ta-a', frequency: 1 }] });
  });

  it("counts a token only toward the form of its tie-winning approval's payload", async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-a', 'word'), payload('ta-b', 'other')],
      tokenAnalysisLinks: [
        makeTokenLink('ta-a', 'GEN 1:1:0'),
        { ...makeTokenLink('ta-b', 'GEN 1:1:0'), updatedAt: '2026-02-01T00:00:00.000Z' },
      ],
    });

    const { poolBuckets, poolAnalyses } = await readPoolBuckets(repository, ['word']);

    expect(poolBuckets).toStrictEqual({ word: [] });
    expect(poolAnalyses).toStrictEqual([]);
  });

  it('returns each payload a bucket names', async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-a', 'word')],
      tokenAnalysisLinks: [makeTokenLink('ta-a', 'GEN 1:1:0')],
    });

    const { poolAnalyses } = await readPoolBuckets(repository, ['word']);

    expect(poolAnalyses).toStrictEqual([payload('ta-a', 'word')]);
  });
});

const book = makeVerseBook([
  { sid: 'GEN 29:1', text: 'Then Jacob went on his journey' },
  { sid: 'GEN 29:2', text: 'And he looked' },
  { sid: 'GEN 29:3', text: 'And thither were all the flocks gathered' },
]);
const ref = (surfaceText: string) => tokenRefOf(book, surfaceText);

/** A stored phrase payload with a stale link over `tokenRefs`, both named `id`. */
function stalePhrase(id: string, tokenRefs: string[]): Partial<TextAnalysis> {
  return {
    phraseAnalyses: [{ id, ...FIXTURE_STAMPS, surfaceText: id }],
    phraseAnalysisLinks: [{ ...makePhraseLink(id, tokenRefs), status: 'stale' }],
  };
}

function staleTranslation(segmentId: string): Partial<TextAnalysis> {
  const analysisId = `sa ${segmentId}`;
  return {
    segmentAnalyses: [{ id: analysisId, ...FIXTURE_STAMPS, surfaceText: segmentId }],
    segmentAnalysisLinks: [
      { id: `sl ${segmentId}`, analysisId, segmentId, status: 'stale', ...FIXTURE_STAMPS },
    ],
  };
}

describe('readBookOutline', () => {
  it('outlines the book, counting the orphaned free-translation cards beside each segment', async () => {
    const translations = ['GEN 29:0', 'GEN 29:2', 'GEN 29:5', 'GEN 29:6'].map(staleTranslation);
    const repository = await repositoryOver({
      segmentAnalyses: translations.flatMap((t) => t.segmentAnalyses ?? []),
      segmentAnalysisLinks: translations.flatMap((t) => t.segmentAnalysisLinks ?? []),
    });

    const outline = await readBookOutline(repository, book, book);

    expect(outline.bookRef).toBe('GEN');
    expect(outline.textVersion).toBe(book.textVersion);
    expect(outline.segments.map((segment) => segment.id)).toStrictEqual([
      'GEN 29:1',
      'GEN 29:2',
      'GEN 29:3',
    ]);
    expect(outline.segments.map((segment) => segment.orphanedCardCount)).toStrictEqual([
      1,
      undefined,
      2,
    ]);
  });
});

describe('readBookOutline boundaries', () => {
  it("names the draft's merged-away verse starts by the word that each verse begins with", async () => {
    const delta = { removedVerseStarts: [ref('And')], addedStarts: [] };
    const repository = await repositoryOver({}, delta);

    const outline = await readBookOutline(repository, resegmentBook(book, delta), book);

    expect(outline.boundaries?.formerBoundaries).toStrictEqual({ [ref('And')]: ref('And') });
  });

  it('names the verse starts that no merge can remove', async () => {
    const repository = await repositoryOver();

    const outline = await readBookOutline(repository, book, book);

    expect(outline.boundaries?.unmergeableStarts).toStrictEqual([ref('Then')]);
  });

  it('names the boundaries that the text no longer carries', async () => {
    const delta = {
      removedVerseStarts: [],
      addedStarts: [{ tokenRef: ref('he'), surfaceText: 'made' }],
    };
    const repository = await repositoryOver({}, delta);

    const outline = await readBookOutline(repository, resegmentBook(book, delta), book);

    expect(outline.boundaries?.lostBoundaries).toStrictEqual([ref('he')]);
  });

  it("leaves out another book's boundaries", async () => {
    const delta = {
      removedVerseStarts: ['EXO 1:2:0'],
      addedStarts: [{ tokenRef: 'EXO 1:1:1', surfaceText: 'gone' }],
    };
    const repository = await repositoryOver({}, delta);

    const outline = await readBookOutline(repository, book, book);

    expect(outline.boundaries).toStrictEqual({
      formerBoundaries: {},
      unmergeableStarts: [ref('Then')],
      lostBoundaries: [],
    });
  });
});

describe('readBookOutline stale flags', () => {
  it('flags each segment holding a stale gloss of a stored payload', async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-and', 'And')],
      tokenAnalysisLinks: [
        makeTokenLink('ta-and', ref('And'), { status: 'stale' }),
        makeTokenLink('ta-and', ref('flocks')),
        makeTokenLink('ta-gone', ref('Then'), { status: 'stale' }),
      ],
    });

    const outline = await readBookOutline(repository, book, book);

    expect(outline.segments.map((segment) => segment.hasStaleGloss)).toStrictEqual([
      undefined,
      true,
      undefined,
    ]);
  });

  it('flags the segment where each stale phrase of a stored payload is placed', async () => {
    const placed = stalePhrase('pl-placed', [ref('flocks'), ref('he')]);
    const repository = await repositoryOver({
      phraseAnalyses: placed.phraseAnalyses,
      phraseAnalysisLinks: [
        ...(placed.phraseAnalysisLinks ?? []),
        { ...makePhraseLink('pl-gone', [ref('Then'), ref('Jacob')]), status: 'stale' },
      ],
    });

    const outline = await readBookOutline(repository, book, book);

    expect(outline.segments.map((segment) => segment.hasStaleGloss)).toStrictEqual([
      undefined,
      true,
      undefined,
    ]);
  });

  it('flags no segment for a stale phrase whose first token is now punctuation and whose words are gone', async () => {
    const original = makeVerseBook([{ sid: 'GEN 29:1', text: 'Alpha beta' }]);
    const edited = makeVerseBook([{ sid: 'GEN 29:1', text: '"New' }]);
    const repository = await repositoryOver(
      stalePhrase('pl', [tokenRefOf(original, 'Alpha'), tokenRefOf(original, 'beta')]),
    );

    const outline = await readBookOutline(repository, edited, edited);

    expect(outline.segments.map((segment) => segment.hasStaleGloss)).toStrictEqual([undefined]);
  });

  it('flags each segment showing a stale free translation, an orphaned card included', async () => {
    const translations = ['GEN 29:0', 'GEN 29:5'].map(staleTranslation);
    const repository = await repositoryOver({
      segmentAnalyses: translations.flatMap((t) => t.segmentAnalyses ?? []),
      segmentAnalysisLinks: translations.flatMap((t) => t.segmentAnalysisLinks ?? []),
    });

    const outline = await readBookOutline(repository, book, book);

    expect(outline.segments.map((segment) => segment.hasStaleFreeTranslation)).toStrictEqual([
      true,
      undefined,
      true,
    ]);
  });
});

describe('readDraftEnvelope', () => {
  it("lists the draft's own record without its boundaries, with its unsaved mark", async () => {
    const { storage } = memoryStorage();
    const repository = new DraftRepository(storage, 'src', silentLogger());
    await seedRepository(repository, {
      ...emptyDraft('src'),
      analysisLanguages: ['en'],
      dirty: true,
      segmentation: { removedVerseStarts: ['GEN 29:2:0'], addedStarts: [] },
    });

    const envelope = await readDraftEnvelope(repository, 'fr');

    expect(envelope).toMatchObject({
      sourceProjectId: 'src',
      analysisLanguages: ['en'],
      dirty: true,
    });
    expect(envelope).not.toHaveProperty('segmentation');
    expect(envelope).not.toHaveProperty('analysis');
  });

  it('lists the given language for a draft that lists none', async () => {
    const repository = await repositoryOver();

    await expect(readDraftEnvelope(repository, 'fr')).resolves.toMatchObject({
      analysisLanguages: ['fr'],
    });
  });
});

describe('readStaleSummary', () => {
  it("lists each place in the book where a stored payload's link went stale, once", async () => {
    const stale: { status: 'stale' } = { status: 'stale' };
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-and', 'And'), payload('ta-flocks', 'flocks')],
      tokenAnalysisLinks: [
        makeTokenLink('ta-and', ref('And'), { ...stale, id: 'tl-1' }),
        makeTokenLink('ta-and', ref('And'), { ...stale, id: 'tl-2' }),
        makeTokenLink('ta-flocks', ref('flocks'), stale),
        makeTokenLink('ta-flocks', ref('Jacob')),
        makeTokenLink('ta-gone', ref('he'), stale),
        makeTokenLink('ta-and', 'EXO 1:1:0', stale),
      ],
    });

    const summary = await readStaleSummary(repository, book);

    expect(summary.glosses).toStrictEqual([
      { analysisId: 'ta-and', tokenRef: ref('And') },
      { analysisId: 'ta-flocks', tokenRef: ref('flocks') },
    ]);
  });

  it('lists a place whose token the book no longer holds after those it holds', async () => {
    const stale: { status: 'stale' } = { status: 'stale' };
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-gone', 'lost'), payload('ta-and', 'And')],
      tokenAnalysisLinks: [
        makeTokenLink('ta-gone', 'GEN 29:9:0', stale),
        makeTokenLink('ta-and', ref('And'), stale),
      ],
    });

    const summary = await readStaleSummary(repository, book);

    expect(summary.glosses).toStrictEqual([
      { analysisId: 'ta-and', tokenRef: ref('And') },
      { analysisId: 'ta-gone', tokenRef: 'GEN 29:9:0' },
    ]);
  });

  it("lists each stored payload's stale phrase link at its first token in the book, in document order", async () => {
    const later = stalePhrase('pl-later', [ref('flocks'), ref('he')]);
    const earlier = stalePhrase('pl-earlier', ['GEN 29:9:0', ref('went')]);
    const repository = await repositoryOver({
      phraseAnalyses: [...(later.phraseAnalyses ?? []), ...(earlier.phraseAnalyses ?? [])],
      phraseAnalysisLinks: [
        ...(later.phraseAnalysisLinks ?? []),
        ...(earlier.phraseAnalysisLinks ?? []),
        { ...makePhraseLink('pl-gone', [ref('Then'), ref('Jacob')]), status: 'stale' },
      ],
    });

    const summary = await readStaleSummary(repository, book);

    expect(summary.phrases).toStrictEqual([
      { linkId: 'pl-earlier', tokenRef: ref('went') },
      { linkId: 'pl-later', tokenRef: ref('he') },
    ]);
  });

  it('lists a stale phrase holding no token of the book after those holding some', async () => {
    const gone = stalePhrase('pl-gone', ['GEN 29:9:0', 'GEN 29:9:1']);
    const held = stalePhrase('pl-held', [ref('flocks')]);
    const repository = await repositoryOver({
      phraseAnalyses: [...(gone.phraseAnalyses ?? []), ...(held.phraseAnalyses ?? [])],
      phraseAnalysisLinks: [
        ...(gone.phraseAnalysisLinks ?? []),
        ...(held.phraseAnalysisLinks ?? []),
      ],
    });

    const summary = await readStaleSummary(repository, book);

    expect(summary.phrases).toStrictEqual([
      { linkId: 'pl-held', tokenRef: ref('flocks') },
      { linkId: 'pl-gone', tokenRef: 'GEN 29:9:0' },
    ]);
  });

  it('lists each stale free translation with the segment showing it or shown beside, in document order', async () => {
    const translations = ['GEN 29:5', ref('he'), 'GEN 29:2', 'GEN 29:0'].map(staleTranslation);
    const repository = await repositoryOver({
      segmentAnalyses: translations.flatMap((t) => t.segmentAnalyses ?? []),
      segmentAnalysisLinks: translations.flatMap((t) => t.segmentAnalysisLinks ?? []),
    });

    const summary = await readStaleSummary(repository, book);

    expect(summary.freeTranslations).toStrictEqual([
      { analysisId: 'sa GEN 29:0', segmentId: 'GEN 29:1' },
      { analysisId: 'sa GEN 29:2', segmentId: 'GEN 29:2' },
      { analysisId: `sa ${ref('he')}`, segmentId: 'GEN 29:2' },
      { analysisId: 'sa GEN 29:5', segmentId: 'GEN 29:3' },
    ]);
  });
});

describe('readSegmentsNeedingAttention', () => {
  const shortBook = makeVerseBook([
    { sid: 'GEN 29:1', text: 'Alpha beta.' },
    { sid: 'GEN 29:2', text: 'Gamma.' },
    { sid: 'GEN 29:3', text: 'Delta' },
  ]);
  const at = (surfaceText: string) => tokenRefOf(shortBook, surfaceText);
  const approving = (
    ...words: string[]
  ): { tokenAnalyses: TokenAnalysis[]; tokenAnalysisLinks: TokenAnalysisLink[] } => ({
    tokenAnalyses: words.map((word) => payload(`ta-${word}`, word)),
    tokenAnalysisLinks: words.map((word) => makeTokenLink(`ta-${word}`, at(word))),
  });
  /** Approves every word, Delta through `deltaAnalysis`. */
  const approvingDeltaWith = (deltaAnalysis: TokenAnalysis) => {
    const approved = approving('Alpha', 'beta', 'Gamma');
    return {
      tokenAnalyses: [...approved.tokenAnalyses, deltaAnalysis],
      tokenAnalysisLinks: [
        ...approved.tokenAnalysisLinks,
        makeTokenLink(deltaAnalysis.id, at('Delta')),
      ],
    };
  };

  const deltaSense = { authority: 'x-test', senseId: 'sense-delta' };
  const deltaWithSense: TokenAnalysis = {
    id: 'ta-Delta',
    ...FIXTURE_STAMPS,
    surfaceText: 'Delta',
    glossSenseRef: deltaSense,
  };
  const phraseSense = { authority: 'x-test', senseId: 'sense-ab' };

  /** Approves Gamma and Delta, and Alpha and beta through one phrase carrying `fields`. */
  const approvingAlphaBetaAsPhrase = (fields: Partial<PhraseAnalysis>) => ({
    ...approving('Gamma', 'Delta'),
    phraseAnalyses: [{ id: 'pa-ab', ...FIXTURE_STAMPS, surfaceText: 'Alpha beta', ...fields }],
    phraseAnalysisLinks: [makePhraseLink('pa-ab', [at('Alpha'), at('beta')])],
  });

  it('lists each segment holding a word with no approved analysis, naming its first such word', async () => {
    const repository = await repositoryOver(approving('Alpha', 'Gamma'));

    const segments = await readSegmentsNeedingAttention(repository, shortBook, 'en', []);

    expect(segments).toStrictEqual([
      { segmentId: 'GEN 29:1', tokenRef: at('beta') },
      { segmentId: 'GEN 29:3', tokenRef: at('Delta') },
    ]);
  });

  it('lists none when every word is approved, punctuation needing no analysis', async () => {
    const repository = await repositoryOver(approving('Alpha', 'beta', 'Gamma', 'Delta'));

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([]);
  });

  it('takes a word whose only link is not approved as needing attention', async () => {
    const approved = approving('Alpha', 'beta', 'Gamma');
    const repository = await repositoryOver({
      tokenAnalyses: [...approved.tokenAnalyses, payload('ta-Delta', 'Delta')],
      tokenAnalysisLinks: [
        ...approved.tokenAnalysisLinks,
        makeTokenLink('ta-Delta', at('Delta'), { status: 'suggested' }),
      ],
    });

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:3', tokenRef: at('Delta') },
    ]);
  });

  it('takes a word whose approved payload is not stored as needing attention', async () => {
    const approved = approving('Alpha', 'beta', 'Gamma');
    const repository = await repositoryOver({
      ...approved,
      tokenAnalysisLinks: [...approved.tokenAnalysisLinks, makeTokenLink('ta-gone', at('Delta'))],
    });

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:3', tokenRef: at('Delta') },
    ]);
  });

  it('takes a word approved with no gloss in the analysis language as needing attention', async () => {
    const repository = await repositoryOver(
      approvingDeltaWith({ ...payload('ta-Delta', 'Delta'), gloss: { fr: 'delta' } }),
    );

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:3', tokenRef: at('Delta') },
    ]);
  });

  it('takes a word approved with no gloss of its own and a sense whose gloss the view shows as needing no attention', async () => {
    const repository = await repositoryOver(approvingDeltaWith(deltaWithSense));

    expect(
      await readSegmentsNeedingAttention(repository, shortBook, 'en', [deltaSense]),
    ).toStrictEqual([]);
  });

  it('takes a word approved with no gloss of its own and a sense whose gloss the view does not show as needing attention', async () => {
    const repository = await repositoryOver(approvingDeltaWith(deltaWithSense));

    expect(
      await readSegmentsNeedingAttention(repository, shortBook, 'en', [
        { authority: 'x-test', senseId: 'sense-other' },
      ]),
    ).toStrictEqual([{ segmentId: 'GEN 29:3', tokenRef: at('Delta') }]);
  });

  it('takes the words of an approved phrase glossed in the analysis language as needing no attention', async () => {
    const repository = await repositoryOver(approvingAlphaBetaAsPhrase({ gloss: { en: 'ab' } }));

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([]);
  });

  it('takes a word of an approved phrase with no gloss in the analysis language as needing attention', async () => {
    const repository = await repositoryOver(approvingAlphaBetaAsPhrase({ gloss: { fr: 'ab' } }));

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:1', tokenRef: at('Alpha') },
    ]);
  });

  it('takes the words of an approved phrase with no gloss of its own and a sense whose gloss the view shows as needing no attention', async () => {
    const repository = await repositoryOver(approvingAlphaBetaAsPhrase({ senseRef: phraseSense }));

    expect(
      await readSegmentsNeedingAttention(repository, shortBook, 'en', [phraseSense]),
    ).toStrictEqual([]);
  });

  it('takes a word of an approved phrase with no gloss of its own and a sense whose gloss the view does not show as needing attention', async () => {
    const repository = await repositoryOver(approvingAlphaBetaAsPhrase({ senseRef: phraseSense }));

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:1', tokenRef: at('Alpha') },
    ]);
  });

  it('lists an approved segment showing a stale gloss, naming the word showing it', async () => {
    const approved = approving('Alpha', 'beta', 'Gamma', 'Delta');
    const repository = await repositoryOver({
      ...approved,
      tokenAnalysisLinks: [
        ...approved.tokenAnalysisLinks,
        makeTokenLink('ta-Alpha', at('beta'), { status: 'stale' }),
      ],
    });

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:1', tokenRef: at('beta') },
    ]);
  });

  it('lists an approved segment showing a stale gloss only on punctuation, naming no token', async () => {
    const approved = approving('Alpha', 'beta', 'Gamma', 'Delta');
    const repository = await repositoryOver({
      ...approved,
      tokenAnalysisLinks: [
        ...approved.tokenAnalysisLinks,
        makeTokenLink('ta-Gamma', at('.'), { status: 'stale' }),
      ],
    });

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:1' },
    ]);
  });

  it('lists an approved segment showing a stale phrase, naming its first word', async () => {
    const repository = await repositoryOver({
      ...approving('Alpha', 'beta', 'Gamma', 'Delta'),
      ...stalePhrase('pl-stale', [at('Alpha'), at('beta')]),
    });

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:1', tokenRef: at('Alpha') },
    ]);
  });

  it('names the word with no approved analysis ahead of an earlier word showing a stale gloss', async () => {
    const approved = approving('Alpha', 'Gamma', 'Delta');
    const repository = await repositoryOver({
      ...approved,
      tokenAnalysisLinks: [
        ...approved.tokenAnalysisLinks,
        makeTokenLink('ta-Gamma', at('Alpha'), { status: 'stale' }),
      ],
    });

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:1', tokenRef: at('beta') },
    ]);
  });

  it('lists an approved segment showing only a stale free translation, marking it as such', async () => {
    const repository = await repositoryOver({
      ...approving('Alpha', 'beta', 'Gamma', 'Delta'),
      ...staleTranslation('GEN 29:3'),
    });

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:3', staleFreeTranslationOnly: true },
    ]);
  });

  it('lists an approved segment showing both a stale gloss and a stale free translation as for the gloss', async () => {
    const approved = approving('Alpha', 'beta', 'Gamma', 'Delta');
    const repository = await repositoryOver({
      ...approved,
      tokenAnalysisLinks: [
        ...approved.tokenAnalysisLinks,
        makeTokenLink('ta-Alpha', at('Delta'), { status: 'stale' }),
      ],
      ...staleTranslation('GEN 29:3'),
    });

    expect(await readSegmentsNeedingAttention(repository, shortBook, 'en', [])).toStrictEqual([
      { segmentId: 'GEN 29:3', tokenRef: at('Delta') },
    ]);
  });
});

describe('readSenseRefsToReview', () => {
  const shortBook = makeVerseBook([{ sid: 'GEN 29:1', text: 'Alpha beta gamma' }]);
  const at = (surfaceText: string) => tokenRefOf(shortBook, surfaceText);
  const senseA = { authority: 'x-test', senseId: 'sense-a' };
  const senseB = { authority: 'x-test', senseId: 'sense-b' };
  const senseG = { authority: 'x-test', senseId: 'sense-g' };
  const tokenAnalysis = (id: string, surfaceText: string, fields: Partial<TokenAnalysis>) => ({
    id,
    ...FIXTURE_STAMPS,
    surfaceText,
    ...fields,
  });

  it('lists the sense of an approved token analysis or phrase storing no gloss in the language', async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [
        tokenAnalysis('ta-Alpha', 'Alpha', { glossSenseRef: senseA }),
        tokenAnalysis('ta-beta', 'beta', { glossSenseRef: senseB, gloss: { fr: 'b' } }),
      ],
      tokenAnalysisLinks: [
        makeTokenLink('ta-Alpha', at('Alpha')),
        makeTokenLink('ta-beta', at('beta')),
      ],
      phraseAnalyses: [{ id: 'pa-g', ...FIXTURE_STAMPS, surfaceText: 'gamma', senseRef: senseG }],
      phraseAnalysisLinks: [makePhraseLink('pa-g', [at('gamma')])],
    });

    expect(await readSenseRefsToReview(repository, shortBook, 'en')).toStrictEqual([
      senseA,
      senseB,
      senseG,
    ]);
  });

  it('lists a sense that several approved analyses name once', async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [
        tokenAnalysis('ta-Alpha', 'Alpha', { glossSenseRef: senseA }),
        tokenAnalysis('ta-beta', 'beta', { glossSenseRef: senseA }),
      ],
      tokenAnalysisLinks: [
        makeTokenLink('ta-Alpha', at('Alpha')),
        makeTokenLink('ta-beta', at('beta')),
      ],
    });

    expect(await readSenseRefsToReview(repository, shortBook, 'en')).toStrictEqual([senseA]);
  });

  it('passes over a sense whose analysis stores a gloss in the language', async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [
        tokenAnalysis('ta-Alpha', 'Alpha', { glossSenseRef: senseA, gloss: { en: 'a' } }),
      ],
      tokenAnalysisLinks: [makeTokenLink('ta-Alpha', at('Alpha'))],
    });

    expect(await readSenseRefsToReview(repository, shortBook, 'en')).toStrictEqual([]);
  });

  it('passes over a sense whose analysis is not approved', async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [tokenAnalysis('ta-Alpha', 'Alpha', { glossSenseRef: senseA })],
      tokenAnalysisLinks: [makeTokenLink('ta-Alpha', at('Alpha'), { status: 'suggested' })],
    });

    expect(await readSenseRefsToReview(repository, shortBook, 'en')).toStrictEqual([]);
  });
});

describe('readSegmentNeedingAttention', () => {
  const shortBook = makeVerseBook([
    { sid: 'GEN 29:1', text: 'Alpha' },
    { sid: 'GEN 29:2', text: 'Gamma' },
    { sid: 'GEN 29:3', text: 'Delta' },
  ]);
  const at = (surfaceText: string) => tokenRefOf(shortBook, surfaceText);
  const verse = (verseNum: number) => ({ book: 'GEN', chapterNum: 29, verseNum });
  const outlineSegment = (index: number) =>
    buildBookOutline(shortBook, shortBook.segments).segments[index];
  /** A draft approving only Gamma, so that verses 1 and 3 need attention. */
  const approvingGamma = () =>
    repositoryOver({
      tokenAnalyses: [payload('ta-Gamma', 'Gamma')],
      tokenAnalysisLinks: [makeTokenLink('ta-Gamma', at('Gamma'))],
    });

  it("lands on the nearest segment needing attention after the reader's verse, naming its word", async () => {
    const repository = await approvingGamma();

    const target = await readSegmentNeedingAttention(repository, shortBook, 'en', [], {
      direction: 'next',
      scrRef: verse(2),
    });

    expect(target).toStrictEqual({ segment: outlineSegment(2), tokenRef: at('Delta') });
  });

  it("lands on the nearest segment needing attention before the reader's verse", async () => {
    const repository = await approvingGamma();

    const target = await readSegmentNeedingAttention(repository, shortBook, 'en', [], {
      direction: 'previous',
      scrRef: verse(2),
    });

    expect(target?.segment.id).toBe('GEN 29:1');
  });

  it('starts from the segment the last jump landed on, ahead of the focused token', async () => {
    const repository = await approvingGamma();

    const target = await readSegmentNeedingAttention(repository, shortBook, 'en', [], {
      direction: 'next',
      scrRef: verse(1),
      focusedTokenRef: at('Alpha'),
      landedSegmentId: 'GEN 29:3',
    });

    expect(target).toBeUndefined();
  });
});

describe('readSegmentPage', () => {
  it("serves the range's segments with the links on them and the payloads those name", async () => {
    const phrase = makePhraseLink('pl-and', [ref('And'), ref('he')]);
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-and', 'And'), payload('ta-he', 'he'), payload('ta-then', 'Then')],
      tokenAnalysisLinks: [
        makeTokenLink('ta-and', ref('And')),
        makeTokenLink('ta-he', ref('he'), { status: 'suggested' }),
        makeTokenLink('ta-then', ref('Then')),
      ],
      phraseAnalyses: [{ id: 'pl-and', ...FIXTURE_STAMPS, surfaceText: 'And he looked' }],
      phraseAnalysisLinks: [phrase, makePhraseLink('pl-then', [ref('Then'), ref('Jacob')])],
      segmentAnalyses: [
        { id: 'sa-2', ...FIXTURE_STAMPS, surfaceText: 'And he looked' },
        { id: 'sa-1', ...FIXTURE_STAMPS, surfaceText: 'Then Jacob went on his journey' },
      ],
      segmentAnalysisLinks: [
        {
          id: 'sl-2',
          analysisId: 'sa-2',
          segmentId: 'GEN 29:2',
          status: 'approved',
          ...FIXTURE_STAMPS,
        },
        {
          id: 'sl-1',
          analysisId: 'sa-1',
          segmentId: 'GEN 29:1',
          status: 'approved',
          ...FIXTURE_STAMPS,
        },
      ],
    });

    const page = await readSegmentPage(repository, book, 1, 2, 'en');

    expect(page.start).toBe(1);
    expect(page.textVersion).toBe(book.textVersion);
    expect(page.segments).toStrictEqual([book.segments[1]]);
    const { analysis } = page;
    expect(idsOf(analysis?.tokenAnalysisLinks)).toStrictEqual(
      idsOf([
        makeTokenLink('ta-he', ref('he'), { status: 'suggested' }),
        makeTokenLink('ta-and', ref('And')),
      ]),
    );
    expect(idsOf(analysis?.tokenAnalyses)).toStrictEqual(['ta-and', 'ta-he']);
    expect(analysis?.phraseAnalysisLinks).toStrictEqual([phrase]);
    expect(idsOf(analysis?.phraseAnalyses)).toStrictEqual(['pl-and']);
    expect(idsOf(analysis?.segmentAnalysisLinks)).toStrictEqual(['sl-2']);
    expect(idsOf(analysis?.segmentAnalyses)).toStrictEqual(['sa-2']);
    expect(analysis?.poolBuckets).toStrictEqual({
      and: [{ analysisId: 'ta-and', frequency: 1 }],
      he: [],
      looked: [],
    });
  });

  it('spans each phrase touching the range with every member the book holds, wherever it sits', async () => {
    const phrase = makePhraseLink('pl', [ref('And'), ref('flocks'), 'GEN 29:9:0']);
    const repository = await repositoryOver({
      phraseAnalyses: [{ id: 'pl', ...FIXTURE_STAMPS, surfaceText: 'And flocks' }],
      phraseAnalysisLinks: [phrase, makePhraseLink('pl-then', [ref('Then'), ref('went')])],
    });
    const flocks = book.segments[2].tokens.find((token) => token.surfaceText === 'flocks');

    const page = await readSegmentPage(repository, book, 1, 2, 'en');

    expect(page.analysis?.phraseSpans).toStrictEqual({
      pl: [
        { token: book.segments[1].tokens[0], segmentId: 'GEN 29:2', docOrder: 6 },
        { token: flocks, segmentId: 'GEN 29:3', docOrder: 14, gapText: ' ' },
      ],
    });
  });

  describe('pool payloads', () => {
    async function payloadIdsOnPage(
      analysis: Partial<TextAnalysis>,
      analysisLanguage = 'en',
    ): Promise<string[] | undefined> {
      const repository = await repositoryOver(analysis);
      const page = await readSegmentPage(repository, book, 1, 2, analysisLanguage);
      return idsOf(page.analysis?.tokenAnalyses);
    }

    it('sends a bucket only up to its second payload glossed in the language read', async () => {
      const ids = await payloadIdsOnPage(rankedPool('looked', { a: 'en', b: 'en', c: 'en' }));

      expect(ids).toStrictEqual(['a', 'b']);
    });

    it('counts glosses in the language read, not in others', async () => {
      const ids = await payloadIdsOnPage(
        rankedPool('looked', { a: 'en', b: 'fr', c: 'en', d: 'fr' }),
        'fr',
      );

      expect(ids).toStrictEqual(['a', 'b', 'c', 'd']);
    });

    it('passes over a payload that the token rejected', async () => {
      const bucket = rankedPool('looked', { a: 'en', b: 'en', c: 'en' });
      const ids = await payloadIdsOnPage({
        ...bucket,
        tokenAnalysisLinks: [
          ...bucket.tokenAnalysisLinks,
          makeTokenLink('a', ref('looked'), { status: 'rejected' }),
        ],
      });

      expect(ids).toStrictEqual(['a', 'b', 'c']);
    });

    it('passes over the payload that the token approved', async () => {
      // `b`'s approval here ties it with `a`, which keeps its rank by id.
      const bucket = rankedPool('looked', { a: 'en', b: 'en', c: 'en', d: 'en' });
      const ids = await payloadIdsOnPage({
        ...bucket,
        tokenAnalysisLinks: [...bucket.tokenAnalysisLinks, makeTokenLink('b', ref('looked'))],
      });

      expect(ids).toStrictEqual(['a', 'b', 'c']);
    });

    const mixedBucket = rankedPool('looked', { a: 'en', b: 'fr', c: 'en', d: 'en' });
    it.each<[string, Partial<TextAnalysis>]>([
      ['a bucket alone', mixedBucket],
      [
        'a rejected payload',
        {
          ...mixedBucket,
          tokenAnalysisLinks: [
            ...mixedBucket.tokenAnalysisLinks,
            makeTokenLink('a', ref('looked'), { status: 'rejected' }),
          ],
        },
      ],
      [
        'an approved payload',
        {
          ...mixedBucket,
          tokenAnalysisLinks: [
            ...mixedBucket.tokenAnalysisLinks,
            makeTokenLink('c', ref('looked')),
          ],
        },
      ],
    ])(
      'sends each suggestion that the chip shows before focus, given %s',
      async (_name, analysis) => {
        const repository = await repositoryOver(analysis);
        const page = await readSegmentPage(repository, book, 1, 2, 'en');
        const whole = { analysis: { ...emptyAnalysis(), ...analysis }, analysisLanguage: 'en' };
        const shown = page.segments
          .flatMap(({ tokens }) => tokens)
          .filter(isWordToken)
          .flatMap(({ ref: tokenRef, surfaceText }) =>
            glossedSuggestionEntries(
              selectResolvedTokenAnalysis(whole, tokenRef, surfaceText),
              'en',
            )
              .slice(0, GLOSSED_SHOWN_UNFOCUSED)
              .map(({ id }) => id),
          );

        expect(shown).not.toHaveLength(0);
        expect(idsOf(page.analysis?.tokenAnalyses)).toStrictEqual(expect.arrayContaining(shown));
      },
    );
  });

  describe('stale free translations', () => {
    async function pageWith(segmentId: string, start: number) {
      const repository = await repositoryOver(staleTranslation(segmentId));
      return (await readSegmentPage(repository, book, start, start + 1, 'en')).analysis;
    }

    it('files one whose segment stands under that segment', async () => {
      const analysis = await pageWith('GEN 29:2', 1);

      expect(analysis?.staleFreeTranslations).toStrictEqual({
        bySegment: { 'GEN 29:2': ['sl GEN 29:2'] },
        orphanedAfter: {},
        orphanedAhead: [],
      });
      expect(idsOf(analysis?.segmentAnalysisLinks)).toStrictEqual(['sl GEN 29:2']);
    });

    it('files one whose segment has vanished under the segment covering its place, with its link and payload', async () => {
      const analysis = await pageWith(ref('he'), 1);

      expect(analysis?.staleFreeTranslations.bySegment).toStrictEqual({
        'GEN 29:2': [`sl ${ref('he')}`],
      });
      expect(idsOf(analysis?.segmentAnalysisLinks)).toStrictEqual([`sl ${ref('he')}`]);
      expect(idsOf(analysis?.segmentAnalyses)).toStrictEqual([`sa ${ref('he')}`]);
    });

    it('orphans one whose verse the book lacks after the segment ending the verse before', async () => {
      const analysis = await pageWith('GEN 29:5', 2);

      expect(analysis?.staleFreeTranslations).toStrictEqual({
        bySegment: {},
        orphanedAfter: { 'GEN 29:3': ['sl GEN 29:5'] },
        orphanedAhead: [],
      });
      expect(idsOf(analysis?.segmentAnalyses)).toStrictEqual(['sa GEN 29:5']);
    });

    it('lists one orphaned ahead of every verse only on the first page', async () => {
      expect((await pageWith('GEN 29:0', 0))?.staleFreeTranslations.orphanedAhead).toStrictEqual([
        'sl GEN 29:0',
      ]);
      expect((await pageWith('GEN 29:0', 1))?.staleFreeTranslations.orphanedAhead).toStrictEqual(
        [],
      );
    });

    it('leaves out one placed outside the range', async () => {
      const analysis = await pageWith('GEN 29:5', 1);

      expect(analysis?.staleFreeTranslations).toStrictEqual({
        bySegment: {},
        orphanedAfter: {},
        orphanedAhead: [],
      });
      expect(analysis?.segmentAnalysisLinks).toStrictEqual([]);
    });

    it('names each placement of a shared payload by its own link', async () => {
      const shared = staleTranslation('GEN 29:1');
      const repository = await repositoryOver({
        segmentAnalyses: shared.segmentAnalyses,
        segmentAnalysisLinks: [
          ...(shared.segmentAnalysisLinks ?? []),
          ...(staleTranslation('GEN 29:5').segmentAnalysisLinks ?? []).map((link) => ({
            ...link,
            analysisId: 'sa GEN 29:1',
          })),
        ],
      });

      const { analysis } = await readSegmentPage(repository, book, 0, 3, 'en');

      expect(analysis?.staleFreeTranslations).toStrictEqual({
        bySegment: { 'GEN 29:1': ['sl GEN 29:1'] },
        orphanedAfter: { 'GEN 29:3': ['sl GEN 29:5'] },
        orphanedAhead: [],
      });
      expect(idsOf(analysis?.segmentAnalyses)).toStrictEqual(['sa GEN 29:1']);
    });

    it('leaves out the link of a shared payload placed outside the range', async () => {
      const shared = staleTranslation('GEN 29:1');
      const repository = await repositoryOver({
        segmentAnalyses: shared.segmentAnalyses,
        segmentAnalysisLinks: [
          ...(shared.segmentAnalysisLinks ?? []),
          ...(staleTranslation('GEN 29:3').segmentAnalysisLinks ?? []).map((link) => ({
            ...link,
            analysisId: 'sa GEN 29:1',
          })),
        ],
      });

      const { analysis } = await readSegmentPage(repository, book, 0, 1, 'en');

      expect(idsOf(analysis?.segmentAnalysisLinks)).toStrictEqual(['sl GEN 29:1']);
    });

    it('leaves out one whose payload is not stored', async () => {
      const { segmentAnalysisLinks } = staleTranslation(ref('he'));
      const repository = await repositoryOver({ segmentAnalysisLinks });

      const page = await readSegmentPage(repository, book, 1, 2, 'en');

      expect(page.analysis?.staleFreeTranslations.bySegment).toStrictEqual({});
      expect(page.analysis?.segmentAnalysisLinks).toStrictEqual([]);
    });
  });
});

describe('readTouchedPoolBuckets', () => {
  it('reads the bucket of each form whose payload or token link the change put or restored', async () => {
    const repository = await repositoryOver({
      tokenAnalyses: [payload('ta-and', 'And'), payload('ta-flocks', 'flocks')],
      tokenAnalysisLinks: [
        makeTokenLink('ta-and', ref('And')),
        makeTokenLink('ta-flocks', ref('flocks')),
      ],
    });
    const approved = makeTokenLink('ta-flocks', ref('flocks'));
    const changes: AppliedChangeSet = {
      intent: 'x',
      tokenAnalyses: { puts: [], deletes: ['ta-gone'], removed: [payload('ta-gone', 'Then')] },
      tokenAnalysisLinks: { puts: [approved], deletes: [] },
    };
    const inverse: ChangeSet = {
      intent: 'x',
      tokenAnalyses: creating([payload('ta-gone', 'Then')]),
      tokenAnalysisLinks: deleting([approved]),
    };

    const { poolBuckets, poolAnalyses } = await readTouchedPoolBuckets(repository, {
      changes,
      inverse,
    });

    expect(poolBuckets).toStrictEqual({
      flocks: [{ analysisId: 'ta-flocks', frequency: 1 }],
      then: [],
    });
    expect(poolAnalyses).toStrictEqual([payload('ta-flocks', 'flocks')]);
  });

  it('reads none for a change touching no token payload or link', async () => {
    const repository = await repositoryOver();

    const read = await readTouchedPoolBuckets(repository, {
      changes: { intent: 'x' },
      inverse: { intent: 'x' },
    });

    expect(read).toStrictEqual({ poolBuckets: {}, poolAnalyses: [] });
  });
});
