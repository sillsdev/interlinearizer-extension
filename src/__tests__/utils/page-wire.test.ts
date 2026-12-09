import type { Segment, TokenAnalysis, TokenAnalysisLink } from 'interlinearizer';
import type { SegmentPage } from '../../types/segment-pages';
import { emptyAnalysis } from '../../types/empty-factories';
import { decodeSegmentPage, encodeSegmentPage } from '../../utils/page-wire';
import { FIXTURE_STAMPS, makePhraseLink, makeTokenLink, makeVerseBook } from '../test-helpers';

const BOOK = makeVerseBook([
  { sid: 'GEN 29:1', text: 'Then Jacob went on his journey.' },
  { sid: 'GEN 29:2', text: 'And he looked' },
]);

const UUID_A = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
const UUID_B = 'ffffffff-0000-4fff-8000-123456789abc';

function pageOf(
  segments: readonly Segment[] = BOOK.segments,
  analysis: Partial<NonNullable<SegmentPage['analysis']>> = {},
): SegmentPage {
  return {
    textVersion: 'v1',
    start: 0,
    segments,
    analysis: {
      ...emptyAnalysis(),
      poolBuckets: {},
      staleFreeTranslations: { bySegment: {}, orphanedAfter: {}, orphanedAhead: [] },
      phraseSpans: {},
      ...analysis,
    },
  };
}

function payload(id: string, extra: Partial<TokenAnalysis> = {}): TokenAnalysis {
  return { id, ...FIXTURE_STAMPS, surfaceText: 'looked', gloss: { en: 'saw' }, ...extra };
}

function link(id: string, analysisId: string): TokenAnalysisLink {
  return makeTokenLink(analysisId, 'GEN 29:2:7', { id, surfaceText: 'looked' });
}

/** The value that row `row` of a wire table holds under `key`. */
function rowValue(table: { keys: string[][]; rows: unknown[][] }, key: string, row = 0): unknown {
  const [index, ...values] = table.rows[row];
  return values[table.keys[Number(index)].indexOf(key)];
}

/** The wire form of `page`, parsed. */
function wireOf(page: SegmentPage) {
  return JSON.parse(encodeSegmentPage(page));
}

/** `page` written and read back, serialized, so that key order counts. */
function roundTrip(page: SegmentPage): string {
  return JSON.stringify(decodeSegmentPage(encodeSegmentPage(page)));
}

