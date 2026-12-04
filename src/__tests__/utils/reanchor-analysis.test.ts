/// <reference types="jest" />

import type {
  Book,
  PhraseAnalysisLink,
  TextAnalysis,
  TokenAnalysisLink,
  TokenSnapshot,
} from 'interlinearizer';
import type { DraftContent } from '../../types/draft-content';
import type { ChangeSet } from '../../types/analysis-repository';
import { reanchorAnalysisToBook, withFormCounts } from '../../utils/reanchor-analysis';
import type { BookPass } from '../../types/book-pass';
import { resegmentBook } from '../../parsers/papi/resegmentBook';
import { mergeSegments, reanchorSegmentation } from '../../utils/segmentation';
import { emptyAnalysis } from '../../types/empty-factories';
import { expectHostReanchor } from '../host-reanchor';
import {
  creating,
  FIXTURE_STAMPS,
  makePhraseLink,
  makeTokenLink,
  makeVerseBook,
  updating,
} from '../test-helpers';

/**
 * The stamp a re-anchor writes in these tests. Distinct from `FIXTURE_STAMPS` so an assertion on
 * `updatedAt` tells a refreshed link from an untouched one.
 */
const REANCHOR_STAMP = '2026-02-01T00:00:00.000Z';

/** Re-anchors `analysis` to `book`, checking that the changes the host stages give the same. */
function reanchor(
  analysis: TextAnalysis,
  book: Book,
  storedSplits: TokenSnapshot[] = [],
): TextAnalysis {
  const pass: BookPass<DraftContent> = (content) => ({
    analysis: reanchorAnalysisToBook(content.analysis, book, REANCHOR_STAMP, storedSplits),
    segmentation: content.segmentation,
  });
  const reanchored = pass({ analysis, segmentation: undefined });
  expectHostReanchor({ analysis, segmentation: undefined }, book.bookRef, pass, reanchored);
  return reanchored.analysis;
}

/** Seeds a `TextAnalysis` carrying just the given token links. */
function analysisWithTokenLinks(links: TokenAnalysisLink[]): TextAnalysis {
  return { ...emptyAnalysis(), tokenAnalysisLinks: links };
}

/**
 * Seeds a `TextAnalysis` carrying one approved segment free translation, written against
 * `surfaceText` as the segment's baseline at the time.
 */
function analysisWithSegmentLink(segmentId: string, surfaceText: string): TextAnalysis {
  return {
    ...emptyAnalysis(),
    segmentAnalyses: [
      { id: 'sa-1', ...FIXTURE_STAMPS, surfaceText, freeTranslation: { en: 'a translation' } },
    ],
    segmentAnalysisLinks: [
      { id: 'sl-1', analysisId: 'sa-1', ...FIXTURE_STAMPS, status: 'approved', segmentId },
    ],
  };
}

/** Splits `"alpha beta"` and the edited `afterText` each before their "beta". */
function shiftedSplit(afterText: string): {
  splitBefore: Book;
  splitAfter: Book;
  storedSplits: TokenSnapshot[];
} {
  const before = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha beta' }]);
  const storedSplits = [{ tokenRef: before.segments[0].tokens[1].ref, surfaceText: 'beta' }];
  const splitBefore = resegmentBook(before, { removedVerseStarts: [], addedStarts: storedSplits });
  const after = makeVerseBook([{ sid: 'GEN 1:1', text: afterText }]);
  const betaToken = after.segments[0].tokens.find((t) => t.surfaceText === 'beta');
  if (!betaToken) throw new Error('fixture text must contain "beta"');
  const splitAfter = resegmentBook(after, {
    removedVerseStarts: [],
    addedStarts: [{ tokenRef: betaToken.ref, surfaceText: 'beta' }],
  });
  return { splitBefore, splitAfter, storedSplits };
}

/** Splits `"alpha beta beta"` before each "beta", then re-applies those splits to `editedText`. */
function splitTwins(editedText: string): {
  split: Book;
  editedSplit: Book;
  storedSplits: TokenSnapshot[];
} {
  const verseBook = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha beta beta' }]);
  const delta = {
    removedVerseStarts: [],
    addedStarts: verseBook.segments[0].tokens
      .slice(1)
      .map((t) => ({ tokenRef: t.ref, surfaceText: t.surfaceText })),
  };
  const edited = makeVerseBook([{ sid: 'GEN 1:1', text: editedText }]);
  return {
    split: resegmentBook(verseBook, delta),
    editedSplit: resegmentBook(edited, reanchorSegmentation(edited, delta)),
    storedSplits: delta.addedStarts,
  };
}

