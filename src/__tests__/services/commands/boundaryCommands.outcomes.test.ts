/// <reference types="jest" />

import type {
  PhraseAnalysis,
  PhraseAnalysisLink,
  SegmentationDelta,
  TextAnalysis,
  TokenSnapshot,
} from 'interlinearizer';
import type { ChangeBuffer } from '../../../services/commands/changeBuffer';
import {
  mergeSegments,
  moveBoundary,
  splitSegment,
} from '../../../services/commands/boundaryCommands';
import { emptyAnalysis } from '../../../types/empty-factories';
import { phraseSurfaceText } from '../../../utils/phrase-text';
import { FIXTURE_STAMPS, makeVerseBook } from '../../test-helpers';
import { type BoundaryEdit, NOW, runBoundaryCommand } from './command-runs';

const VERSE_BOOK = makeVerseBook([
  { sid: 'GEN 29:4', text: 'And Jacob said unto them.' },
  { sid: 'GEN 29:5', text: 'And he said unto them.' },
  { heading: 's1', verseId: 'GEN 29:5', text: 'Rachel' },
  { sid: 'GEN 29:6', text: 'And he said unto them.' },
]);

const SURFACES = new Map(
  VERSE_BOOK.segments.flatMap(({ tokens }) => tokens.map((t) => [t.ref, t.surfaceText] as const)),
);

/** The snapshot of the token at `charStart` in verse `verse`. */
function word(verse: number, charStart: number): TokenSnapshot {
  const tokenRef = `GEN 29:${verse}:${charStart}`;
  const surfaceText = SURFACES.get(tokenRef);
  if (surfaceText === undefined) throw new Error(`The fixture has no token ${tokenRef}`);
  return { tokenRef, surfaceText };
}

// Verse 4: And(0) Jacob(4) said(10) unto(15) them(20). Verse 5: And(0) he(4) said(7) unto(12) them(17).
// Verse 6, after a heading: And(0) he(4) said(7) unto(12) them(17).
const AND_1 = word(4, 0);
const JACOB = word(4, 4);
const SAID = word(4, 10);
const UNTO = word(4, 15);
const THEM = word(4, 20);
const AND_2 = word(5, 0);
const HE = word(5, 4);
const SAID_2 = word(5, 7);
const UNTO_2 = word(5, 12);
const AND_3 = word(6, 0);

/** A token of an earlier text of verse 4, which the current text lacks. */
const GONE: TokenSnapshot = { tokenRef: 'GEN 29:4:40', surfaceText: 'brethren' };

// Tokens of verse 1 of another book, spelled as GEN 29:4 spells them.
const EXO_JACOB: TokenSnapshot = { tokenRef: 'EXO 1:1:4', surfaceText: 'Jacob' };
const EXO_SAID: TokenSnapshot = { tokenRef: 'EXO 1:1:10', surfaceText: 'said' };
const EXO_UNTO: TokenSnapshot = { tokenRef: 'EXO 1:1:15', surfaceText: 'unto' };

/** Verse 5 merged into verse 4. */
const MERGED: SegmentationDelta = { removedVerseStarts: [AND_2.tokenRef], addedStarts: [] };

/** A phrase occurrence over `tokens` with a payload of its own, both named by `id`. */
function phrase(id: string, tokens: TokenSnapshot[]): [PhraseAnalysis, PhraseAnalysisLink] {
  return [
    { id: `pa-${id}`, ...FIXTURE_STAMPS, surfaceText: phraseSurfaceText(tokens) },
    { id, analysisId: `pa-${id}`, ...FIXTURE_STAMPS, status: 'approved', tokens },
  ];
}

/** An analysis holding the phrases `phrases` describes, its links in the order given. */
function analysisOf(...phrases: [PhraseAnalysis, PhraseAnalysisLink][]): TextAnalysis {
  return {
    ...emptyAnalysis(),
    phraseAnalyses: phrases.map(([analysis]) => analysis),
    phraseAnalysisLinks: phrases.map(([, link]) => link),
  };
}

/**
 * An analysis whose phrase occurrences, each an id and its tokens, share the payload `pa-shared`.
 * The links come in the order given.
 */