describe('encodeSegmentPage', () => {
  it("writes each token as its offsets, flagging punctuation, under its segment's writing system", () => {
    const { tokens } = wireOf(pageOf()).segments[0];

    expect(tokens.writingSystem).toBe(BOOK.segments[0].tokens[0].writingSystem);
    expect(tokens.rows.slice(-2)).toStrictEqual([
      [23, 30],
      [30, 31, 1],
    ]);
  });

  it('keeps whole a token whose ref is not its segment id and offset', () => {
    const [segment] = BOOK.segments;
    const moved = { ...segment.tokens[0], ref: 'GEN 29:1:99' };

    const { tokens } = wireOf(pageOf([{ ...segment, tokens: [moved, ...segment.tokens.slice(1)] }]))
      .segments[0];

    expect(tokens.rows[0]).toStrictEqual(moved);
  });

  it("writes an exact createdAt as milliseconds after its table's earliest", () => {
    const later = payload('ta-2', {
      createdAt: '2026-01-01T00:00:02.000Z',
      updatedAt: '2026-01-01T00:00:02.000Z',
    });

    const table = wireOf(pageOf(BOOK.segments, { tokenAnalyses: [payload('ta-1'), later] }))
      .analysis.tokenAnalyses;

    expect(table.base).toBe(Date.parse(FIXTURE_STAMPS.createdAt));
    expect([rowValue(table, 'createdAt', 0), rowValue(table, 'createdAt', 1)]).toStrictEqual([
      0, 2000,
    ]);
  });

  it('writes an exact updatedAt as milliseconds after its createdAt', () => {
    const edited = payload('ta', { updatedAt: '2026-01-01T00:00:01.500Z' });

    const table = wireOf(pageOf(BOOK.segments, { tokenAnalyses: [edited] })).analysis.tokenAnalyses;

    expect(rowValue(table, 'updatedAt')).toBe(1500);
  });

  it('leaves alone a column that its table does not name, even one that another table writes shorter', () => {
    // No payload type declares `analysisId`; a later model's field would reach the codec like this.
    // `producer` lets the object pass as a partial payload.
    const laterField = { producer: 'parser', analysisId: UUID_A };

    const table = wireOf(pageOf(BOOK.segments, { tokenAnalyses: [payload('ta', laterField)] }))
      .analysis.tokenAnalyses;

    expect(rowValue(table, 'analysisId')).toBe(UUID_A);
  });

  it("writes a link's payload on the page as its place among the page's payloads", () => {
    const table = wireOf(
      pageOf(BOOK.segments, {
        tokenAnalysisLinks: [link('tl', 'ta')],
        tokenAnalyses: [payload('other'), payload('ta')],
      }),
    ).analysis.tokenAnalysisLinks;

    expect(rowValue(table, 'analysisId')).toBe(1);
  });

  it("writes a bucket's payload on the page as its place among the page's payloads", () => {
    const { poolBuckets } = wireOf(
      pageOf(BOOK.segments, {
        tokenAnalyses: [payload('ta')],
        poolBuckets: { looked: [{ analysisId: 'ta', frequency: 2 }] },
      }),
    ).analysis;

    expect(poolBuckets.looked).toStrictEqual([0, 2]);
  });

  it('packs a UUID naming a payload off the page in 22 characters', () => {
    const table = wireOf(pageOf(BOOK.segments, { tokenAnalysisLinks: [link(UUID_A, UUID_B)] }))
      .analysis.tokenAnalysisLinks;

    expect(rowValue(table, 'analysisId')).toStrictEqual(expect.stringMatching(/^[\w-]{22}$/));
  });

  it('packs the UUIDs of a column that also holds other ids, leaving the others as they are', () => {
    const table = wireOf(
      pageOf(BOOK.segments, { tokenAnalyses: [payload('pt9:ta:GEN 29:2:7:0'), payload(UUID_A)] }),
    ).analysis.tokenAnalyses;

    expect([rowValue(table, 'id', 0), rowValue(table, 'id', 1)]).toStrictEqual([
      'pt9:ta:GEN 29:2:7:0',
      expect.stringMatching(/^[\w-]{22}$/),
    ]);
  });

  it('refuses an id that is not a UUID but has the shape of a packed one', () => {
    const page = pageOf(BOOK.segments, { tokenAnalyses: [payload('a'.repeat(22))] });

    expect(() => encodeSegmentPage(page)).toThrow('shaped like a packed UUID');
  });

  it("spreads a link's token and a payload's gloss into a column per key", () => {
    const { analysis } = wireOf(
      pageOf(BOOK.segments, {
        tokenAnalysisLinks: [link('tl', 'ta')],
        tokenAnalyses: [payload('ta')],
      }),
    );

    expect(analysis.tokenAnalysisLinks.keys[0]).toContain('token.tokenRef');
    expect(analysis.tokenAnalyses.keys[0]).toContain('gloss.en');
  });

  it("writes the payloads' morphemes as rows of one table, and each payload's morphemes as their count", () => {
    const { analysis } = wireOf(
      pageOf(BOOK.segments, {
        tokenAnalyses: [
          payload('ta-1', { morphemes: [{ id: 'm0', form: 'walk', writingSystem: 'en' }] }),
          payload('ta-2', {
            morphemes: [
              { id: 'm0', form: 'look', writingSystem: 'en' },
              { id: 'm1', form: '-ed', writingSystem: 'en' },
            ],
          }),
        ],
      }),
    );

    expect([0, 1].map((row) => rowValue(analysis.tokenAnalyses, 'morphemes', row))).toStrictEqual([
      1, 2,
    ]);
    expect([0, 1, 2].map((row) => rowValue(analysis.morphemes, 'form', row))).toStrictEqual([
      'walk',
      'look',
      '-ed',
    ]);
  });

  it('packs each payload id of the pool buckets that is a UUID, leaving the others as they are', () => {
    const { poolBuckets } = wireOf(
      pageOf(BOOK.segments, {
        poolBuckets: {
          looked: [
            { analysisId: 'ta', frequency: 1 },
            { analysisId: UUID_A, frequency: 3 },
          ],
        },
      }),
    ).analysis;

    expect(poolBuckets.looked).toStrictEqual(['ta', 1, expect.stringMatching(/^[\w-]{22}$/), 3]);
  });
});