describe('reanchorAnalysisToBook', () => {
  it('shifts a link onto the token that kept its surface text when a word is inserted before it', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was and unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable' }),
    ]);

    const result = reanchor(analysis, book);

    const moved = book.segments[0].tokens.find((t) => t.surfaceText === 'unbelievable');
    expect(result.tokenAnalysisLinks[0].token.tokenRef).toBe(moved?.ref);
    expect(result.tokenAnalysisLinks[0].status).toBe('approved');
  });

  it('leaves a link alone when its token ref still names the same surface text', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].token.tokenRef).toBe('GEN 1:1:7');
  });

  it('keeps repeated forms in order rather than collapsing them onto the first match', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and the light and the dark' }]);
    const theTokens = book.segments[0].tokens.filter((t) => t.surfaceText === 'the');
    // Written against the pre-edit text "the light and the dark", where the two "the"s sat at 0
    // and 16. Glossing both is what gives the alignment the context to tell them apart.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'the' }),
      makeTokenLink('ta-2', 'GEN 1:1:16', { surfaceText: 'the' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => l.token.tokenRef)).toEqual(
      theTokens.map((t) => t.ref),
    );
  });

  it('stales both twins when one of a repeated pair is deleted', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'bank' }]);
    // Written against "bank bank", where the two senses sat at 0 and 5. Which one the edit removed
    // is unknowable from the text, so neither gloss may claim the survivor.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'bank' }),
      makeTokenLink('ta-2', 'GEN 1:1:5', { surfaceText: 'bank' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => l.status)).toEqual(['stale', 'stale']);
  });

  it('stales only the edited twin when both twins carry the same analysis', () => {
    // Written against "Wug blicket wug", at 0 and 12.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'Wug blicket wig' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'Wug' }),
      makeTokenLink('ta-dig', 'GEN 1:1:12', { surfaceText: 'wug' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => [l.status, l.token.tokenRef])).toEqual([
      ['approved', 'GEN 1:1:0'],
      ['stale', 'GEN 1:1:12'],
    ]);
  });

  it('keeps the shifted survivor approved when the earlier of two same-analysis twins is deleted', () => {
    // Written against "Wug blicket wug", at 0 and 12.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'blicket wug' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'Wug' }),
      makeTokenLink('ta-dig', 'GEN 1:1:12', { surfaceText: 'wug' }),
    ]);

    const result = reanchor(analysis, book);

    // Which of the two links keeps the approval is unspecified.
    const approved = result.tokenAnalysisLinks.filter((l) => l.status === 'approved');
    expect(approved.map((l) => l.token.tokenRef)).toEqual(['GEN 1:1:8']);
    expect(result.tokenAnalysisLinks.map((l) => l.status).sort()).toEqual(['approved', 'stale']);
  });

  it('places both survivors when the earlier of two same-analysis twins is deleted before another word', () => {
    // Written against "wug x wug", at 0, 4 and 6.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug' }),
      makeTokenLink('ta-x', 'GEN 1:1:4', { surfaceText: 'x' }),
      makeTokenLink('ta-dig', 'GEN 1:1:6', { surfaceText: 'wug' }),
    ]);

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'x wug' }]));

    expect(
      result.tokenAnalysisLinks.map((l) => [l.analysisId, l.status, l.token.tokenRef]).sort(),
    ).toEqual([
      ['ta-dig', 'approved', 'GEN 1:1:2'],
      ['ta-dig', 'stale', 'GEN 1:1:6'],
      ['ta-x', 'approved', 'GEN 1:1:0'],
    ]);
  });

  it('keeps one approval when one pass deletes two of three same-analysis copies', () => {
    // Written against "wug wug wug", at 0, 4 and 8.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug' }),
      makeTokenLink('ta-dig', 'GEN 1:1:4', { surfaceText: 'wug' }),
      makeTokenLink('ta-dig', 'GEN 1:1:8', { surfaceText: 'wug' }),
    ]);

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'wug' }]));

    expect(
      result.tokenAnalysisLinks.flatMap((l) => (l.status === 'approved' ? [l.token.tokenRef] : [])),
    ).toEqual(['GEN 1:1:0']);
    expect(result.tokenAnalysisLinks.map((l) => l.status).sort()).toEqual([
      'approved',
      'stale',
      'stale',
    ]);
  });

  it('keeps an approval on an unglossed twin when the glossed same-analysis copies are deleted', () => {
    // Written against "wug wug wug", with only the first two glossed. A snapshot cannot tell the
    // third copy from them.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug' }),
      makeTokenLink('ta-dig', 'GEN 1:1:4', { surfaceText: 'wug' }),
    ]);

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'wug' }]));

    expect(result.tokenAnalysisLinks.map((l) => [l.status, l.token.tokenRef])).toEqual([
      ['approved', 'GEN 1:1:0'],
      ['stale', 'GEN 1:1:4'],
    ]);
  });

  it('keeps one approval through two deletions of same-analysis copies', () => {
    // Written against "wug wug wug", at 0, 4 and 8.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug' }),
      makeTokenLink('ta-dig', 'GEN 1:1:4', { surfaceText: 'wug' }),
      makeTokenLink('ta-dig', 'GEN 1:1:8', { surfaceText: 'wug' }),
    ]);
    const once = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'wug wug' }]));

    const twice = reanchor(once, makeVerseBook([{ sid: 'GEN 1:1', text: 'wug' }]));

    expect(
      twice.tokenAnalysisLinks.flatMap((l) => (l.status === 'approved' ? [l.token.tokenRef] : [])),
    ).toEqual(['GEN 1:1:0']);
  });

  it('approves every copy again when deleted same-analysis copies are restored', () => {
    // Written against "wug wug wug", at 0, 4 and 8.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug' }),
      makeTokenLink('ta-dig', 'GEN 1:1:4', { surfaceText: 'wug' }),
      makeTokenLink('ta-dig', 'GEN 1:1:8', { surfaceText: 'wug' }),
    ]);
    const once = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'wug wug' }]));
    const twice = reanchor(once, makeVerseBook([{ sid: 'GEN 1:1', text: 'wug' }]));

    const restored = reanchor(twice, makeVerseBook([{ sid: 'GEN 1:1', text: 'wug wug wug' }]));

    expect(restored.tokenAnalysisLinks.map((l) => [l.status, l.token.tokenRef]).sort()).toEqual([
      ['approved', 'GEN 1:1:0'],
      ['approved', 'GEN 1:1:4'],
      ['approved', 'GEN 1:1:8'],
    ]);
  });

  it('stales both twins when their links share an analysis but not a status', () => {
    // Written against "Wug blicket wug", at 0 and 12.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'Wug blicket wig' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'Wug' }),
      makeTokenLink('ta-dig', 'GEN 1:1:12', { surfaceText: 'wug', status: 'candidate' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'stale',
      token: { tokenRef: 'GEN 1:1:0' },
    });
  });

  it('stales both twins when only one of them also carries a rejected analysis', () => {
    // Written against "Wug blicket wug", at 0 and 12.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'Wug blicket wig' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'Wug' }),
      makeTokenLink('ta-other', 'GEN 1:1:0', { surfaceText: 'Wug', status: 'rejected' }),
      makeTokenLink('ta-dig', 'GEN 1:1:12', { surfaceText: 'wug' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'stale',
      token: { tokenRef: 'GEN 1:1:0' },
    });
  });

  it('stales both twins when their links share an analysis but not a confidence', () => {
    // Written against "Wug blicket wug", at 0 and 12.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'Wug blicket wig' }]);
    const analysis = analysisWithTokenLinks([
      { ...makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'Wug' }), confidence: 'high' },
      { ...makeTokenLink('ta-dig', 'GEN 1:1:12', { surfaceText: 'wug' }), confidence: 'low' },
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'stale',
      token: { tokenRef: 'GEN 1:1:0' },
    });
  });

  it('stales both same-analysis twins when only one of them sits in a phrase', () => {
    // Written against "Wug blicket wug", at 0 and 12.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'Wug blicket wig' }]);
    const analysis: TextAnalysis = {
      ...analysisWithTokenLinks([
        makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'Wug' }),
        makeTokenLink('ta-dig', 'GEN 1:1:12', { surfaceText: 'wug' }),
      ]),
      phraseAnalysisLinks: [makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:4'], ['Wug', 'blicket'])],
    };

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'stale',
      token: { tokenRef: 'GEN 1:1:0' },
    });
  });

  it('leaves a lone repeated form where it was written rather than picking an occurrence', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'the light and the dark' }]);
    // Only the second "the" is glossed, and its own ref still names it, so it stays put.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:14', { surfaceText: 'the' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].token.tokenRef).toBe('GEN 1:1:14');
  });

  it('leaves a lone repeated form approved when its own ref still names it', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'the light and the dark' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:14', { surfaceText: 'the' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].status).toBe('approved');
  });

  it('stales a displaced lone form when a twin of it survives elsewhere in the verse', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'dog and the bright the cat' }]);
    // Written against a verse whose "the" sat at 0. That ref now names "dog", and two "the"s
    // survive, so no evidence says which one the gloss meant.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'the' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].status).toBe('stale');
  });

  it('leaves an unmoved twin approved when an insertion shifts its glossed sibling', () => {
    // Written against "beta x beta y beta" with the first two "beta"s glossed, at 0 and 7.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'beta x and beta y beta' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'beta' }),
      makeTokenLink('ta-2', 'GEN 1:1:7', { surfaceText: 'beta' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'approved',
      token: { tokenRef: 'GEN 1:1:0' },
    });
  });

  it('stales a shifted twin whose remaining counterparts are ambiguous', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'beta x and beta y beta' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'beta' }),
      makeTokenLink('ta-2', 'GEN 1:1:7', { surfaceText: 'beta' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[1].status).toBe('stale');
  });

  it('keeps glossed twins in order when an insertion shifts the first onto the second’s ref', () => {
    // Written against "alpha beta beta", whose "beta"s sat at 6 and 11.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha and  beta beta' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:6', { surfaceText: 'beta' }),
      makeTokenLink('ta-2', 'GEN 1:1:11', { surfaceText: 'beta' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => [l.analysisId, l.token.tokenRef])).toEqual([
      ['ta-1', 'GEN 1:1:11'],
      ['ta-2', 'GEN 1:1:16'],
    ]);
  });

  it('moves a word that changed places with its neighbors in a single pass', () => {
    // Written against "light and dark", at 0, 6 and 10.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and dark light' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'light' }),
      makeTokenLink('ta-2', 'GEN 1:1:6', { surfaceText: 'and' }),
      makeTokenLink('ta-3', 'GEN 1:1:10', { surfaceText: 'dark' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => [l.status, l.token.tokenRef])).toEqual([
      ['approved', 'GEN 1:1:9'],
      ['approved', 'GEN 1:1:0'],
      ['approved', 'GEN 1:1:4'],
    ]);
  });

  it('leaves a gloss on its ref when an insertion shifts an unglossed twin onto it', () => {
    // Written against "bank x bank" with the second "bank" glossed at 7. The insertion moves the
    // first "bank" onto that ref, which a snapshot cannot tell apart from the gloss staying put.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and so bank x bank' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'bank' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'approved',
      token: { tokenRef: 'GEN 1:1:7' },
    });
  });

  it('keeps both links on a token carrying a gloss and a phrase when the book is unchanged', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'in the beginning' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalysisLinks: [makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'in' })],
      phraseAnalysisLinks: [
        makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3', 'GEN 1:1:7'], ['in', 'the', 'beginning']),
      ],
    };

    const result = reanchor(analysis, book);

    expect(result).toBe(analysis);
  });

  it('gives a token its one anchor however many links name it', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and in the beginning' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalysisLinks: [makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'in' })],
      phraseAnalysisLinks: [
        makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3', 'GEN 1:1:7'], ['in', 'the', 'beginning']),
      ],
    };

    const result = reanchor(analysis, book);

    const inToken = book.segments[0].tokens.find((t) => t.surfaceText === 'in');
    expect(result.tokenAnalysisLinks[0].token.tokenRef).toBe(inToken?.ref);
    expect(result.phraseAnalysisLinks[0].tokens[0].tokenRef).toBe(inToken?.ref);
    expect(result.phraseAnalysisLinks[0].status).toBe('approved');
  });

  it('re-anchors a verse merged into a segment that kept the leading verse id', () => {
    const verseBook = makeVerseBook([
      { sid: 'GEN 1:1', text: 'alpha beta' },
      { sid: 'GEN 1:2', text: 'inserted gamma delta' },
    ]);
    const merged = resegmentBook(verseBook, {
      removedVerseStarts: [verseBook.segments[1].tokens[0].ref],
      addedStarts: [],
    });
    // Written against "gamma delta", before "inserted " shifted the verse's offsets.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:2:0', { surfaceText: 'gamma' }),
    ]);

    const result = reanchor(analysis, merged);

    const gamma = merged.segments[0].tokens.find((t) => t.surfaceText === 'gamma');
    expect(result.tokenAnalysisLinks[0].token.tokenRef).toBe(gamma?.ref);
    expect(result.tokenAnalysisLinks[0].status).toBe('approved');
  });

  it('aligns each merged-away verse against its own tokens, not the whole segment', () => {
    const verseBook = makeVerseBook([
      { sid: 'GEN 1:1', text: 'alpha beta' },
      { sid: 'GEN 1:2', text: 'inserted alpha gamma' },
    ]);
    const merged = resegmentBook(verseBook, {
      removedVerseStarts: [verseBook.segments[1].tokens[0].ref],
      addedStarts: [],
    });
    // "alpha" occurs once per verse but twice in the merged segment, so only a per-verse alignment
    // can place either gloss.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'alpha' }),
      makeTokenLink('ta-2', 'GEN 1:2:0', { surfaceText: 'alpha' }),
    ]);

    const result = reanchor(analysis, merged);

    const secondAlpha = merged.segments[0].tokens.filter((t) => t.surfaceText === 'alpha')[1];
    expect(result.tokenAnalysisLinks[1].token.tokenRef).toBe(secondAlpha?.ref);
  });

  it('flips a link to stale when its token no longer exists in the segment', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was fine' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].status).toBe('stale');
  });

  it('leaves a stale link pointing at the ref it was written against', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was fine' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].token.tokenRef).toBe('GEN 1:1:7');
  });

  it('re-anchors every token of a phrase link', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and in the beginning' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3'], ['in', 'the'])],
    };

    const result = reanchor(analysis, book);

    const refs = result.phraseAnalysisLinks[0].tokens.map((t) => t.tokenRef);
    const inToken = book.segments[0].tokens.find((t) => t.surfaceText === 'in');
    const theToken = book.segments[0].tokens.find((t) => t.surfaceText === 'the');
    expect(refs).toEqual([inToken?.ref, theToken?.ref]);
  });

  it('leaves links in books other than the one being re-anchored untouched', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was fine' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'EXO 1:1:7', { surfaceText: 'unbelievable' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0]).toEqual(analysis.tokenAnalysisLinks[0]);
  });

  it('keeps a phrase on its own words when a word is inserted inside its span', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'in the very beginning' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [
        makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3', 'GEN 1:1:7'], ['in', 'the', 'beginning']),
      ],
    };

    const result = reanchor(analysis, book);

    const refs = result.phraseAnalysisLinks[0].tokens.map((t) => t.tokenRef);
    const expected = ['in', 'the', 'beginning'].map(
      (form) => book.segments[0].tokens.find((t) => t.surfaceText === form)?.ref,
    );
    expect(refs).toEqual(expected);
  });

  it('leaves the word inserted inside a phrase out of that phrase', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'in the very beginning' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [
        makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3', 'GEN 1:1:7'], ['in', 'the', 'beginning']),
      ],
    };

    const result = reanchor(analysis, book);

    const inserted = book.segments[0].tokens.find((t) => t.surfaceText === 'very');
    const refs = result.phraseAnalysisLinks[0].tokens.map((t) => t.tokenRef);
    expect(refs).not.toContain(inserted?.ref);
  });

  it('flips a phrase link to stale when one of its tokens is gone', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'in silence' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3'], ['in', 'the'])],
    };

    const result = reanchor(analysis, book);

    expect(result.phraseAnalysisLinks[0].status).toBe('stale');
  });

  it('moves the placed tokens of a phrase it stales, keeping a shared token on one word', () => {
    // Written against "the cat sat"; "the" is gone and "cat" shifted from 4 to 6.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'a big cat sat' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalysisLinks: [makeTokenLink('ta-1', 'GEN 1:1:4', { surfaceText: 'cat' })],
      phraseAnalysisLinks: [makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:4'], ['the', 'cat'])],
    };

    const result = reanchor(analysis, book);

    expect(result.phraseAnalysisLinks[0]).toMatchObject({
      status: 'stale',
      tokens: [{ tokenRef: 'GEN 1:1:0' }, { tokenRef: 'GEN 1:1:6' }],
    });
  });

  it('stales a phrase whose tokens fall in two segments', () => {
    const book = makeVerseBook([
      { sid: 'GEN 1:1', text: 'alpha beta' },
      { sid: 'GEN 1:2', text: 'gamma delta' },
    ]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [makePhraseLink('pa-1', ['GEN 1:1:6', 'GEN 1:2:0'], ['beta', 'gamma'])],
    };

    const result = reanchor(analysis, book);

    expect(result.phraseAnalysisLinks[0].status).toBe('stale');
  });

  it('keeps a phrase across two verses approved while one segment holds both', () => {
    const verseBook = makeVerseBook([
      { sid: 'GEN 1:1', text: 'alpha beta' },
      { sid: 'GEN 1:2', text: 'gamma delta' },
    ]);
    const merged = resegmentBook(verseBook, {
      removedVerseStarts: [verseBook.segments[1].tokens[0].ref],
      addedStarts: [],
    });
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [makePhraseLink('pa-1', ['GEN 1:1:6', 'GEN 1:2:0'], ['beta', 'gamma'])],
    };

    const result = reanchor(analysis, merged);

    expect(result.phraseAnalysisLinks[0].status).toBe('approved');
  });

  it('keeps a stale phrase stale when its tokens place again across two segments', () => {
    const verseBook = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha beta gamma' }]);
    const split = resegmentBook(verseBook, {
      removedVerseStarts: [],
      addedStarts: [{ tokenRef: verseBook.segments[0].tokens[1].ref, surfaceText: 'beta' }],
    });
    const staleLink: PhraseAnalysisLink = {
      ...makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:6'], ['alpha', 'beta']),
      status: 'stale',
    };
    const analysis: TextAnalysis = { ...emptyAnalysis(), phraseAnalysisLinks: [staleLink] };

    const result = reanchor(analysis, split);

    expect(result.phraseAnalysisLinks[0].status).toBe('stale');
  });

  it('leaves an already-stale phrase link untouched rather than restamping it', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'in silence' }]);
    const staleLink: PhraseAnalysisLink = {
      ...makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3'], ['in', 'the']),
      status: 'stale',
    };
    const analysis: TextAnalysis = { ...emptyAnalysis(), phraseAnalysisLinks: [staleLink] };

    const result = reanchor(analysis, book);

    expect(result).toBe(analysis);
  });

  it('leaves a phrase alone when its own verse is untouched by an edit elsewhere', () => {
    const book = makeVerseBook([
      { sid: 'GEN 1:1', text: 'in the beginning' },
      { sid: 'GEN 1:2', text: 'and the earth moved' },
    ]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3'], ['in', 'the'])],
      tokenAnalysisLinks: [makeTokenLink('ta-1', 'GEN 1:2:4', { surfaceText: 'the' })],
    };

    const result = reanchor(analysis, book);

    expect(result.phraseAnalysisLinks[0]).toBe(analysis.phraseAnalysisLinks[0]);
  });

  it('stales a link whose verse the loaded book no longer holds', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:2:0', { surfaceText: 'elsewhere' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].status).toBe('stale');
  });

  it('stales a link whose verse the book still holds with none of its text left', () => {
    const book = makeVerseBook([
      { sid: 'GEN 1:1', text: 'it was unbelievable' },
      { sid: 'GEN 1:2', text: '' },
    ]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:2:0', { surfaceText: 'emptied' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].status).toBe('stale');
  });

  it('stales a link whose bridged verse the book still holds with none of its text left', () => {
    const book = makeVerseBook([
      { sid: 'GEN 1:1', text: 'it was unbelievable' },
      { sid: 'GEN 1:2-3', text: '' },
    ]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:2-3:0', { surfaceText: 'emptied' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].status).toBe('stale');
  });

  it('keeps the snapshot naming the live token when a stale one shares its ref', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'dog sat' }]);
    // A stale link's snapshot keeps the form it was written against, so letting it speak for the
    // ref would re-stale the approval that replaced it.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'cat', status: 'stale' }),
      makeTokenLink('ta-2', 'GEN 1:1:0', { surfaceText: 'dog' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => l.status)).toEqual(['stale', 'approved']);
  });

  it('leaves an approval on its word when a stale link of the same form names another ref', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'dog cat' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'cat', status: 'stale' }),
      makeTokenLink('ta-2', 'GEN 1:1:4', { surfaceText: 'cat' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[1]).toEqual(analysis.tokenAnalysisLinks[1]);
  });

  it('leaves an approval on its word when a rejected link of the same form names another ref', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'dog cat' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'cat', status: 'rejected' }),
      makeTokenLink('ta-2', 'GEN 1:1:4', { surfaceText: 'cat' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[1]).toEqual(analysis.tokenAnalysisLinks[1]);
  });

  it('keeps an approval on its word rather than trading it to an earlier stale twin', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'dog cat cat' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'cat', status: 'stale' }),
      makeTokenLink('ta-2', 'GEN 1:1:4', { surfaceText: 'cat' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[1]).toEqual(analysis.tokenAnalysisLinks[1]);
  });

  it('stales an ambiguous approval rather than letting a rejected twin choose its occurrence', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'x dog cat cat' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'cat', status: 'rejected' }),
      makeTokenLink('ta-2', 'GEN 1:1:4', { surfaceText: 'cat' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[1]).toMatchObject({
      status: 'stale',
      token: { tokenRef: 'GEN 1:1:4' },
    });
  });

  it('leaves an ambiguous approval stale when the pass runs again', () => {
    // Written against "cat dog cat", at 0 and 8.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'x cat dog cat' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'cat', status: 'rejected' }),
      makeTokenLink('ta-2', 'GEN 1:1:8', { surfaceText: 'cat' }),
    ]);
    const once = reanchor(analysis, book);

    expect(reanchor(once, book)).toBe(once);
  });

  it('moves an approval and its stale twin together when the two cover every occurrence', () => {
    // Written against "cat dog cat", at 0 and 8.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'x cat dog cat' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'cat', status: 'stale' }),
      makeTokenLink('ta-2', 'GEN 1:1:8', { surfaceText: 'cat' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => [l.status, l.token.tokenRef])).toEqual([
      ['approved', 'GEN 1:1:2'],
      ['approved', 'GEN 1:1:10'],
    ]);
  });

  it('leaves a candidate where it was when the pass runs again after staling its twin', () => {
    // Written against "bank bank", at 0 and 5; one of the two was replaced.
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'bank shore' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'bank' }),
      makeTokenLink('ta-2', 'GEN 1:1:5', { surfaceText: 'bank', status: 'candidate' }),
    ]);
    const once = reanchor(analysis, book);

    expect(reanchor(once, book)).toBe(once);
  });

  it('returns a stale link to approved when its word comes back at a shifted ref', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it and was unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'stale' }),
    ]);

    const result = reanchor(analysis, book);

    const moved = book.segments[0].tokens.find((t) => t.surfaceText === 'unbelievable');
    expect(result.tokenAnalysisLinks[0].token.tokenRef).toBe(moved?.ref);
    expect(result.tokenAnalysisLinks[0].status).toBe('approved');
  });

  it('returns a stale link to approved when its word comes back at the same ref', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'stale' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].status).toBe('approved');
  });

  it('leaves a stale link stale rather than giving its token a second approved link', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was unbelievable' }]);
    // A user who re-glossed the word while the old link was stale already owns the approval.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'stale' }),
      makeTokenLink('ta-2', 'GEN 1:1:7', { surfaceText: 'unbelievable' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => l.status)).toEqual(['stale', 'approved']);
  });

  it('revives only the earlier of two stale links that place on one token', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'stale' }),
      makeTokenLink('ta-2', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'stale' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => l.status)).toEqual(['approved', 'stale']);
  });

  it('leaves a stale link stale when the approval sharing its token shifts along with it', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was and unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'stale' }),
      makeTokenLink('ta-2', 'GEN 1:1:7', { surfaceText: 'unbelievable' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => l.status)).toEqual(['stale', 'approved']);
  });

  it('revives a stale link when the approval that held its token is itself staled', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'stale' }),
      makeTokenLink('ta-2', 'GEN 1:1:99', { surfaceText: 'vanished' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => l.status)).toEqual(['approved', 'stale']);
  });

  it('leaves a placed link that was never stale at the status it had', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'suggested' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].status).toBe('suggested');
  });

  it('anchors same-ref links by their own stored form rather than the first one seen', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'the cat sat' }]);
    // History left a stale 'cat' and its replacement approval 'dog' on one ref. Neither matches the
    // live form there, so only each link's own stored text says which word it meant.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'cat', status: 'stale' }),
      makeTokenLink('ta-2', 'GEN 1:1:0', { surfaceText: 'dog' }),
    ]);

    const result = reanchor(analysis, book);

    const cat = book.segments[0].tokens.find((t) => t.surfaceText === 'cat');
    expect(result.tokenAnalysisLinks[0].token.tokenRef).toBe(cat?.ref);
    expect(result.tokenAnalysisLinks[1].status).toBe('stale');
  });

  it('stales a repeated form when the verse gained an occurrence of it', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'the alpha the beta the' }]);
    // Written against "alpha the beta the", where the glossed pair sat at 6 and 15. A third "the"
    // appearing means a pairing was chosen rather than forced, so neither gloss may claim one.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:6', { surfaceText: 'the' }),
      makeTokenLink('ta-2', 'GEN 1:1:15', { surfaceText: 'the' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => l.status)).toEqual(['stale', 'stale']);
  });

  it('places a repeated form when the verse holds exactly the occurrences it stored', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and the light and the dark' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'the' }),
      makeTokenLink('ta-2', 'GEN 1:1:16', { surfaceText: 'the' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => l.status)).toEqual(['approved', 'approved']);
  });

  it('leaves an orphaned rejected link rejected rather than staling its verdict', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'rejected' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].status).toBe('rejected');
  });

  it('leaves a rejected link rejected when the word it names comes back', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'rejected' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].status).toBe('rejected');
  });

  it('leaves an orphaned rejected phrase link rejected rather than staling its verdict', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and now' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [
        {
          ...makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3'], ['in', 'the']),
          status: 'rejected',
        },
      ],
    };

    const result = reanchor(analysis, book);

    expect(result.phraseAnalysisLinks[0].status).toBe('rejected');
  });

  it('leaves a drifted rejected segment link rejected rather than staling its verdict', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was good' }]);
    const base = analysisWithSegmentLink('GEN 1:1', 'something else entirely');
    const analysis = {
      ...base,
      segmentAnalysisLinks: [{ ...base.segmentAnalysisLinks[0], status: 'rejected' as const }],
    };

    const result = reanchor(analysis, book);

    expect(result.segmentAnalysisLinks[0].status).toBe('rejected');
  });

  it('counts a candidate link as holding its token against a stale link reviving onto it', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was unbelievable' }]);
    // PT9's merger demotes a second approval to 'candidate' to keep one approval per token, so a
    // candidate still occupies the token its stale neighbor would otherwise revive onto.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'stale' }),
      makeTokenLink('ta-2', 'GEN 1:1:7', { surfaceText: 'unbelievable', status: 'candidate' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks.map((l) => l.status)).toEqual(['stale', 'candidate']);
  });

  it('returns a stale phrase link to approved when all of its tokens place again', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and in the beginning' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [
        { ...makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3'], ['in', 'the']), status: 'stale' },
      ],
    };

    const result = reanchor(analysis, book);

    expect(result.phraseAnalysisLinks[0].status).toBe('approved');
  });

  it('leaves a stale phrase stale when another approved phrase holds a token it would revive onto', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and in the beginning' }]);
    // A stale phrase is invisible to the phrase-creation guard, which is how two phrases come to
    // overlap on 'in'.
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [
        { ...makePhraseLink('pa-1', ['GEN 1:1:4', 'GEN 1:1:7'], ['in', 'the']), status: 'stale' },
        makePhraseLink('pa-2', ['GEN 1:1:4', 'GEN 1:1:11'], ['in', 'beginning']),
      ],
    };

    const result = reanchor(analysis, book);

    expect(result.phraseAnalysisLinks.map((l) => l.status)).toEqual(['stale', 'approved']);
  });

  it('revives only the first of two stale phrases overlapping on a token', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and in the beginning' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [
        { ...makePhraseLink('pa-1', ['GEN 1:1:4', 'GEN 1:1:7'], ['in', 'the']), status: 'stale' },
        {
          ...makePhraseLink('pa-2', ['GEN 1:1:4', 'GEN 1:1:11'], ['in', 'beginning']),
          status: 'stale',
        },
      ],
    };

    const result = reanchor(analysis, book);

    expect(result.phraseAnalysisLinks.map((l) => l.status)).toEqual(['approved', 'stale']);
  });

  it('revives a stale phrase in the same pass that stales the approval holding its form ambiguous', () => {
    // Written against "x amen amen amen", whose first "amen" was replaced by "omen".
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'x omen amen amen' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalysisLinks: [
        makeTokenLink('ta-1', 'GEN 1:1:2', { surfaceText: 'amen' }),
        makeTokenLink('ta-2', 'GEN 1:1:7', { surfaceText: 'amen', status: 'candidate' }),
        makeTokenLink('ta-3', 'GEN 1:1:12', { surfaceText: 'amen', status: 'candidate' }),
      ],
      phraseAnalysisLinks: [
        {
          ...makePhraseLink('pa-1', ['GEN 1:1:7', 'GEN 1:1:12'], ['amen', 'amen']),
          status: 'stale',
        },
      ],
    };

    const result = reanchor(analysis, book);

    expect([result.tokenAnalysisLinks[0].status, result.phraseAnalysisLinks[0].status]).toEqual([
      'stale',
      'approved',
    ]);
    expect(reanchor(result, book)).toBe(result);
  });

  it('leaves a stale phrase link in another book stale rather than reviving it', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'in the beginning' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [
        { ...makePhraseLink('pa-1', ['EXO 1:1:0', 'EXO 1:1:3'], ['in', 'the']), status: 'stale' },
      ],
    };

    const result = reanchor(analysis, book);

    expect(result.phraseAnalysisLinks[0].status).toBe('stale');
  });

  it('returns the original analysis reference when nothing moved', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable' }),
    ]);

    expect(reanchor(analysis, book)).toBe(analysis);
  });

  it('stamps a link it moves with the time of the re-anchor', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was and unbelievable' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].updatedAt).toBe(REANCHOR_STAMP);
  });

  it('stamps a link it stales with the time of the re-anchor', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was fine' }]);
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:7', { surfaceText: 'unbelievable' }),
    ]);

    const result = reanchor(analysis, book);

    expect(result.tokenAnalysisLinks[0].updatedAt).toBe(REANCHOR_STAMP);
  });

  it('stamps a phrase link it moves with the time of the re-anchor', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'and in the beginning' }]);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:3'], ['in', 'the'])],
    };

    const result = reanchor(analysis, book);

    expect(result.phraseAnalysisLinks[0].updatedAt).toBe(REANCHOR_STAMP);
  });

  it('stales a segment link whose stored baseline no longer matches the segment', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was not good' }]);
    const analysis = analysisWithSegmentLink('GEN 1:1', 'it was good');

    const result = reanchor(analysis, book);

    expect(result.segmentAnalysisLinks[0].status).toBe('stale');
  });

  it('leaves a segment link approved when its stored baseline still matches', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was good' }]);
    const analysis = analysisWithSegmentLink('GEN 1:1', book.segments[0].baselineText);

    const result = reanchor(analysis, book);

    expect(result).toBe(analysis);
  });

  it('stales a segment translation when a merge expands the segment it names', () => {
    const verseBook = makeVerseBook([
      { sid: 'GEN 1:1', text: 'alpha beta' },
      { sid: 'GEN 1:2', text: 'gamma delta' },
    ]);
    const merged = resegmentBook(verseBook, {
      removedVerseStarts: [verseBook.segments[1].tokens[0].ref],
      addedStarts: [],
    });
    const analysis = analysisWithSegmentLink('GEN 1:1', 'alpha beta');

    const result = reanchor(analysis, merged);

    expect(result.segmentAnalysisLinks[0].status).toBe('stale');
  });

  it('stales a segment translation when a split truncates the segment it names', () => {
    const verseBook = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha beta' }]);
    const split = resegmentBook(verseBook, {
      removedVerseStarts: [],
      addedStarts: [{ tokenRef: verseBook.segments[0].tokens[1].ref, surfaceText: 'beta' }],
    });
    const analysis = analysisWithSegmentLink('GEN 1:1', 'alpha beta');

    const result = reanchor(analysis, split);

    expect(result.segmentAnalysisLinks[0].status).toBe('stale');
  });

  it('stales a segment translation when the text gains a word at the segment end', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha beta gamma' }]);
    const analysis = analysisWithSegmentLink('GEN 1:1', 'alpha beta');

    const result = reanchor(analysis, book);

    expect(result.segmentAnalysisLinks[0].status).toBe('stale');
  });

  it('moves a split segment translation onto its piece when a shift re-keys it', () => {
    const { splitBefore, splitAfter, storedSplits } = shiftedSplit('alpha and beta');
    const analysis = analysisWithSegmentLink(
      splitBefore.segments[1].id,
      splitBefore.segments[1].baselineText,
    );

    const result = reanchor(analysis, splitAfter, storedSplits);

    expect(result.segmentAnalysisLinks[0]).toMatchObject({
      segmentId: splitAfter.segments[1].id,
      status: 'approved',
      updatedAt: REANCHOR_STAMP,
    });
  });

  it('moves a heading translation onto its heading when a heading of its marker is added ahead of it', () => {
    const book = makeVerseBook([
      { sid: 'GEN 1:1', text: 'alpha' },
      { heading: 's1', verseId: 'GEN 1:1', text: 'Added' },
      { heading: 's1', verseId: 'GEN 1:1', text: 'Heading' },
    ]);
    const analysis = analysisWithSegmentLink('GEN 1:1/s1', 'Heading');

    const result = reanchor(analysis, book);

    expect(result.segmentAnalysisLinks[0]).toMatchObject({
      segmentId: 'GEN 1:1/s1#2',
      status: 'approved',
      updatedAt: REANCHOR_STAMP,
    });
  });

  it('moves a heading translation onto its heading when a heading of its marker ahead of it is removed', () => {
    const book = makeVerseBook([
      { sid: 'GEN 1:1', text: 'alpha' },
      { heading: 's1', verseId: 'GEN 1:1', text: 'Heading' },
    ]);
    const analysis = analysisWithSegmentLink('GEN 1:1/s1#2', 'Heading');

    const result = reanchor(analysis, book);

    expect(result.segmentAnalysisLinks[0]).toMatchObject({
      segmentId: 'GEN 1:1/s1',
      status: 'approved',
    });
  });

  it('leaves a heading translation stale on its own heading when several of its marker read as it did', () => {
    const book = makeVerseBook([
      { sid: 'GEN 1:1', text: 'alpha' },
      { heading: 's1', verseId: 'GEN 1:1', text: 'Added' },
      { heading: 's1', verseId: 'GEN 1:1', text: 'Heading' },
      { heading: 's1', verseId: 'GEN 1:1', text: 'Heading' },
    ]);
    const analysis = analysisWithSegmentLink('GEN 1:1/s1', 'Heading');

    const result = reanchor(analysis, book);

    expect(result.segmentAnalysisLinks[0]).toMatchObject({
      segmentId: 'GEN 1:1/s1',
      status: 'stale',
    });
  });

  it('revives a stale split segment translation it moves onto an unchanged piece', () => {
    const { splitBefore, splitAfter, storedSplits } = shiftedSplit('alpha and beta');
    const base = analysisWithSegmentLink(
      splitBefore.segments[1].id,
      splitBefore.segments[1].baselineText,
    );
    const analysis = {
      ...base,
      segmentAnalysisLinks: [{ ...base.segmentAnalysisLinks[0], status: 'stale' as const }],
    };

    const result = reanchor(analysis, splitAfter, storedSplits);

    expect(result.segmentAnalysisLinks[0].status).toBe('approved');
  });

  it('moves a re-keyed split segment translation onto its piece as stale when the piece text also changed', () => {
    const { splitBefore, splitAfter, storedSplits } = shiftedSplit('alpha and beta gamma');
    const analysis = analysisWithSegmentLink(
      splitBefore.segments[1].id,
      splitBefore.segments[1].baselineText,
    );

    const result = reanchor(analysis, splitAfter, storedSplits);

    expect(result.segmentAnalysisLinks[0]).toMatchObject({
      segmentId: splitAfter.segments[1].id,
      status: 'stale',
    });
  });

  it('revives a moved split segment translation once its piece text is restored after the split is saved', () => {
    const { splitBefore, splitAfter, storedSplits } = shiftedSplit('alpha and beta gamma');
    const analysis = analysisWithSegmentLink(
      splitBefore.segments[1].id,
      splitBefore.segments[1].baselineText,
    );
    const firstPass = reanchor(analysis, splitAfter, storedSplits);
    const { splitAfter: restored } = shiftedSplit('alpha and beta');
    const savedSplits = [{ tokenRef: restored.segments[1].id, surfaceText: 'beta' }];

    const result = reanchor(firstPass, restored, savedSplits);

    expect(result.segmentAnalysisLinks[0]).toMatchObject({
      segmentId: restored.segments[1].id,
      status: 'approved',
    });
  });

  it('moves a split segment translation with its own boundary when an identical piece also shifts', () => {
    const { split, editedSplit, storedSplits } = splitTwins('alpha and beta beta');
    const analysis = analysisWithSegmentLink(split.segments[1].id, split.segments[1].baselineText);

    const result = reanchor(analysis, editedSplit, storedSplits);

    expect(result.segmentAnalysisLinks[0]).toMatchObject({
      segmentId: 'GEN 1:1:10',
      status: 'approved',
    });
  });

  it('moves a split segment translation with its own boundary when an identical piece shifts onto its old id', () => {
    const { split, editedSplit, storedSplits } = splitTwins('alpha and  beta beta');
    const analysis = analysisWithSegmentLink(split.segments[2].id, split.segments[2].baselineText);

    const result = reanchor(analysis, editedSplit, storedSplits);

    expect(result.segmentAnalysisLinks[0]).toMatchObject({
      segmentId: 'GEN 1:1:16',
      status: 'approved',
    });
  });

  it('moves each translation of two identical split pieces with its own boundary when one shifts onto the other’s old id', () => {
    const { split, editedSplit, storedSplits } = splitTwins('alpha and  beta beta');
    const base = analysisWithSegmentLink(split.segments[1].id, split.segments[1].baselineText);
    const analysis = {
      ...base,
      segmentAnalysisLinks: [
        base.segmentAnalysisLinks[0],
        {
          ...base.segmentAnalysisLinks[0],
          id: 'sl-2',
          analysisId: 'sa-2',
          segmentId: split.segments[2].id,
        },
      ],
      segmentAnalyses: [base.segmentAnalyses[0], { ...base.segmentAnalyses[0], id: 'sa-2' }],
    };

    const result = reanchor(analysis, editedSplit, storedSplits);

    expect(result.segmentAnalysisLinks.map((l) => [l.analysisId, l.segmentId, l.status])).toEqual([
      ['sa-1', 'GEN 1:1:11', 'approved'],
      ['sa-2', 'GEN 1:1:16', 'approved'],
    ]);
  });

  it('stales a merged-away split segment translation rather than moving it onto an identical piece', () => {
    const verseBook = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha beta x beta' }]);
    const delta = {
      removedVerseStarts: [],
      addedStarts: verseBook.segments[0].tokens
        .slice(1)
        .map((t) => ({ tokenRef: t.ref, surfaceText: t.surfaceText })),
    };
    const split = resegmentBook(verseBook, delta);
    const merged = resegmentBook(verseBook, mergeSegments(verseBook, delta, split.segments[1].id));
    const analysis = analysisWithSegmentLink(split.segments[1].id, split.segments[1].baselineText);

    const result = reanchor(analysis, merged);

    expect(result.segmentAnalysisLinks[0]).toMatchObject({
      segmentId: split.segments[1].id,
      status: 'stale',
    });
  });

  it('stales a split segment translation whose boundary was lost rather than moving it onto an identical piece', () => {
    const verseBook = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha beta x beta' }]);
    const delta = {
      removedVerseStarts: [],
      addedStarts: verseBook.segments[0].tokens
        .slice(1)
        .map((t) => ({ tokenRef: t.ref, surfaceText: t.surfaceText })),
    };
    const split = resegmentBook(verseBook, delta);
    const edited = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha zeta x beta' }]);
    const editedSplit = resegmentBook(edited, reanchorSegmentation(edited, delta));
    const analysis = analysisWithSegmentLink(split.segments[1].id, split.segments[1].baselineText);

    const result = reanchor(analysis, editedSplit, delta.addedStarts);

    expect(result.segmentAnalysisLinks[0]).toMatchObject({
      segmentId: split.segments[1].id,
      status: 'stale',
    });
  });

  it('stales a re-keyed split segment translation when its piece already holds one', () => {
    const { splitBefore, splitAfter, storedSplits } = shiftedSplit('alpha and beta');
    const base = analysisWithSegmentLink(
      splitBefore.segments[1].id,
      splitBefore.segments[1].baselineText,
    );
    const analysis = {
      ...base,
      segmentAnalysisLinks: [
        base.segmentAnalysisLinks[0],
        {
          ...base.segmentAnalysisLinks[0],
          id: 'sl-2',
          analysisId: 'sa-2',
          segmentId: splitAfter.segments[1].id,
        },
      ],
      segmentAnalyses: [base.segmentAnalyses[0], { ...base.segmentAnalyses[0], id: 'sa-2' }],
    };

    const result = reanchor(analysis, splitAfter, storedSplits);

    expect(result.segmentAnalysisLinks.map((l) => [l.segmentId, l.status])).toEqual([
      [splitAfter.segments[1].id, 'stale'],
      [splitAfter.segments[1].id, 'approved'],
    ]);
  });

  it('moves a stale split segment translation onto an occupied piece without reviving it', () => {
    const { splitBefore, splitAfter, storedSplits } = shiftedSplit('alpha and beta');
    const base = analysisWithSegmentLink(
      splitBefore.segments[1].id,
      splitBefore.segments[1].baselineText,
    );
    const analysis = {
      ...base,
      segmentAnalysisLinks: [
        { ...base.segmentAnalysisLinks[0], status: 'stale' as const },
        {
          ...base.segmentAnalysisLinks[0],
          id: 'sl-2',
          analysisId: 'sa-2',
          segmentId: splitAfter.segments[1].id,
        },
      ],
      segmentAnalyses: [base.segmentAnalyses[0], { ...base.segmentAnalyses[0], id: 'sa-2' }],
    };

    const result = reanchor(analysis, splitAfter, storedSplits);

    expect(result.segmentAnalysisLinks.map((l) => [l.segmentId, l.status])).toEqual([
      [splitAfter.segments[1].id, 'stale'],
      [splitAfter.segments[1].id, 'approved'],
    ]);
  });

  it('returns a stale segment link to approved when its baseline is restored', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was good' }]);
    const analysis = analysisWithSegmentLink('GEN 1:1', book.segments[0].baselineText);
    const staled = {
      ...analysis,
      segmentAnalysisLinks: [{ ...analysis.segmentAnalysisLinks[0], status: 'stale' as const }],
    };

    const result = reanchor(staled, book);

    expect(result.segmentAnalysisLinks[0].status).toBe('approved');
  });

  it('leaves a stale segment link stale rather than giving its segment a second translation', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was good' }]);
    const base = analysisWithSegmentLink('GEN 1:1', book.segments[0].baselineText);
    // A user who retranslated the segment while the old link was stale already owns the approval.
    const analysis = {
      ...base,
      segmentAnalysisLinks: [
        { ...base.segmentAnalysisLinks[0], status: 'stale' as const },
        { ...base.segmentAnalysisLinks[0], id: 'sl-2', analysisId: 'sa-2' },
      ],
      segmentAnalyses: [
        base.segmentAnalyses[0],
        { ...base.segmentAnalyses[0], id: 'sa-2', freeTranslation: { en: 'a retranslation' } },
      ],
    };

    const result = reanchor(analysis, book);

    expect(result.segmentAnalysisLinks.map((l) => l.status)).toEqual(['stale', 'approved']);
  });

  it('revives only the earlier of two stale translations of one restored segment', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was good' }]);
    const base = analysisWithSegmentLink('GEN 1:1', book.segments[0].baselineText);
    const analysis = {
      ...base,
      segmentAnalysisLinks: [
        { ...base.segmentAnalysisLinks[0], status: 'stale' as const },
        {
          ...base.segmentAnalysisLinks[0],
          id: 'sl-2',
          analysisId: 'sa-2',
          status: 'stale' as const,
        },
      ],
      segmentAnalyses: [
        base.segmentAnalyses[0],
        { ...base.segmentAnalyses[0], id: 'sa-2', freeTranslation: { en: 'a retranslation' } },
      ],
    };

    const result = reanchor(analysis, book);

    expect(result.segmentAnalysisLinks.map((l) => l.status)).toEqual(['approved', 'stale']);
  });

  it('leaves a stale segment link stale when its segment is absent from the loaded book', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was good' }]);
    const base = analysisWithSegmentLink('EXO 1:1', 'something else entirely');
    const analysis = {
      ...base,
      segmentAnalysisLinks: [{ ...base.segmentAnalysisLinks[0], status: 'stale' as const }],
    };

    const result = reanchor(analysis, book);

    expect(result).toBe(analysis);
  });

  it('leaves a segment link alone when its segment is absent from the loaded book', () => {
    const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'it was good' }]);
    const analysis = analysisWithSegmentLink('EXO 1:1', 'something else entirely');

    const result = reanchor(analysis, book);

    expect(result).toBe(analysis);
  });
});

