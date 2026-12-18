/// <reference types="jest" />

import type { Book, TokenAnalysis, TokenAnalysisLink } from 'interlinearizer';
import { DraftRepository } from '../../services/draftRepository';
import { EditHistory, type ReanchorBooks } from '../../services/editHistory';
import type { ChangeSet } from '../../types/analysis-repository';
import { emptyDraft } from '../../types/empty-factories';
import { applyChangeSet, mergeChangeSets } from '../../utils/change-set';
import { reanchorChangesForBook } from '../../utils/reanchor-changes';
import { MAX_UNDO_STEPS } from '../../services/editHistory';
import {
  FIXTURE_STAMPS,
  makeTokenLink,
  makeVerseBook,
  creating,
  deleting,
  memoryStorage,
  seedRepository,
  silentLogger,
  tokenRefOf,
  updating,
} from '../test-helpers';

function payload(id: string): TokenAnalysis {
  return { id, ...FIXTURE_STAMPS, surfaceText: id };
}

function creatingPayload(id: string): ChangeSet {
  return { intent: `put ${id}`, tokenAnalyses: creating([payload(id)]) };
}

/**
 * A history over an empty draft in memory, refusing writes as `assertWritable` does, with ways to
 * read back the stored payload ids and whether the stored draft is marked unsaved.
 */
function makeHistory(assertWritable?: () => void) {
  const { storage } = memoryStorage();
  const repository = new DraftRepository(storage, 'src', silentLogger());
  const stored = async () =>
    (await new DraftRepository(storage, 'src', silentLogger()).exportAll()).draft;
  const storedIds = async () => (await stored()).analysis.tokenAnalyses.map(({ id }) => id).sort();
  const storedDirty = async () => (await stored()).dirty;
  return {
    history: new EditHistory(repository, undefined, assertWritable),
    repository,
    storedIds,
    storedDirty,
  };
}