describe('decodeSegmentPage', () => {
  it.each<[string, SegmentPage]>([
    ['segments of words and punctuation', pageOf()],
    ['a segment with no tokens', pageOf([{ ...BOOK.segments[1], baselineText: '', tokens: [] }])],
    [
      'a token kept whole',
      pageOf([{ ...BOOK.segments[0], tokens: [{ ...BOOK.segments[0].tokens[0], ref: 'x' }] }]),
    ],
    [
      'links and payloads with UUIDs, spread objects and timestamps',
      pageOf(BOOK.segments, {
        tokenAnalysisLinks: [link(UUID_A, UUID_B)],
        tokenAnalyses: [
          payload(UUID_B, {
            updatedAt: '2026-02-01T00:00:00.000Z',
            morphemes: [{ id: UUID_A, form: 'look', writingSystem: 'en' }],
          }),
        ],
      }),
    ],
    [
      'links on and off the page, to payloads on and off it',
      pageOf(BOOK.segments, {
        tokenAnalysisLinks: [
          link(UUID_A, 'ta'),
          { ...link('tl-off', UUID_B), token: { tokenRef: 'EXO 1:1:0', surfaceText: 'gone' } },
          { ...link('tl-drift', 'ta'), token: { tokenRef: 'GEN 29:2:7', surfaceText: 'look' } },
        ],
        tokenAnalyses: [payload('ta')],
        phraseAnalysisLinks: [makePhraseLink('pl', ['GEN 29:2:0', 'GEN 29:2:4'])],
        phraseAnalyses: [{ id: 'pl', ...FIXTURE_STAMPS, surfaceText: 'And he' }],
        segmentAnalysisLinks: [
          { id: 'sl', analysisId: 'sa', segmentId: 'GEN 29:2', status: 'stale', ...FIXTURE_STAMPS },
        ],
        segmentAnalyses: [{ id: 'sa', ...FIXTURE_STAMPS, surfaceText: 'And he looked' }],
      }),
    ],
    [
      'a link to a payload off the page whose id is not a UUID',
      pageOf(BOOK.segments, { tokenAnalysisLinks: [link(UUID_A, 'ta')] }),
    ],
    [
      'pool buckets naming payloads on and off the page',
      pageOf(BOOK.segments, {
        tokenAnalyses: [payload('ta')],
        poolBuckets: {
          looked: [
            { analysisId: 'ta', frequency: 3 },
            { analysisId: 'tb', frequency: 1 },
          ],
        },
      }),
    ],
    [
      'a table whose ids are not all UUIDs',
      pageOf(BOOK.segments, { tokenAnalyses: [payload(UUID_A), payload('ta-2')] }),
    ],
    [
      'timestamps that are not exact milliseconds',
      pageOf(BOOK.segments, {
        tokenAnalyses: [payload('ta', { createdAt: '2026-01-01', updatedAt: '2026-01-02' })],
      }),
    ],
    [
      'timestamps that are not dates',
      pageOf(BOOK.segments, {
        tokenAnalyses: [payload('ta', { createdAt: 'yesterday', updatedAt: 'today' })],
      }),
    ],
    [
      'an updatedAt that is not an exact millisecond after an exact createdAt',
      pageOf(BOOK.segments, { tokenAnalyses: [payload('ta', { updatedAt: '2026-01-02' })] }),
    ],
    [
      'payloads whose morphemes differ in keys, with no morphemes field, an empty list, and one morpheme after it',
      pageOf(BOOK.segments, {
        tokenAnalyses: [
          payload('ta-1', {
            morphemes: [
              { id: 'm0', form: 'look', writingSystem: 'en', gloss: { en: 'see', fr: 'voir' } },
              {
                id: 'm1',
                form: '-ed',
                writingSystem: 'en',
                entryRef: { authority: 'elsewhere', entryId: 'e' },
              },
            ],
          }),
          payload('ta-2'),
          payload('ta-3', { morphemes: [] }),
          payload('ta-4', { morphemes: [{ id: 'm0', form: 'he', writingSystem: 'en' }] }),
        ],
      }),
    ],
    [
      'a gloss with no languages',
      pageOf(BOOK.segments, { tokenAnalyses: [payload('ta', { gloss: {} })] }),
    ],
    [
      'pool buckets with UUIDs',
      pageOf(BOOK.segments, {
        poolBuckets: {
          looked: [
            { analysisId: UUID_A, frequency: 3 },
            { analysisId: UUID_B, frequency: 1 },
          ],
          he: [],
        },
      }),
    ],
    [
      'pool buckets with an id that is not a UUID',
      pageOf(BOOK.segments, {
        poolBuckets: {
          looked: [{ analysisId: UUID_A, frequency: 3 }],
          he: [{ analysisId: 'ta', frequency: 1 }],
        },
      }),
    ],
    ['a page with no analysis', { textVersion: 'v1', start: 2, segments: BOOK.segments }],
  ])('reads back %s exactly, keys in their original order', (_name, page) => {
    expect(roundTrip(page)).toBe(JSON.stringify(page));
  });
});