describe('reanchorAnalysisToBook with recorded form counts', () => {
  it('stales a respelled word rather than moving its approval onto an unglossed twin', () => {
    // Written against "Wug blicket wug", with only the first "Wug" glossed.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'Wug', formCount: 2 }),
    ]);

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'Wig blicket wug' }]));

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'stale',
      token: { tokenRef: 'GEN 1:1:0', formCount: 2 },
    });
  });

  it.each([
    { later: 'records no count', formCount: undefined },
    { later: 'records a smaller count', formCount: 1 },
  ])('stales a respelled word when a later link on its token $later', ({ formCount }) => {
    // Written against "Wug blicket wug", with the first "Wug" counted by its earlier link.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'Wug', formCount: 2 }),
      makeTokenLink('ta-pit', 'GEN 1:1:0', { surfaceText: 'Wug', status: 'candidate', formCount }),
    ]);

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'Wig blicket wug' }]));

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'stale',
      token: { tokenRef: 'GEN 1:1:0', formCount: 2 },
    });
  });

  it('moves an approval onto the twin when the snapshot records no count', () => {
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'Wug' }),
    ]);

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'Wig blicket wug' }]));

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'approved',
      token: { tokenRef: 'GEN 1:1:12' },
    });
  });

  it('approves the respelled word again once its spelling is restored', () => {
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'Wug', formCount: 2 }),
    ]);
    const respelled = reanchor(
      analysis,
      makeVerseBook([{ sid: 'GEN 1:1', text: 'Wig blicket wug' }]),
    );

    const restored = reanchor(
      respelled,
      makeVerseBook([{ sid: 'GEN 1:1', text: 'Wug blicket wug' }]),
    );

    expect(restored.tokenAnalysisLinks[0]).toMatchObject({
      status: 'approved',
      token: { tokenRef: 'GEN 1:1:0', formCount: 2 },
    });
  });

  it('keeps an approval on its own ref when the verse loses an unglossed twin after it', () => {
    // Written against "the dog and the cat", with only the first "the" glossed.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'the', formCount: 2 }),
    ]);

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'the dog' }]));

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'approved',
      token: { tokenRef: 'GEN 1:1:0', formCount: 1 },
    });
  });

  it('stales shifted same-analysis copies when the verse also lost an unglossed copy', () => {
    // Written against "wug x wug y wug", with the first two "wug"s glossed alike.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug', formCount: 3 }),
      makeTokenLink('ta-dig', 'GEN 1:1:6', { surfaceText: 'wug', formCount: 3 }),
    ]);

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'y wug' }]));

    expect(result.tokenAnalysisLinks.map((l) => l.status)).toEqual(['stale', 'stale']);
  });

  it('records a twin added to the verse, so that a later deletion stales a shifted approval', () => {
    // Written against "the cat", its one "the" glossed.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-1', 'GEN 1:1:0', { surfaceText: 'the', formCount: 1 }),
    ]);
    const added = reanchor(
      analysis,
      makeVerseBook([{ sid: 'GEN 1:1', text: 'the cat and the dog' }]),
    );

    const deleted = reanchor(added, makeVerseBook([{ sid: 'GEN 1:1', text: 'cat and the dog' }]));

    expect(added.tokenAnalysisLinks[0].token.formCount).toBe(2);
    expect(deleted.tokenAnalysisLinks[0].status).toBe('stale');
  });

  it('moves a counted approval with its word when an insertion keeps every twin', () => {
    // Written against "wug blicket", its one "wug" glossed.
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug', formCount: 1 }),
    ]);

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'a wug blicket' }]));

    expect(result.tokenAnalysisLinks[0]).toMatchObject({
      status: 'approved',
      token: { tokenRef: 'GEN 1:1:2', formCount: 1 },
    });
  });

  it('gives no count to a snapshot it places that recorded none', () => {
    const analysis = analysisWithTokenLinks([
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug' }),
    ]);

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'a wug blicket' }]));

    expect(result.tokenAnalysisLinks[0].token).toStrictEqual({
      tokenRef: 'GEN 1:1:2',
      surfaceText: 'wug',
    });
  });

  it('recounts the tokens of a phrase that stays in place', () => {
    const phrase = makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:4'], ['wug', 'blicket']);
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      phraseAnalysisLinks: [
        { ...phrase, tokens: phrase.tokens.map((token) => ({ ...token, formCount: 1 })) },
      ],
    };

    const result = reanchor(analysis, makeVerseBook([{ sid: 'GEN 1:1', text: 'wug blicket wug' }]));

    expect(result.phraseAnalysisLinks[0].tokens.map((t) => t.formCount)).toEqual([2, 1]);
  });

  // Written against "wug x wug", with "x" and the last "wug" glossed, at 4 and 6.
  const shiftedPastVanishedTwin = analysisWithTokenLinks([
    makeTokenLink('ta-x', 'GEN 1:1:4', { surfaceText: 'x', formCount: 1 }),
    makeTokenLink('ta-dig', 'GEN 1:1:6', { surfaceText: 'wug', formCount: 2 }),
  ]);
  const vanishedTwinBook = makeVerseBook([{ sid: 'GEN 1:1', text: 'a wug x wig' }]);

  it('places a shifted word that a vanished twin would otherwise outbid in the alignment', () => {
    const result = reanchor(shiftedPastVanishedTwin, vanishedTwinBook);

    expect(
      result.tokenAnalysisLinks.map((l) => [l.analysisId, l.status, l.token.tokenRef]),
    ).toEqual([
      ['ta-x', 'approved', 'GEN 1:1:6'],
      ['ta-dig', 'stale', 'GEN 1:1:6'],
    ]);
  });

  it('leaves a word placed past a vanished twin unchanged when the pass runs again', () => {
    const once = reanchor(shiftedPastVanishedTwin, vanishedTwinBook);

    expect(reanchor(once, vanishedTwinBook)).toBe(once);
  });

  // Written against "wug x wug", at 0 and 6.
  const approvedAndRejectedTwins = analysisWithTokenLinks([
    makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug', formCount: 2 }),
    makeTokenLink('ta-other', 'GEN 1:1:6', {
      surfaceText: 'wug',
      formCount: 2,
      status: 'rejected',
    }),
  ]);

  it('moves a rejected link past an insertion while its approved twin stays put', () => {
    const result = reanchor(
      approvedAndRejectedTwins,
      makeVerseBook([{ sid: 'GEN 1:1', text: 'wug a x wug' }]),
    );

    expect(result.tokenAnalysisLinks[1]).toMatchObject({
      status: 'rejected',
      token: { tokenRef: 'GEN 1:1:8', formCount: 2 },
    });
  });

  it('keeps the whole verse count on a rejected link whose approved twin stays put', () => {
    const result = reanchor(
      approvedAndRejectedTwins,
      makeVerseBook([{ sid: 'GEN 1:1', text: 'wug x wug' }]),
    );

    expect(result).toBe(approvedAndRejectedTwins);
  });
});

