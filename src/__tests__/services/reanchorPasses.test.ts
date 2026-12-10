/// <reference types="jest" />

import type { Book, DraftProject, TextAnalysis } from 'interlinearizer';
import { DraftRepository } from '../../services/draftRepository';
import { EditHistory } from '../../services/editHistory';
import { reanchorRestored, reanchorStoredBook } from '../../services/reanchorPasses';
import { emptyAnalysis, emptyDraft } from '../../types/empty-factories';
import { missingBook } from '../../utils/reanchor-analysis';
import {
  creating,
  deleting,
  FIXTURE_STAMPS,
  makePhraseLink,
  makeSegmentLink,
  makeTokenLink,
  makeVerseBook,
  memoryStorage,
  seedRepository,
  silentLogger,
  tokenRefOf,
  updating,
} from '../test-helpers';

const SOURCE = 'src';

/** A book of one verse reading `text`. */
function verseBook(sid: string, text: string): Book {
  return makeVerseBook([{ sid, text }]);
}

/** An analysis glossing `word` where `book` has it, under the link id `linkId`. */
function glossing(book: Book, word: string, linkId: string): TextAnalysis {
  return {
    ...emptyAnalysis(),
    tokenAnalyses: [{ ...FIXTURE_STAMPS, id: `ta-${word}`, surfaceText: word }],
    tokenAnalysisLinks: [
      makeTokenLink(`ta-${word}`, tokenRefOf(book, word), { surfaceText: word, id: linkId }),
    ],
  };
}

/** Genesis with "beta" glossed under link `tl-gen`, as {@link storedDraft} holds it by default. */
const GENESIS = glossing(verseBook('GEN 1:1', 'alpha beta'), 'beta', 'tl-gen');

/** Exodus with "delta" glossed under link `tl-exo`, as {@link storedDraft} holds it by default. */
const EXODUS = glossing(verseBook('EXO 1:1', 'gamma delta'), 'delta', 'tl-exo');

/**
 * Genesis glossed on "beta" and Exodus on "delta", stored in memory, with a history over the draft
 * that re-anchors what it restores.
 */
async function storedDraft(extra: Partial<DraftProject> = {}) {
  const { storage } = memoryStorage();
  const draft: DraftProject = {
    ...emptyDraft(SOURCE),
    analysis: {
      ...emptyAnalysis(),
      tokenAnalyses: [...GENESIS.tokenAnalyses, ...EXODUS.tokenAnalyses],
      tokenAnalysisLinks: [...GENESIS.tokenAnalysisLinks, ...EXODUS.tokenAnalysisLinks],
    },
    ...extra,
  };
  await seedRepository(new DraftRepository(storage, SOURCE, silentLogger()), draft);
  const repository = new DraftRepository(storage, SOURCE, silentLogger());
  const history = new EditHistory(repository, reanchorRestored(repository));
  const stored = async () =>
    (await new DraftRepository(storage, SOURCE, silentLogger()).exportAll()).draft;
  return { repository, history, stored };
}

const EARLIER = '2026-01-01T00:00:00.000Z';
const LATER = '2026-02-01T00:00:00.000Z';

/** A stale link glossing "beta" in "alpha beta" as `analysisId`, last written at `updatedAt`. */
function staleOnBeta(id: string, analysisId: string, updatedAt: string) {
  return {
    ...makeTokenLink(analysisId, tokenRefOf(verseBook('GEN 1:1', 'alpha beta'), 'beta'), {
      surfaceText: 'beta',
      id,
      status: 'stale',
    }),
    updatedAt,
  };
}

const EARLIER_STALE = staleOnBeta('tl-earlier', 'ta-beta', EARLIER);
const LATER_STALE = staleOnBeta('tl-later', 'ta-beta-2', LATER);

/** The analyses the stale links on "beta" name. */
const BETA_ANALYSES = [
  { ...FIXTURE_STAMPS, id: 'ta-beta', surfaceText: 'beta' },
  { ...FIXTURE_STAMPS, id: 'ta-beta-2', surfaceText: 'beta' },
];