function sharingOnePayload(...occurrences: [string, TokenSnapshot[]][]): TextAnalysis {
  return {
    ...emptyAnalysis(),
    phraseAnalyses: [
      { id: 'pa-shared', ...FIXTURE_STAMPS, surfaceText: phraseSurfaceText(occurrences[0][1]) },
    ],
    phraseAnalysisLinks: occurrences.map(([id, tokens]) => ({
      id,
      analysisId: 'pa-shared',
      ...FIXTURE_STAMPS,
      status: 'approved',
      tokens,
    })),
  };
}

const tokensOf = (result: TextAnalysis) =>
  Object.fromEntries(
    result.phraseAnalysisLinks.map(({ id, tokens }) => [
      id,
      tokens.map(({ tokenRef }) => tokenRef),
    ]),
  );

const refs = (...tokens: TokenSnapshot[]) => tokens.map(({ tokenRef }) => tokenRef);

const payloadsOf = (result: TextAnalysis) =>
  Object.fromEntries(result.phraseAnalysisLinks.map(({ id, analysisId }) => [id, analysisId]));

/** The host command for `edit`. */
function commandFor(edit: BoundaryEdit) {
  return (buffer: ChangeBuffer, newId: () => string) => {
    if (edit.kind === 'merge') return mergeSegments(buffer, { ...edit, verseBook: VERSE_BOOK });
    if (edit.kind === 'split')
      return splitSegment(buffer, { ...edit, verseBook: VERSE_BOOK, now: NOW, newId });
    return moveBoundary(buffer, { ...edit, verseBook: VERSE_BOOK, now: NOW, newId });
  };
}

type BoundaryCase = {
  analysis: TextAnalysis;
  segmentation?: SegmentationDelta;
  edit: BoundaryEdit;
  /** What the command's result must show, so the case exercises the path it names. */
  expectResult: (result: TextAnalysis, segmentation: SegmentationDelta | undefined) => void;
};