describe('withFormCounts', () => {
  const book = makeVerseBook([{ sid: 'GEN 1:1', text: 'wug blicket wug' }]);
  const linking = (link: TokenAnalysisLink): ChangeSet => ({
    intent: 'link',
    tokenAnalysisLinks: creating([link]),
  });

  it('counts the form of a token link it creates among its verse’s tokens', () => {
    const changes = linking(makeTokenLink('ta-dig', 'GEN 1:1:12', { surfaceText: 'Wug' }));

    const counted = withFormCounts(changes, () => book);

    expect(counted.tokenAnalysisLinks?.creates[0].token).toStrictEqual({
      tokenRef: 'GEN 1:1:12',
      surfaceText: 'Wug',
      formCount: 2,
    });
  });

  it('counts the form of a token link as an update leaves it, keeping the link as read', () => {
    const read = makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug' });
    const moved = makeTokenLink('ta-dig', 'GEN 1:1:12', { surfaceText: 'Wug' });

    const counted = withFormCounts(
      { intent: 'move', tokenAnalysisLinks: updating({ before: read, after: moved }) },
      () => book,
    );

    expect(counted.tokenAnalysisLinks?.updates).toStrictEqual([
      { before: read, after: { ...moved, token: { ...moved.token, formCount: 2 } } },
    ]);
  });

  it('counts the form of each token of a phrase link it creates', () => {
    const changes: ChangeSet = {
      intent: 'link',
      phraseAnalysisLinks: creating([
        makePhraseLink('pa-1', ['GEN 1:1:0', 'GEN 1:1:4'], ['wug', 'blicket']),
      ]),
    };

    const counted = withFormCounts(changes, () => book);

    expect(counted.phraseAnalysisLinks?.creates[0].tokens.map((t) => t.formCount)).toEqual([2, 1]);
  });

  it('keeps a count the snapshot already records', () => {
    const changes = linking(
      makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug', formCount: 3 }),
    );

    expect(withFormCounts(changes, () => book)).toBe(changes);
  });

  it('gives no count when no text is held for the book', () => {
    const changes = linking(makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug' }));

    expect(withFormCounts(changes, () => undefined)).toBe(changes);
  });

  it('gives no count when the verse is not in the held book', () => {
    const changes = linking(makeTokenLink('ta-dig', 'GEN 1:2:0', { surfaceText: 'wug' }));

    expect(withFormCounts(changes, () => book)).toBe(changes);
  });

  it('gives no count when the ref names a different word in the held text', () => {
    const changes = linking(makeTokenLink('ta-dig', 'GEN 1:1:4', { surfaceText: 'wug' }));

    expect(withFormCounts(changes, () => book)).toBe(changes);
  });

  it('reads each book once however many snapshots name it', () => {
    const bookOf = jest.fn(() => book);
    const changes: ChangeSet = {
      intent: 'link',
      tokenAnalysisLinks: creating([
        makeTokenLink('ta-dig', 'GEN 1:1:0', { surfaceText: 'wug' }),
        makeTokenLink('ta-dig', 'GEN 1:1:12', { surfaceText: 'wug' }),
      ]),
    };

    withFormCounts(changes, bookOf);

    expect(bookOf).toHaveBeenCalledTimes(1);
  });
});