function linkNamed(draft: DraftProject, id: string) {
  const link = draft.analysis.tokenAnalysisLinks.find((l) => l.id === id);
  if (!link) throw new Error(`no link ${id}`);
  return link;
}

describe('reanchorStoredBook', () => {
  it("re-anchors the stored draft to the book's current text, leaving other books alone", async () => {
    const { repository, history, stored } = await storedDraft();
    const edited = verseBook('GEN 1:1', 'alpha and beta');

    const applied = await reanchorStoredBook(repository, history, edited);

    const draft = await stored();
    expect(linkNamed(draft, 'tl-gen').token.tokenRef).toBe(tokenRefOf(edited, 'beta'));
    expect(linkNamed(draft, 'tl-exo').token.tokenRef).toBe('EXO 1:1:6');
    expect(applied?.changes.tokenAnalysisLinks?.puts.map(({ id }) => id)).toEqual(['tl-gen']);
  });

  it('returns what restores what the pass replaced', async () => {
    const { repository, history } = await storedDraft();
    const before = linkNamed((await repository.exportAll()).draft, 'tl-gen');

    const applied = await reanchorStoredBook(
      repository,
      history,
      verseBook('GEN 1:1', 'alpha and beta'),
    );

    expect(applied?.inverse.tokenAnalysisLinks?.updates).toStrictEqual([
      { before: linkNamed((await repository.exportAll()).draft, 'tl-gen'), after: before },
    ]);
  });

  it.each([false, true])(
    'leaves a draft whose unsaved mark is %s as it was, a pass being no edit',
    async (dirty) => {
      const { repository, history, stored } = await storedDraft({ dirty });

      await reanchorStoredBook(repository, history, verseBook('GEN 1:1', 'alpha and beta'));

      await expect(stored()).resolves.toMatchObject({ dirty });
    },
  );

  it('only records the text when the draft already reads as the book does', async () => {
    const { repository, history } = await storedDraft();
    const book = verseBook('GEN 1:1', 'alpha beta');

    await expect(reanchorStoredBook(repository, history, book)).resolves.toBeUndefined();

    await expect(repository.getDraftState()).resolves.toMatchObject({
      anchoredVersions: { GEN: book.textVersion },
    });
  });

  it('writes nothing over a book the draft holds nothing in, so no draft is stored', async () => {
    const { storage, records } = memoryStorage();
    const repository = new DraftRepository(storage, SOURCE, silentLogger());
    const history = new EditHistory(repository, reanchorRestored(repository));

    await reanchorStoredBook(repository, history, verseBook('GEN 1:1', 'alpha beta'));

    expect([...records.keys()]).toEqual([]);
  });

  it('records the text over a book the draft holds nothing in but records as anchored', async () => {
    const { repository, history } = await storedDraft();
    await reanchorStoredBook(repository, history, verseBook('GEN 1:1', 'alpha and beta'));
    const link = linkNamed((await repository.exportAll()).draft, 'tl-gen');
    await history.apply({ intent: 'deleteLinks', tokenAnalysisLinks: deleting([link]) });
    const book = verseBook('GEN 1:1', 'alpha beta');

    await reanchorStoredBook(repository, history, book);

    await expect(repository.getDraftState()).resolves.toMatchObject({
      anchoredVersions: { GEN: book.textVersion },
    });
  });

  it("moves the draft's splits in the book, keeping its record", async () => {
    const before = verseBook('GEN 1:1', 'alpha beta');
    const { repository, history, stored } = await storedDraft({
      suggestedDescription: 'Named',
      segmentation: {
        removedVerseStarts: [],
        addedStarts: [{ tokenRef: tokenRefOf(before, 'beta'), surfaceText: 'beta' }],
      },
    });
    const edited = verseBook('GEN 1:1', 'alpha and beta');

    await reanchorStoredBook(repository, history, edited);

    const draft = await stored();
    expect(draft.segmentation?.addedStarts).toEqual([
      { tokenRef: tokenRefOf(edited, 'beta'), surfaceText: 'beta' },
    ]);
    expect(draft.suggestedDescription).toBe('Named');
  });

  it('stales the links into a book the text lacks', async () => {
    const { repository, history, stored } = await storedDraft();

    await reanchorStoredBook(repository, history, missingBook('GEN'));

    const draft = await stored();
    expect(linkNamed(draft, 'tl-gen').status).toBe('stale');
    expect(linkNamed(draft, 'tl-exo').status).toBe('approved');
  });

  it('records the pass it applies, so that an undo re-anchors what it restores', async () => {
    const { repository, history, stored } = await storedDraft();
    const link = linkNamed(await stored(), 'tl-gen');
    await history.apply({
      intent: 'suggest',
      tokenAnalysisLinks: updating({ before: link, after: { ...link, status: 'suggested' } }),
    });
    const edited = verseBook('GEN 1:1', 'alpha and beta');

    await reanchorStoredBook(repository, history, edited);
    await history.undo();

    expect(linkNamed(await stored(), 'tl-gen')).toMatchObject({
      status: 'approved',
      token: { tokenRef: tokenRefOf(edited, 'beta') },
    });
  });

  it('re-anchors links that an undo restores into a book the draft held nothing in', async () => {
    const { repository, history, stored } = await storedDraft();
    const link = linkNamed(await stored(), 'tl-gen');
    await history.apply({
      intent: 'deleteLinks',
      tokenAnalysisLinks: deleting([link]),
    });
    const edited = verseBook('GEN 1:1', 'alpha and beta');

    await reanchorStoredBook(repository, history, edited);
    await history.undo();

    expect(linkNamed(await stored(), 'tl-gen')).toMatchObject({
      status: 'approved',
      token: { tokenRef: tokenRefOf(edited, 'beta') },
    });
  });

  it('re-anchors a split that an undo restores into a book the draft held nothing in', async () => {
    const leviticus = verseBook('LEV 1:1', 'epsilon zeta');
    const split = { tokenRef: tokenRefOf(leviticus, 'zeta'), surfaceText: 'zeta' };
    const { repository, history, stored } = await storedDraft({
      segmentation: { removedVerseStarts: [], addedStarts: [split] },
    });
    await history.apply({
      intent: 'merge',
      scope: {
        before: await repository.getScope(),
        after: { ...(await repository.getScope()), segmentation: undefined },
      },
    });
    const edited = verseBook('LEV 1:1', 'epsilon and zeta');

    await reanchorStoredBook(repository, history, edited);
    await history.undo();

    expect((await stored()).segmentation?.addedStarts).toEqual([
      { tokenRef: tokenRefOf(edited, 'zeta'), surfaceText: 'zeta' },
    ]);
  });

  it('revives on an undo a kept free translation that a later pass staled', async () => {
    const { repository, history, stored } = await storedDraft({
      analysis: {
        ...emptyAnalysis(),
        segmentAnalyses: [{ ...FIXTURE_STAMPS, id: 'sa', surfaceText: 'alpha beta' }],
        segmentAnalysisLinks: [makeSegmentLink('sa', 'GEN 1:1')],
      },
    });
    await reanchorStoredBook(repository, history, verseBook('GEN 1:1', 'alpha gamma'));
    const {
      segmentAnalyses: [analysis],
      segmentAnalysisLinks: [link],
    } = (await stored()).analysis;
    await history.apply({
      intent: 'keep',
      segmentAnalyses: updating({
        before: analysis,
        after: { ...analysis, surfaceText: 'alpha gamma' },
      }),
      segmentAnalysisLinks: updating({ before: link, after: { ...link, status: 'approved' } }),
    });
    await reanchorStoredBook(repository, history, verseBook('GEN 1:1', 'alpha beta'));

    await history.undo();

    expect((await stored()).analysis.segmentAnalysisLinks).toMatchObject([{ status: 'approved' }]);
  });

  it('removes on a redo the split that an undo restored and re-anchored', async () => {
    const leviticus = verseBook('LEV 1:1', 'epsilon zeta');
    const split = { tokenRef: tokenRefOf(leviticus, 'zeta'), surfaceText: 'zeta' };
    const { repository, history, stored } = await storedDraft({
      segmentation: { removedVerseStarts: [], addedStarts: [split] },
    });
    const scope = await repository.getScope();
    await history.apply({
      intent: 'merge',
      scope: { before: scope, after: { ...scope, segmentation: undefined } },
    });
    await reanchorStoredBook(repository, history, verseBook('LEV 1:1', 'epsilon and zeta'));
    await history.undo();

    await history.redo();

    expect((await stored()).segmentation).toBeUndefined();
  });

  it('re-anchors links that a redo restores into a book the draft held nothing in', async () => {
    const { repository, history, stored } = await storedDraft();
    const link = linkNamed(await stored(), 'tl-gen');
    await history.apply({
      intent: 'deleteLinks',
      tokenAnalysisLinks: deleting([link]),
    });
    await history.apply({
      intent: 'restoreLinks',
      tokenAnalysisLinks: creating([link]),
    });
    await history.undo();
    const edited = verseBook('GEN 1:1', 'alpha and beta');

    await reanchorStoredBook(repository, history, edited);
    await history.redo();

    expect(linkNamed(await stored(), 'tl-gen').token.tokenRef).toBe(tokenRefOf(edited, 'beta'));
  });

  it.each([
    ['earlier', [EARLIER_STALE, LATER_STALE]],
    ['later', [LATER_STALE, EARLIER_STALE]],
  ])(
    'revives the later-written of two stale links on one token, stored %s first',
    async (_, tokenAnalysisLinks) => {
      const { repository, history, stored } = await storedDraft({
        analysis: { ...emptyAnalysis(), tokenAnalyses: BETA_ANALYSES, tokenAnalysisLinks },
      });

      await reanchorStoredBook(repository, history, verseBook('GEN 1:1', 'alpha beta'));

      const draft = await stored();
      expect(linkNamed(draft, 'tl-later').status).toBe('approved');
      expect(linkNamed(draft, 'tl-earlier').status).toBe('stale');
    },
  );

  it('records the pass over a book the draft links into, though it changes nothing', async () => {
    const { repository, history } = await storedDraft();
    const genesis = verseBook('GEN 1:1', 'alpha beta');
    const applyPass = jest.spyOn(history, 'applyPass');

    await reanchorStoredBook(repository, history, genesis);

    expect(applyPass).toHaveBeenCalledWith(genesis, undefined);
  });

  it('records the pass over a book the draft only splits', async () => {
    const leviticus = verseBook('LEV 1:1', 'epsilon zeta');
    const { repository, history } = await storedDraft({
      segmentation: {
        removedVerseStarts: [],
        addedStarts: [{ tokenRef: tokenRefOf(leviticus, 'zeta'), surfaceText: 'zeta' }],
      },
    });
    const applyPass = jest.spyOn(history, 'applyPass');

    await reanchorStoredBook(repository, history, leviticus);

    expect(applyPass).toHaveBeenCalledWith(leviticus, undefined);
  });
});