describe('boundary command boundary dispatch', () => {
  const cases: [string, BoundaryCase][] = [
    [
      'splits a segment cutting no phrase, leaving the phrases alone',
      {
        analysis: analysisOf(phrase('pl-1', [AND_1, JACOB])),
        edit: { kind: 'split', tokenRef: UNTO.tokenRef },
        expectResult: (result, segmentation) => {
          expect(tokensOf(result)).toStrictEqual({ 'pl-1': refs(AND_1, JACOB) });
          expect(segmentation).toStrictEqual({ removedVerseStarts: [], addedStarts: [UNTO] });
        },
      },
    ],
    [
      'splits a phrase the new boundary cuts into two when both halves keep two tokens',
      {
        analysis: analysisOf(phrase('pl-1', [JACOB, SAID, UNTO, THEM])),
        edit: { kind: 'split', tokenRef: UNTO.tokenRef },
        expectResult: (result) => {
          expect(tokensOf(result)).toStrictEqual({
            'pl-1': refs(JACOB, SAID),
            'id-2': refs(UNTO, THEM),
          });
        },
      },
    ],
    [
      'removes a cut phrase both of whose halves keep one token',
      {
        analysis: analysisOf(phrase('pl-1', [SAID, UNTO])),
        edit: { kind: 'split', tokenRef: UNTO.tokenRef },
        expectResult: (result) => {
          expect(result.phraseAnalysisLinks).toStrictEqual([]);
          expect(result.phraseAnalyses).toStrictEqual([]);
        },
      },
    ],
    [
      'shrinks a cut phrase to the half that keeps two tokens',
      {
        analysis: analysisOf(phrase('pl-1', [JACOB, SAID, UNTO]), phrase('pl-2', [AND_2, HE])),
        segmentation: MERGED,
        edit: { kind: 'split', tokenRef: UNTO.tokenRef },
        expectResult: (result) => {
          expect(tokensOf(result)).toStrictEqual({
            'pl-1': refs(JACOB, SAID),
            'pl-2': refs(AND_2, HE),
          });
        },
      },
    ],
    [
      'breaks every phrase the new boundary cuts, a discontiguous one whose gap holds it included',
      {
        analysis: analysisOf(
          phrase('pl-a', [SAID, UNTO, AND_2]),
          phrase('pl-b', [AND_1, THEM, HE]),
          phrase('pl-c', [JACOB, SAID_2, UNTO_2]),
        ),
        segmentation: MERGED,
        edit: { kind: 'split', tokenRef: THEM.tokenRef },
        expectResult: (result, segmentation) => {
          expect(tokensOf(result)).toStrictEqual({
            'pl-a': refs(SAID, UNTO),
            'pl-b': refs(THEM, HE),
            'pl-c': refs(SAID_2, UNTO_2),
          });
          expect(segmentation).toStrictEqual({ ...MERGED, addedStarts: [THEM] });
        },
      },
    ],
    [
      'breaks two cut phrases sharing a payload in id order, the first forking, whatever order they are stored in',
      {
        analysis: sharingOnePayload(['pl-b', [SAID, THEM, AND_2]], ['pl-a', [AND_1, JACOB, UNTO]]),
        segmentation: MERGED,
        edit: { kind: 'split', tokenRef: UNTO.tokenRef },
        expectResult: (result) => {
          expect(tokensOf(result)).toStrictEqual({
            'pl-a': refs(AND_1, JACOB),
            'pl-b': refs(THEM, AND_2),
          });
          expect(payloadsOf(result)).toStrictEqual({ 'pl-a': 'id-1', 'pl-b': 'pa-shared' });
        },
      },
    ],
    [
      'leaves alone a phrase in another book, forking the cut phrase that shares its payload',
      {
        analysis: sharingOnePayload(
          ['pl-gen', [JACOB, SAID, UNTO]],
          ['pl-exo', [EXO_JACOB, EXO_SAID, EXO_UNTO]],
        ),
        edit: { kind: 'split', tokenRef: UNTO.tokenRef },
        expectResult: (result) => {
          expect(tokensOf(result)).toStrictEqual({
            'pl-exo': refs(EXO_JACOB, EXO_SAID, EXO_UNTO),
            'pl-gen': refs(JACOB, SAID),
          });
          expect(payloadsOf(result)).toStrictEqual({ 'pl-exo': 'pa-shared', 'pl-gen': 'id-1' });
        },
      },
    ],
    [
      'breaks a cut phrase holding a token the current text lacks',
      {
        analysis: analysisOf(phrase('pl-1', [JACOB, SAID, GONE, UNTO, THEM])),
        edit: { kind: 'split', tokenRef: UNTO.tokenRef },
        expectResult: (result) => {
          expect(tokensOf(result)).toStrictEqual({
            'pl-1': refs(JACOB, SAID),
            'id-2': refs(GONE, UNTO, THEM),
          });
        },
      },
    ],
    [
      'removes a discontiguous phrase whose gap alone holds the new boundary',
      {
        analysis: analysisOf(phrase('pl-1', [JACOB, AND_2])),
        segmentation: MERGED,
        edit: { kind: 'split', tokenRef: THEM.tokenRef },
        expectResult: (result) => {
          expect(result.phraseAnalysisLinks).toStrictEqual([]);
        },
      },
    ],
    [
      'breaks a phrase across a token that already begins a segment, leaving the boundaries alone',
      {
        analysis: analysisOf(phrase('pl-1', [UNTO, THEM, AND_2])),
        edit: { kind: 'split', tokenRef: AND_2.tokenRef },
        expectResult: (result, segmentation) => {
          expect(tokensOf(result)).toStrictEqual({ 'pl-1': refs(UNTO, THEM) });
          expect(segmentation).toBeUndefined();
        },
      },
    ],
    [
      'clears the boundaries once a split restores the default verse segmentation',
      {
        analysis: emptyAnalysis(),
        segmentation: MERGED,
        edit: { kind: 'split', tokenRef: AND_2.tokenRef },
        expectResult: (_store, segmentation) => {
          expect(segmentation).toBeUndefined();
        },
      },
    ],
    [
      'keeps the boundaries set in another book',
      {
        analysis: emptyAnalysis(),
        segmentation: { removedVerseStarts: ['EXO 1:2:0'], addedStarts: [] },
        edit: { kind: 'split', tokenRef: UNTO.tokenRef },
        expectResult: (_store, segmentation) => {
          expect(segmentation).toStrictEqual({
            removedVerseStarts: ['EXO 1:2:0'],
            addedStarts: [UNTO],
          });
        },
      },
    ],
    [
      'moves a boundary to pull an edge token across it, breaking the phrase it cuts',
      {
        analysis: analysisOf(phrase('pl-1', [AND_2, HE]), phrase('pl-2', [UNTO, THEM])),
        edit: { kind: 'move', fromRef: AND_2.tokenRef, toRef: HE.tokenRef },
        expectResult: (result, segmentation) => {
          expect(tokensOf(result)).toStrictEqual({ 'pl-2': refs(UNTO, THEM) });
          expect(segmentation).toStrictEqual({
            removedVerseStarts: [AND_2.tokenRef],
            addedStarts: [HE],
          });
        },
      },
    ],
    [
      'moves a boundary into the gap of a discontiguous phrase, breaking the phrase',
      {
        analysis: analysisOf(phrase('pl-1', [JACOB, UNTO, THEM])),
        segmentation: { removedVerseStarts: [], addedStarts: [JACOB] },
        edit: { kind: 'move', fromRef: JACOB.tokenRef, toRef: SAID.tokenRef },
        expectResult: (result, segmentation) => {
          expect(tokensOf(result)).toStrictEqual({ 'pl-1': refs(UNTO, THEM) });
          expect(segmentation).toStrictEqual({ removedVerseStarts: [], addedStarts: [SAID] });
        },
      },
    ],
    [
      'clears the boundaries once a move restores the default verse segmentation',
      {
        analysis: analysisOf(phrase('pl-1', [UNTO, THEM])),
        segmentation: { removedVerseStarts: [], addedStarts: [THEM] },
        edit: { kind: 'move', fromRef: THEM.tokenRef, toRef: AND_2.tokenRef },
        expectResult: (result, segmentation) => {
          expect(tokensOf(result)).toStrictEqual({ 'pl-1': refs(UNTO, THEM) });
          expect(segmentation).toBeUndefined();
        },
      },
    ],
    [
      'merges a segment into the one before it, leaving the phrases alone',
      {
        analysis: analysisOf(phrase('pl-1', [UNTO, THEM]), phrase('pl-2', [AND_2, HE])),
        edit: { kind: 'merge', secondSegmentStartRef: AND_2.tokenRef },
        expectResult: (result, segmentation) => {
          expect(tokensOf(result)).toStrictEqual({
            'pl-1': refs(UNTO, THEM),
            'pl-2': refs(AND_2, HE),
          });
          expect(segmentation).toStrictEqual(MERGED);
        },
      },
    ],
    [
      'clears the boundaries once a merge restores the default verse segmentation',
      {
        analysis: emptyAnalysis(),
        segmentation: { removedVerseStarts: [], addedStarts: [UNTO] },
        edit: { kind: 'merge', secondSegmentStartRef: UNTO.tokenRef },
        expectResult: (_store, segmentation) => {
          expect(segmentation).toBeUndefined();
        },
      },
    ],
  ];

  it.each(cases)('%s', async (_name, { analysis, segmentation, edit, expectResult }) => {
    const outcome = await runBoundaryCommand({ analysis, segmentation }, commandFor(edit));

    expectResult(outcome.result, outcome.resultSegmentation);
  });

  const noOps: [string, Omit<BoundaryCase, 'expectResult'>][] = [
    [
      'splitting before a token that already begins a segment',
      { analysis: emptyAnalysis(), edit: { kind: 'split', tokenRef: AND_2.tokenRef } },
    ],
    [
      'splitting where custom boundaries already begin a segment',
      {
        analysis: emptyAnalysis(),
        segmentation: { removedVerseStarts: [], addedStarts: [UNTO] },
        edit: { kind: 'split', tokenRef: UNTO.tokenRef },
      },
    ],
    [
      "merging the book's first segment, which has none before it",
      { analysis: emptyAnalysis(), edit: { kind: 'merge', secondSegmentStartRef: AND_1.tokenRef } },
    ],
    [
      'merging the segment after a heading, which has none before it to merge into',
      {
        analysis: emptyAnalysis(),
        segmentation: MERGED,
        edit: { kind: 'merge', secondSegmentStartRef: AND_3.tokenRef },
      },
    ],
    [
      'moving a boundary onto the token it is at',
      {
        analysis: analysisOf(phrase('pl-1', [UNTO, THEM])),
        edit: { kind: 'move', fromRef: AND_2.tokenRef, toRef: AND_2.tokenRef },
      },
    ],
  ];

  it.each(noOps)('stages nothing for %s', async (_name, { analysis, segmentation, edit }) => {
    const outcome = await runBoundaryCommand({ analysis, segmentation }, commandFor(edit));

    expect(outcome.changes).toStrictEqual({ intent: 'command' });
    expect(outcome.resultSegmentation).toStrictEqual(segmentation);
  });
});