describe('EditHistory', () => {
  it('applies an edit through its repository', async () => {
    const { history, storedIds } = makeHistory();

    await history.apply(creatingPayload('a'));

    await expect(storedIds()).resolves.toStrictEqual(['a']);
  });

  it('undoes an edit by writing back only the fields it changed', async () => {
    const { history, repository } = makeHistory();
    await history.apply(creatingPayload('a'));
    await history.apply({
      intent: 'gloss',
      tokenAnalyses: updating({
        before: payload('a'),
        after: { ...payload('a'), gloss: { en: 'one' } },
      }),
    });
    await repository.apply({
      intent: 'tag',
      tokenAnalyses: updating({ before: payload('a'), after: { ...payload('a'), pos: 'noun' } }),
    });

    await history.undo();

    await expect(repository.getTokenAnalyses(['a'])).resolves.toStrictEqual([
      { ...payload('a'), pos: 'noun' },
    ]);
  });

  it('returns what an edit it applies changed, and what reverts it', async () => {
    const { history } = makeHistory();

    await expect(history.apply(creatingPayload('a'))).resolves.toStrictEqual({
      changes: { intent: 'put a', tokenAnalyses: { puts: [payload('a')], deletes: [] } },
      inverse: { intent: 'put a', tokenAnalyses: deleting([payload('a')]) },
    });
  });

  it('marks the draft unsaved', async () => {
    const { history, storedDirty } = makeHistory();

    await history.apply(creatingPayload('a'));

    await expect(storedDirty()).resolves.toBe(true);
  });

  it('leaves the draft saved when the edit keeps the mark', async () => {
    const { history, storedDirty } = makeHistory();

    await history.apply(creatingPayload('a'), { unsavedMark: 'keep' });

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('drops the anchor stamps of the books an edit names as unanchored', async () => {
    const { history, repository } = makeHistory();
    await history.apply({
      intent: 'link',
      tokenAnalysisLinks: creating([makeTokenLink('a', 'GEN 1:1:0')]),
    });
    await history.applyPass(
      { ...makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha' }]), textVersion: 'v1' },
      undefined,
    );

    await history.apply(creatingPayload('a'), { unanchored: ['GEN'] });

    expect((await repository.getDraftState()).anchoredVersions).toStrictEqual({});
  });

  it('marks the draft saved when the edit clears the mark', async () => {
    const { history, repository, storedDirty } = makeHistory();
    await seedRepository(repository, { ...emptyDraft('src'), dirty: true });

    await history.apply(creatingPayload('a'), { unsavedMark: 'clear' });

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('undoes edits latest first, returning what reverted each and what reverts that', async () => {
    const { history, storedIds } = makeHistory();
    await history.apply(creatingPayload('a'));
    await history.apply(creatingPayload('b'));

    await expect(history.undo()).resolves.toStrictEqual({
      changes: {
        intent: 'put b',
        tokenAnalyses: { puts: [], deletes: ['b'], removed: [payload('b')] },
      },
      inverse: creatingPayload('b'),
      dirty: true,
    });
    await expect(storedIds()).resolves.toStrictEqual(['a']);
    await history.undo();
    await expect(storedIds()).resolves.toStrictEqual([]);
  });

  it('redoes undone edits latest undone first, returning what made each again and what reverts that', async () => {
    const { history, storedIds } = makeHistory();
    await history.apply(creatingPayload('a'));
    await history.apply(creatingPayload('b'));
    await history.undo();
    await history.undo();

    await expect(history.redo()).resolves.toStrictEqual({
      changes: { intent: 'put a', tokenAnalyses: { puts: [payload('a')], deletes: [] } },
      inverse: { intent: 'put a', tokenAnalyses: deleting([payload('a')]) },
      dirty: true,
    });
    await expect(storedIds()).resolves.toStrictEqual(['a']);
    await history.redo();
    await expect(storedIds()).resolves.toStrictEqual(['a', 'b']);
  });

  it('returns with an undo and its redo the step the edit was applied as', async () => {
    const { history } = makeHistory();
    const step = { location: 'GEN 1:1:0' };
    await history.apply(creatingPayload('a'), { step });
    await history.apply(creatingPayload('b'));

    await history.undo();
    await expect(history.undo()).resolves.toMatchObject({ step });
    await expect(history.redo()).resolves.toMatchObject({ step });
    await expect(history.redo()).resolves.not.toHaveProperty('step');
  });

  it('an undo returns the links that the repository deleted with an analysis', async () => {
    const { history, repository } = makeHistory();
    const linked = makeTokenLink('a', 'GEN 1:1:0', { id: 'linked' });
    await history.apply(creatingPayload('a'));
    await repository.apply({ intent: 'link', tokenAnalysisLinks: creating([linked]) });

    const undone = await history.undo();

    expect(undone?.changes.tokenAnalysisLinks).toStrictEqual({
      puts: [],
      deletes: ['linked'],
      removed: [linked],
      taken: [linked],
    });
  });

  it('has nothing to undo before any edit', async () => {
    await expect(makeHistory().history.undo()).resolves.toBeUndefined();
  });

  it('has nothing to redo before any undo', async () => {
    const { history } = makeHistory();
    await history.apply(creatingPayload('a'));

    await expect(history.redo()).resolves.toBeUndefined();
  });

  it(`forgets the oldest edit once more than ${MAX_UNDO_STEPS} are undoable`, async () => {
    const { history, storedIds } = makeHistory();
    const times = (count: number, step: (i: number) => Promise<unknown>) =>
      Array.from({ length: count }).reduce<Promise<unknown>>(
        (previous, _, i) => previous.then(() => step(i)),
        Promise.resolve(),
      );
    await times(MAX_UNDO_STEPS + 1, (i) => history.apply(creatingPayload(`p${i}`)));
    await times(MAX_UNDO_STEPS, () => history.undo());

    await expect(history.undo()).resolves.toBeUndefined();
    await expect(storedIds()).resolves.toStrictEqual(['p0']);
  });

  it('drops the undone edits when a new edit is applied', async () => {
    const { history, storedIds } = makeHistory();
    await history.apply(creatingPayload('a'));
    await history.undo();

    await history.apply(creatingPayload('b'));

    await expect(history.redo()).resolves.toBeUndefined();
    await expect(storedIds()).resolves.toStrictEqual(['b']);
  });

  it('records no step for an edit that fails', async () => {
    const { history, repository } = makeHistory();
    jest.spyOn(repository, 'apply').mockRejectedValueOnce(new Error('disk full'));

    await expect(history.apply(creatingPayload('a'))).rejects.toThrow('disk full');

    await expect(history.undo()).resolves.toBeUndefined();
  });

  it('keeps an edit to undo when undoing it fails', async () => {
    const { history, repository, storedIds } = makeHistory();
    await history.apply(creatingPayload('a'));
    jest.spyOn(repository, 'apply').mockRejectedValueOnce(new Error('disk full'));

    await expect(history.undo()).rejects.toThrow('disk full');

    await history.undo();
    await expect(storedIds()).resolves.toStrictEqual([]);
  });

  it('keeps an undone edit to redo when redoing it fails', async () => {
    const { history, repository, storedIds } = makeHistory();
    await history.apply(creatingPayload('a'));
    await history.undo();
    jest.spyOn(repository, 'apply').mockRejectedValueOnce(new Error('disk full'));

    await expect(history.redo()).rejects.toThrow('disk full');

    await history.redo();
    await expect(storedIds()).resolves.toStrictEqual(['a']);
  });
});

describe("EditHistory's write check", () => {
  /** A write check that refuses once `locked` is set. */
  function lockable() {
    const lock = { locked: false };
    const assertWritable = () => {
      if (lock.locked) throw new Error('locked');
    };
    return { lock, assertWritable };
  }

  it('applies nothing and records no step for a refused edit', async () => {
    const { lock, assertWritable } = lockable();
    const { history, storedIds } = makeHistory(assertWritable);
    lock.locked = true;

    await expect(history.apply(creatingPayload('a'))).rejects.toThrow('locked');

    await expect(storedIds()).resolves.toStrictEqual([]);
    lock.locked = false;
    await expect(history.undo()).resolves.toBeUndefined();
  });

  it('keeps an edit to undo when the undo is refused', async () => {
    const { lock, assertWritable } = lockable();
    const { history, storedIds } = makeHistory(assertWritable);
    await history.apply(creatingPayload('a'));
    lock.locked = true;

    await expect(history.undo()).rejects.toThrow('locked');

    await expect(storedIds()).resolves.toStrictEqual(['a']);
    lock.locked = false;
    await history.undo();
    await expect(storedIds()).resolves.toStrictEqual([]);
  });

  it('keeps an undone edit to redo when the redo is refused', async () => {
    const { lock, assertWritable } = lockable();
    const { history, storedIds } = makeHistory(assertWritable);
    await history.apply(creatingPayload('a'));
    await history.undo();
    lock.locked = true;

    await expect(history.redo()).rejects.toThrow('locked');

    await expect(storedIds()).resolves.toStrictEqual([]);
    lock.locked = false;
    await history.redo();
    await expect(storedIds()).resolves.toStrictEqual(['a']);
  });

  it('refuses to mark the draft saved as restored', async () => {
    const { lock, assertWritable } = lockable();
    const { history, storedDirty } = makeHistory(assertWritable);
    await history.apply(creatingPayload('a'));
    lock.locked = true;

    await expect(history.markRestoredClean()).rejects.toThrow('locked');

    await expect(storedDirty()).resolves.toBe(true);
  });

  it('still marks the draft saved when the lock arms during an edit that clears the mark', async () => {
    const { lock, assertWritable } = lockable();
    const { history, repository, storedDirty } = makeHistory(assertWritable);
    const apply = repository.apply.bind(repository);
    jest.spyOn(repository, 'apply').mockImplementationOnce(async (...args) => {
      lock.locked = true;
      return apply(...args);
    });

    await history.apply(creatingPayload('a'), { unsavedMark: 'clear' });

    await expect(storedDirty()).resolves.toBe(false);
  });
});

describe("EditHistory's undo of an analysis delete", () => {
  /** A history over payload `a` with a link to it. */
  async function overLinkedPayload() {
    const made = makeHistory();
    const link = makeTokenLink('a', 'GEN 1:1:0');
    await made.repository.apply({
      intent: 'seed',
      tokenAnalyses: creating([payload('a')]),
      tokenAnalysisLinks: creating([link]),
    });
    return { ...made, link };
  }

  it('brings back the links that the delete took with it', async () => {
    const { history, repository, link } = await overLinkedPayload();
    await history.apply({ intent: 'delete a', tokenAnalyses: deleting([payload('a')]) });

    await history.undo();

    await expect(repository.findLinksToAnalyses(['a'])).resolves.toMatchObject({
      tokenAnalysisLinks: [link],
    });
  });

  it('takes the links again on redo', async () => {
    const { history, repository } = await overLinkedPayload();
    await history.apply({ intent: 'delete a', tokenAnalyses: deleting([payload('a')]) });
    await history.undo();

    await history.redo();

    await expect(repository.findLinksToAnalyses(['a'])).resolves.toMatchObject({
      tokenAnalysisLinks: [],
    });
  });
});

describe("EditHistory's clear", () => {
  it('leaves nothing to undo', async () => {
    const { history, storedIds } = makeHistory();
    await history.apply(creatingPayload('a'));

    history.clear();

    expect(history.canUndo).toBe(false);
    await expect(history.undo()).resolves.toBeUndefined();
    await expect(storedIds()).resolves.toStrictEqual(['a']);
  });

  it('leaves nothing to redo', async () => {
    const { history } = makeHistory();
    await history.apply(creatingPayload('a'));
    await history.undo();

    history.clear();

    expect(history.canRedo).toBe(false);
  });

  it('records a later edit as a step to undo', async () => {
    const { history, storedIds } = makeHistory();
    await history.apply(creatingPayload('a'));
    history.clear();

    await history.apply(creatingPayload('b'));
    await history.undo();

    await expect(storedIds()).resolves.toStrictEqual(['a']);
  });

  it('marks the draft saved when an undo returns to content saved before the clear', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'), { unsavedMark: 'clear' });
    history.clear();
    await history.apply(creatingPayload('b'));

    await history.undo();

    await expect(storedDirty()).resolves.toBe(false);
  });
});

describe("EditHistory's count of applies", () => {
  it('counts each edit, undo and redo it applies', async () => {
    const { history } = makeHistory();

    await history.apply(creatingPayload('a'));
    await history.undo();
    await history.redo();

    expect(history.applied).toBe(3);
  });

  it('counts an edit whose marking the draft saved fails', async () => {
    const { history, repository } = makeHistory();
    jest.spyOn(repository, 'markClean').mockRejectedValue(new Error('disk full'));

    await expect(history.apply(creatingPayload('a'), { unsavedMark: 'clear' })).rejects.toThrow(
      'disk full',
    );

    expect(history.applied).toBe(1);
  });

  it('counts no edit that fails to apply', async () => {
    const { history, repository } = makeHistory();
    jest.spyOn(repository, 'apply').mockRejectedValue(new Error('disk full'));

    await expect(history.apply(creatingPayload('a'))).rejects.toThrow('disk full');

    expect(history.applied).toBe(0);
  });

  it('counts no undo when there is nothing to undo', async () => {
    const { history } = makeHistory();

    await history.undo();

    expect(history.applied).toBe(0);
  });
});

describe("EditHistory's unsaved mark", () => {
  it('marks the draft saved when an undo leads back to content it was saved with', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'));

    await history.undo();

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('marks the draft unsaved when an undo leads away from content it was saved with', async () => {
    const { history, repository, storedDirty } = makeHistory();
    await seedRepository(repository, { ...emptyDraft('src'), dirty: true });
    await history.apply(creatingPayload('a'), { unsavedMark: 'clear' });

    await history.undo();

    await expect(storedDirty()).resolves.toBe(true);
  });

  it('marks the draft saved when a redo leads back to content an edit cleared the mark on', async () => {
    const { history, repository, storedDirty } = makeHistory();
    await seedRepository(repository, { ...emptyDraft('src'), dirty: true });
    await history.apply(creatingPayload('a'), { unsavedMark: 'clear' });
    await history.undo();

    await history.redo();

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('marks the draft saved when an undo or redo crosses an edit that kept the saved mark', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'), { unsavedMark: 'keep' });

    await history.undo();
    await expect(storedDirty()).resolves.toBe(false);
    await history.redo();
    await expect(storedDirty()).resolves.toBe(false);
  });

  it('marks the draft saved when an undo leads back to content that markClean marked saved', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'));
    await history.markClean();
    await history.apply(creatingPayload('b'));

    await history.undo();

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('marks the draft unsaved when an undo leads back to content saved before a later save', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'));
    await history.markClean();
    await history.apply(creatingPayload('b'));
    await history.markClean();

    await history.undo();

    await expect(storedDirty()).resolves.toBe(true);
  });

  it('marks the draft saved when an undo leads back to content saved before an edit cleared the mark', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'));
    await history.markClean();
    await history.apply(creatingPayload('b'));
    await history.apply(creatingPayload('c'), { unsavedMark: 'clear' });

    await history.undo();
    await history.undo();

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('marks the draft saved when an undo leads back to content saved before markRestoredClean', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'));
    await history.markClean();
    await history.apply(creatingPayload('b'));
    await history.markRestoredClean();
    await expect(storedDirty()).resolves.toBe(false);

    await history.undo();

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('marks the draft saved when an undo crosses an edit that kept the saved mark before markClean', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'), { unsavedMark: 'keep' });
    await history.markClean();

    await history.undo();

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('takes a save made outside the history as the only saved content once it next applies', async () => {
    const { history, repository, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'));
    await repository.markClean();

    await history.undo();
    await expect(storedDirty()).resolves.toBe(true);
    await history.redo();
    await expect(storedDirty()).resolves.toBe(false);
  });

  it('reports an undo as leaving the draft saved when the repository stores every apply as saved', async () => {
    const { history, repository } = makeHistory();
    const apply = repository.apply.bind(repository);
    jest.spyOn(repository, 'apply').mockImplementation(async (changes, options) => ({
      ...(await apply(changes, options)),
      wasDirty: false,
      dirty: false,
    }));
    await history.apply(creatingPayload('a'));

    await expect(history.undo()).resolves.toMatchObject({ dirty: false });
  });

  it('keeps an undo applied, and the draft unsaved, when marking the draft saved fails', async () => {
    const { history, repository, storedIds, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'));
    jest.spyOn(repository, 'markClean').mockRejectedValueOnce(new Error('disk full'));

    await expect(history.undo()).rejects.toThrow('disk full');

    await expect(storedIds()).resolves.toStrictEqual([]);
    await expect(storedDirty()).resolves.toBe(true);
    await expect(history.redo()).resolves.toBeDefined();
  });
});

describe("EditHistory's forgetting saves", () => {
  it('marks the draft unsaved when an undo leads back to content saved before the saves were forgotten', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'));

    history.forgetSaves(false);
    await history.undo();

    await expect(storedDirty()).resolves.toBe(true);
  });

  it('marks the draft saved when an undo leads back to saved content noted as empty', async () => {
    const { history, storedDirty } = makeHistory();
    history.noteEmpty();
    await history.apply(creatingPayload('a'));

    history.forgetSaves(false);
    await history.undo();

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('marks the draft saved when an undo leads back to saved content noted as empty, though a later save superseded it', async () => {
    const { history, repository, storedDirty } = makeHistory();
    history.noteEmpty();
    await history.apply(creatingPayload('a'));
    await history.markClean();

    history.forgetSaves(false);
    await repository.apply({ intent: 'unsave' });
    await history.undo();

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('marks the draft saved when an undo leads back to content noted as empty after it was saved', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'), { unsavedMark: 'clear' });
    history.noteEmpty();
    await history.apply(creatingPayload('b'));

    history.forgetSaves(false);
    await history.undo();

    await expect(storedDirty()).resolves.toBe(false);
  });

  it('marks the draft unsaved when an undo leads back to unsaved content noted as empty', async () => {
    const { history, repository, storedDirty } = makeHistory();
    await seedRepository(repository, { ...emptyDraft('src'), dirty: true });
    history.noteEmpty();
    await history.apply(creatingPayload('a'));

    history.forgetSaves(false);
    await history.undo();

    await expect(storedDirty()).resolves.toBe(true);
  });

  it('marks the draft saved when an undo and redo lead back to the content current when the saves were forgotten', async () => {
    const { history, storedDirty } = makeHistory();
    await history.apply(creatingPayload('a'), { unsavedMark: 'clear' });

    history.forgetSaves(true);
    await history.undo();
    await expect(storedDirty()).resolves.toBe(true);
    await history.redo();

    await expect(storedDirty()).resolves.toBe(false);
  });
});

describe('EditHistory re-anchoring', () => {
  /** A book of one verse reading `text`, versioned by its text as a book's content hash would. */
  function verseBook(sid: string, text: string): Book {
    return { ...makeVerseBook([{ sid, text }]), textVersion: text };
  }

  function genesis(text: string): Book {
    return verseBook('GEN 1:1', text);
  }

  /** A link to the payload `analysisId` on the word `beta` where `book` has it. */
  function betaLink(book: Book, analysisId: string): TokenAnalysisLink {
    return makeTokenLink(analysisId, tokenRefOf(book, 'beta'), {
      surfaceText: 'beta',
      id: 'tl-beta',
    });
  }

  function relinking(from: TokenAnalysisLink, to: TokenAnalysisLink): ChangeSet {
    return {
      intent: `link ${to.analysisId}`,
      tokenAnalysisLinks: updating({ before: from, after: to }),
    };
  }

  function linking(link: TokenAnalysisLink): ChangeSet {
    return { intent: `link ${link.analysisId}`, tokenAnalysisLinks: creating([link]) };
  }

  /**
   * A history over a draft in memory whose re-anchoring applies each book's pass in turn, with a
   * way to run a pass through the history, as the session does, and to read back the stored link.
   */
  function makeReanchoringHistory(assertWritable?: () => void) {
    const { storage } = memoryStorage();
    const repository = new DraftRepository(storage, 'src', silentLogger());
    const reanchorBooks = jest.fn<ReturnType<ReanchorBooks>, Parameters<ReanchorBooks>>(
      async (changes, books) => {
        let { draft } = applyChangeSet((await repository.exportAll()).draft, changes);
        let reanchored: ChangeSet | undefined;
        books.forEach((book) => {
          const bookChanges = reanchorChangesForBook(draft, book);
          if (!bookChanges) return;
          draft = applyChangeSet(draft, bookChanges).draft;
          reanchored = reanchored ? mergeChangeSets(reanchored, bookChanges) : bookChanges;
        });
        return reanchored;
      },
    );
    const history = new EditHistory(repository, reanchorBooks, assertWritable);
    const pass = async (book: Book) =>
      history.applyPass(book, reanchorChangesForBook((await repository.exportAll()).draft, book));
    const storedLink = async () =>
      (await new DraftRepository(storage, 'src', silentLogger()).exportAll()).draft.analysis
        .tokenAnalysisLinks[0];
    return { history, repository, reanchorBooks, pass, storedLink };
  }

  it('applies a pass as no undo step, returning its inverse', async () => {
    const { history, pass, storedLink } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));

    const applied = await pass(after);
    await history.undo();

    expect(applied?.changes.tokenAnalysisLinks?.puts.map(({ token }) => token)).toStrictEqual([
      betaLink(after, 'ta-1').token,
    ]);
    expect(
      applied?.inverse.tokenAnalysisLinks?.updates.map(({ after: reverted }) => reverted),
    ).toStrictEqual([betaLink(before, 'ta-1')]);
    expect(history.canUndo).toBe(false);
    expect(await storedLink()).toBeUndefined();
  });

  it.each([false, true])(
    'leaves a draft whose unsaved mark is %s as it was, a pass being no edit',
    async (dirty) => {
      const { history, repository, pass } = makeReanchoringHistory();
      await history.apply(linking(betaLink(genesis('alpha beta'), 'ta-1')));
      if (!dirty) await history.markClean();

      await pass(genesis('new alpha beta'));

      await expect(repository.exportAll()).resolves.toMatchObject({ draft: { dirty } });
    },
  );

  it('records a pass that changes nothing, so that an undo re-anchors what it restores', async () => {
    const { history, storedLink } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await history.apply(relinking(betaLink(before, 'ta-1'), betaLink(after, 'ta-2')));

    await expect(history.applyPass(after, undefined)).resolves.toBeUndefined();
    await history.undo();

    expect(await storedLink()).toEqual(
      expect.objectContaining({ analysisId: 'ta-1', token: betaLink(after, 'ta-1').token }),
    );
  });

  it('advances its revision, not its count of applies, for a pass with changes', async () => {
    const { history, pass } = makeReanchoringHistory();
    await history.apply(linking(betaLink(genesis('alpha beta'), 'ta-1')));

    await pass(genesis('new alpha beta'));

    expect(history.revision).toBe(2);
    expect(history.applied).toBe(1);
  });

  it('leaves its revision as it was for a pass with nothing to change', async () => {
    const { history, pass } = makeReanchoringHistory();
    await history.apply(linking(betaLink(genesis('alpha beta'), 'ta-1')));

    await pass(genesis('alpha beta'));

    expect(history.revision).toBe(1);
  });

  it('records the text that a pass anchors its book to', async () => {
    const { history, repository } = makeReanchoringHistory();
    await history.apply(linking(betaLink(genesis('alpha beta'), 'ta-1')));

    await history.applyPass(genesis('alpha beta'), undefined);

    await expect(repository.getDraftState()).resolves.toMatchObject({
      anchoredVersions: { GEN: 'alpha beta' },
    });
  });

  it('records no text in the repository for a pass it only notes', async () => {
    const { history, repository } = makeReanchoringHistory();

    history.notePass(genesis('alpha beta'));

    await expect(repository.getDraftState()).resolves.toMatchObject({ anchoredVersions: {} });
  });

  it('notes a pass, so that an undo re-anchors what it restores', async () => {
    const { history, storedLink } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await history.apply(relinking(betaLink(before, 'ta-1'), betaLink(after, 'ta-2')));

    history.notePass(after);
    await history.undo();

    expect(await storedLink()).toEqual(
      expect.objectContaining({ analysisId: 'ta-1', token: betaLink(after, 'ta-1').token }),
    );
  });

  it('records no pass that fails to apply', async () => {
    const { history, repository, reanchorBooks } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    const changes = reanchorChangesForBook((await repository.exportAll()).draft, after);
    jest.spyOn(repository, 'apply').mockRejectedValueOnce(new Error('disk full'));

    await expect(history.applyPass(after, changes)).rejects.toThrow('disk full');
    await history.undo();

    expect(reanchorBooks).not.toHaveBeenCalled();
  });

  it('applies a pass while the write check refuses edits', async () => {
    const { history, pass, storedLink } = makeReanchoringHistory(() => {
      throw new Error('locked');
    });
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.applyPass(before, linking(betaLink(before, 'ta-1')));

    await pass(after);

    expect((await storedLink()).token.tokenRef).toBe(tokenRefOf(after, 'beta'));
  });

  it('refuses an undo when the write check refuses after re-anchoring', async () => {
    let locked = false;
    const { history, reanchorBooks, pass, storedLink } = makeReanchoringHistory(() => {
      if (locked) throw new Error('locked');
    });
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await history.apply(relinking(betaLink(before, 'ta-1'), betaLink(before, 'ta-2')));
    await pass(after);
    const reanchor = reanchorBooks.getMockImplementation();
    reanchorBooks.mockImplementationOnce(async (changes, books) => {
      locked = true;
      return reanchor?.(changes, books);
    });

    await expect(history.undo()).rejects.toThrow('locked');

    expect((await storedLink()).analysisId).toBe('ta-2');
  });

  it('undoes an edit to the text a pass re-anchored to since', async () => {
    const { history, pass, storedLink } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await history.apply(relinking(betaLink(before, 'ta-1'), betaLink(before, 'ta-2')));
    await pass(after);

    await history.undo();

    const restored = await storedLink();
    expect(restored.analysisId).toBe('ta-1');
    expect(restored.token.tokenRef).toBe(tokenRefOf(after, 'beta'));
  });

  it('redoes an edit to the text a pass re-anchored to since the undo', async () => {
    const { history, pass, storedLink } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await history.apply(relinking(betaLink(before, 'ta-1'), betaLink(before, 'ta-2')));
    await history.undo();
    await pass(after);

    await history.redo();

    const restored = await storedLink();
    expect(restored.analysisId).toBe('ta-2');
    expect(restored.token.tokenRef).toBe(tokenRefOf(after, 'beta'));
  });

  it('redoes a link it undid after a pass re-anchored it, at the text the pass anchored to', async () => {
    const { history, pass, storedLink } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await pass(after);
    await history.undo();

    await history.redo();

    expect((await storedLink()).token.tokenRef).toBe(tokenRefOf(after, 'beta'));
  });

  it('returns the changes that reverted the edit with those that re-anchored them', async () => {
    const { history, pass } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await history.apply(relinking(betaLink(before, 'ta-1'), betaLink(before, 'ta-2')));
    await pass(after);

    const undone = (await history.undo())?.changes;

    expect(undone?.intent).toBe('link ta-2');
    expect(undone?.tokenAnalysisLinks?.puts).toEqual([
      expect.objectContaining({
        analysisId: 'ta-1',
        token: { tokenRef: tokenRefOf(after, 'beta'), surfaceText: 'beta' },
      }),
    ]);
  });

  it('re-anchors nothing for a pass the undone step already reflects', async () => {
    const { history, reanchorBooks, pass } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await pass(after);
    await history.apply(relinking(betaLink(after, 'ta-1'), betaLink(after, 'ta-2')));

    await history.undo();

    expect(reanchorBooks).not.toHaveBeenCalled();
  });

  it('records no pass run while there is nothing to undo or redo', async () => {
    const { history, reanchorBooks, pass } = makeReanchoringHistory();
    await pass(genesis('new alpha beta'));
    await history.apply(linking(betaLink(genesis('new alpha beta'), 'ta-1')));

    await history.undo();

    expect(reanchorBooks).not.toHaveBeenCalled();
  });

  it("re-anchors to each book's latest text, in the order the passes ran", async () => {
    const { history, reanchorBooks, pass } = makeReanchoringHistory();
    const exodus = verseBook('EXO 1:1', 'delta');
    const latest = genesis('newer alpha beta');
    await history.apply(linking(betaLink(genesis('alpha beta'), 'ta-1')));
    await pass(genesis('new alpha beta'));
    await pass(exodus);
    await pass(latest);

    await history.undo();

    expect(reanchorBooks).toHaveBeenCalledWith(expect.anything(), [exodus, latest]);
  });

  it('records nothing for a pass over text the book last read', async () => {
    const { history, reanchorBooks, pass } = makeReanchoringHistory();
    const exodus = verseBook('EXO 1:1', 'delta');
    await history.apply(linking(betaLink(genesis('alpha beta'), 'ta-1')));
    await pass(genesis('new alpha beta'));
    await pass(exodus);
    await pass(genesis('new alpha beta'));

    await history.undo();

    expect(reanchorBooks.mock.calls[0][1].map(({ bookRef }) => bookRef)).toEqual(['GEN', 'EXO']);
  });

  it('forgets a pass once no step to undo or redo predates it', async () => {
    const { history, reanchorBooks, pass } = makeReanchoringHistory();
    await history.apply(linking(betaLink(genesis('alpha beta'), 'ta-1')));
    await pass(genesis('new alpha beta'));
    await history.undo();
    reanchorBooks.mockClear();

    await history.apply(linking(betaLink(genesis('new alpha beta'), 'ta-2')));
    await history.undo();

    expect(reanchorBooks).not.toHaveBeenCalled();
  });

  it('applies nothing and keeps the edit to undo when re-anchoring what it restores fails', async () => {
    const { history, reanchorBooks, pass, storedLink } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    const after = genesis('new alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await history.apply(relinking(betaLink(before, 'ta-1'), betaLink(before, 'ta-2')));
    await pass(after);
    reanchorBooks.mockRejectedValueOnce(new Error('busy'));

    await expect(history.undo()).rejects.toThrow('busy');

    expect((await storedLink()).analysisId).toBe('ta-2');
    await history.undo();
    expect(await storedLink()).toEqual(
      expect.objectContaining({
        analysisId: 'ta-1',
        token: { tokenRef: tokenRefOf(after, 'beta'), surfaceText: 'beta' },
      }),
    );
  });

  it('applies the edit and its re-anchoring as one', async () => {
    const { history, pass, repository } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await history.apply(relinking(betaLink(before, 'ta-1'), betaLink(before, 'ta-2')));
    await pass(genesis('new alpha beta'));
    const apply = jest.spyOn(repository, 'apply');

    await history.undo();

    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('re-anchors what it restores from the draft as the step would leave it', async () => {
    const { history, reanchorBooks, pass } = makeReanchoringHistory();
    const before = genesis('alpha beta');
    await history.apply(linking(betaLink(before, 'ta-1')));
    await history.apply(relinking(betaLink(before, 'ta-1'), betaLink(before, 'ta-2')));
    await pass(genesis('new alpha beta'));

    await history.undo();

    expect(reanchorBooks).toHaveBeenCalledWith(
      {
        intent: 'link ta-2',
        tokenAnalysisLinks: updating({
          before: betaLink(before, 'ta-2'),
          after: betaLink(before, 'ta-1'),
        }),
      },
      [genesis('new alpha beta')],
    );
  });

  it('re-anchors nothing restored when it has no way to', async () => {
    const { storage } = memoryStorage();
    const history = new EditHistory(new DraftRepository(storage, 'src', silentLogger()));
    await history.apply(linking(betaLink(genesis('alpha beta'), 'ta-1')));
    await history.applyPass(genesis('new alpha beta'), undefined);

    await expect(history.undo()).resolves.toMatchObject({
      changes: { intent: 'link ta-1', tokenAnalysisLinks: { puts: [], deletes: ['tl-beta'] } },
    });
  });
});