describe('reanchorRestored', () => {
  it('re-anchors what the changes would restore, applying nothing', async () => {
    const { repository, stored } = await storedDraft();
    const before = verseBook('GEN 1:1', 'alpha beta');
    const edited = verseBook('GEN 1:1', 'alpha and beta');
    const restoring = {
      intent: 'undo',
      tokenAnalysisLinks: creating([
        makeTokenLink('ta-beta', tokenRefOf(before, 'beta'), { surfaceText: 'beta', id: 'tl-2' }),
      ]),
    };
    const apply = jest.spyOn(repository, 'apply');

    const changes = await reanchorRestored(repository)(restoring, [edited]);

    const puts = changes?.tokenAnalysisLinks?.updates.map(({ after }) => after);
    expect(puts).toHaveLength(2);
    expect(puts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'tl-gen' }),
        expect.objectContaining({
          id: 'tl-2',
          token: { tokenRef: tokenRefOf(edited, 'beta'), surfaceText: 'beta' },
        }),
      ]),
    );
    expect(apply).not.toHaveBeenCalled();
    expect((await stored()).analysis.tokenAnalysisLinks).toHaveLength(2);
  });

  it('revives a restored stale link written later than a stored one on its token', async () => {
    const { repository } = await storedDraft({
      analysis: {
        ...emptyAnalysis(),
        tokenAnalyses: BETA_ANALYSES,
        tokenAnalysisLinks: [EARLIER_STALE],
      },
    });
    const restoring = {
      intent: 'undo',
      tokenAnalysisLinks: creating([LATER_STALE]),
    };

    const changes = await reanchorRestored(repository)(restoring, [
      verseBook('GEN 1:1', 'alpha beta'),
    ]);

    expect(
      changes?.tokenAnalysisLinks?.updates.map(({ after: { id, status } }) => [id, status]),
    ).toEqual([['tl-later', 'approved']]);
  });

  it('re-anchors to each book in turn', async () => {
    const { repository } = await storedDraft();

    const changes = await reanchorRestored(repository)({ intent: 'undo' }, [
      verseBook('GEN 1:1', 'alpha and beta'),
      missingBook('EXO'),
    ]);

    expect(
      changes?.tokenAnalysisLinks?.updates.map(({ after: { id, status } }) => [id, status]),
    ).toEqual([
      ['tl-gen', 'approved'],
      ['tl-exo', 'stale'],
    ]);
  });

  it('stales a restored translation whose stored payload no link names', async () => {
    const before = verseBook('GEN 1:1', 'alpha beta');
    const { repository } = await storedDraft({
      analysis: {
        ...emptyAnalysis(),
        segmentAnalyses: [
          {
            ...FIXTURE_STAMPS,
            id: 'sa-1',
            surfaceText: before.segments[0].baselineText,
            freeTranslation: { en: 'first second' },
          },
        ],
      },
    });
    const restoring = {
      intent: 'undo',
      segmentAnalysisLinks: creating([
        makeSegmentLink('sa-1', before.segments[0].id, { id: 'sl-1' }),
      ]),
    };

    const changes = await reanchorRestored(repository)(restoring, [
      verseBook('GEN 1:1', 'alpha gamma'),
    ]);

    expect(changes?.segmentAnalysisLinks?.updates.map(({ after }) => after)).toEqual([
      expect.objectContaining({ id: 'sl-1', status: 'stale' }),
    ]);
  });

  it('leaves out a link that a deleted token analysis takes with it', async () => {
    const { repository } = await storedDraft();

    const changes = await reanchorRestored(repository)(
      {
        intent: 'undo',
        tokenAnalyses: deleting([{ ...FIXTURE_STAMPS, id: 'ta-beta', surfaceText: 'beta' }]),
      },
      [verseBook('GEN 1:1', 'alpha and beta'), verseBook('EXO 1:1', 'gamma and delta')],
    );

    expect(changes?.tokenAnalysisLinks?.updates.map(({ after: { id } }) => id)).toEqual(['tl-exo']);
  });

  it('leaves out a link that a deleted phrase analysis takes with it', async () => {
    const before = verseBook('GEN 1:1', 'alpha beta');
    const phrase = { ...FIXTURE_STAMPS, id: 'pa-1', surfaceText: 'alpha beta' };
    const { repository } = await storedDraft({
      analysis: {
        ...emptyAnalysis(),
        tokenAnalyses: EXODUS.tokenAnalyses,
        tokenAnalysisLinks: EXODUS.tokenAnalysisLinks,
        phraseAnalyses: [phrase],
        phraseAnalysisLinks: [
          makePhraseLink(
            'pa-1',
            [tokenRefOf(before, 'alpha'), tokenRefOf(before, 'beta')],
            ['alpha', 'beta'],
          ),
        ],
      },
    });

    const changes = await reanchorRestored(repository)(
      {
        intent: 'undo',
        phraseAnalyses: deleting([phrase]),
      },
      [verseBook('GEN 1:1', 'alpha and beta'), verseBook('EXO 1:1', 'gamma and delta')],
    );

    expect(changes?.phraseAnalysisLinks).toBeUndefined();
    expect(changes?.tokenAnalysisLinks?.updates.map(({ after: { id } }) => id)).toEqual(['tl-exo']);
  });

  it('gives nothing when what the changes would restore already reads as the books do', async () => {
    const { repository } = await storedDraft();

    await expect(
      reanchorRestored(repository)({ intent: 'undo' }, [verseBook('GEN 1:1', 'alpha beta')]),
    ).resolves.toBeUndefined();
  });
});
