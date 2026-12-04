/// <reference types="jest" />

import type { DraftProject, TextAnalysis, TokenAnalysis } from 'interlinearizer';
import type { ChangeSet } from '../../types/analysis-repository';
import { RECORD_KINDS } from '../../services/draftRepository';
import { emptyAnalysis, emptyDraft } from '../../types/empty-factories';
import {
  applyChangeSet,
  invertChangeSet,
  isEmptyChangeSet,
  mergeChangeSets,
  mergeOverStaleRead,
  patchRecord,
  scopeRecordOf,
  touched,
} from '../../utils/change-set';
import {
  creating,
  deleting,
  FIXTURE_STAMPS,
  makePhraseLink,
  makeSegmentLink,
  makeTokenLink,
  updating,
} from '../test-helpers';

function payload(id: string, gloss?: string): TokenAnalysis {
  return { id, ...FIXTURE_STAMPS, surfaceText: id, ...(gloss && { gloss: { en: gloss } }) };
}

function draftOf(...tokenAnalyses: TokenAnalysis[]): DraftProject {
  return {
    ...emptyDraft('src'),
    analysisLanguages: ['en'],
    analysis: { ...emptyAnalysis(), tokenAnalyses },
  };
}

function draftWith(analysis: Partial<TextAnalysis>): DraftProject {
  return { ...emptyDraft('src'), analysis: { ...emptyAnalysis(), ...analysis } };
}

describe('scopeRecordOf', () => {
  it("returns the draft's record without its analysis or its dirty flag", () => {
    const draft = { ...draftOf(payload('a')), suggestedDescription: 'Draft', dirty: true };

    expect(scopeRecordOf(draft)).toStrictEqual({
      sourceProjectId: 'src',
      modelVersion: draft.modelVersion,
      analysisLanguages: ['en'],
      suggestedDescription: 'Draft',
    });
  });
});

describe('patchRecord', () => {
  it('writes each field that differs between before and after', () => {
    const stored = { id: 'a', pos: 'n', surfaceText: 'x' };

    expect(
      patchRecord(stored, {
        before: { id: 'a', pos: 'n', surfaceText: 'a' },
        after: { id: 'a', pos: 'v', surfaceText: 'a' },
      }),
    ).toStrictEqual({ id: 'a', pos: 'v', surfaceText: 'x' });
  });

  it('removes a field that after lacks', () => {
    expect(
      patchRecord<{ id: string; pos?: string }>(
        { id: 'a', pos: 'n' },
        { before: { id: 'a', pos: 'n' }, after: { id: 'a' } },
      ),
    ).toStrictEqual({ id: 'a' });
  });

  it('writes a keyed field key by key, keeping keys that before and after agree on', () => {
    const stored = { id: 'a', gloss: { en: 'one', fr: 'un' } };

    expect(
      patchRecord<{ id: string; gloss: Record<string, string> }>(
        stored,
        { before: { id: 'a', gloss: { en: 'one' } }, after: { id: 'a', gloss: { en: 'two' } } },
        ['gloss'],
      ),
    ).toStrictEqual({ id: 'a', gloss: { en: 'two', fr: 'un' } });
  });

  it('removes a key that after lacks from a keyed field', () => {
    expect(
      patchRecord(
        { id: 'a', gloss: { en: 'one', fr: 'un' } },
        { before: { id: 'a', gloss: { en: 'one' } }, after: { id: 'a', gloss: {} } },
        ['gloss'],
      ),
    ).toStrictEqual({ id: 'a', gloss: { fr: 'un' } });
  });

  it('removes a keyed field left with no keys that after lacks', () => {
    expect(
      patchRecord<{ id: string; gloss?: Record<string, string> }>(
        { id: 'a', gloss: { en: 'one' } },
        { before: { id: 'a', gloss: { en: 'one' } }, after: { id: 'a' } },
        ['gloss'],
      ),
    ).toStrictEqual({ id: 'a' });
  });

  it('removes a key named like an inherited property that after lacks', () => {
    expect(
      patchRecord<{ id: string; features: Record<string, string> }>(
        { id: 'a', features: { toString: 'x', case: 'nom' } },
        { before: { id: 'a', features: { toString: 'x' } }, after: { id: 'a', features: {} } },
        ['features'],
      ),
    ).toStrictEqual({ id: 'a', features: { case: 'nom' } });
  });

  it('writes a `__proto__` key as an own key', () => {
    const after = JSON.parse('{"id":"a","features":{"__proto__":"x"}}');

    const patched = patchRecord({ id: 'a' }, { before: { id: 'a' }, after }, ['features']);

    const features = Reflect.get(patched, 'features');
    expect(Object.keys(features)).toStrictEqual(['__proto__']);
    expect(Reflect.get(features, '__proto__')).toBe('x');
  });

  it('starts a keyed field that the stored record lacks', () => {
    expect(
      patchRecord<{ id: string; gloss?: Record<string, string> }>(
        { id: 'a' },
        { before: { id: 'a' }, after: { id: 'a', gloss: { en: 'one' } } },
        ['gloss'],
      ),
    ).toStrictEqual({ id: 'a', gloss: { en: 'one' } });
  });
});

describe('applyChangeSet', () => {
  it('creates a record after those stored', () => {
    const { draft, applied } = applyChangeSet(draftOf(payload('a')), {
      intent: 'add',
      tokenAnalyses: creating([payload('b')]),
    });

    expect(draft.analysis.tokenAnalyses).toStrictEqual([payload('a'), payload('b')]);
    expect(applied.tokenAnalyses).toStrictEqual({ puts: [payload('b')], deletes: [] });
  });

  it('creates more records than a function call takes arguments', () => {
    const moreThanCallArguments = 200_000;
    const many = Array.from({ length: moreThanCallArguments }, (_, index) => payload(`t${index}`));

    const { draft } = applyChangeSet(draftOf(), { intent: 'add', tokenAnalyses: creating(many) });

    expect(draft.analysis.tokenAnalyses).toHaveLength(many.length);
  });

  it('updates a stored record in its place', () => {
    const { draft } = applyChangeSet(draftOf(payload('a'), payload('b'), payload('c')), {
      intent: 'edit',
      tokenAnalyses: updating({ before: payload('b'), after: payload('b', 'bee') }),
    });

    expect(draft.analysis.tokenAnalyses).toStrictEqual([
      payload('a'),
      payload('b', 'bee'),
      payload('c'),
    ]);
  });

  it('keeps a field that the update leaves alone as stored, though the update read it otherwise', () => {
    const stored = { ...payload('a', 'one'), pos: 'noun' };

    const { draft, applied } = applyChangeSet(draftOf(stored), {
      intent: 'gloss',
      tokenAnalyses: updating({ before: payload('a', 'one'), after: payload('a', 'two') }),
    });

    expect(draft.analysis.tokenAnalyses).toStrictEqual([{ ...payload('a', 'two'), pos: 'noun' }]);
    expect(applied.tokenAnalyses?.puts).toStrictEqual([{ ...payload('a', 'two'), pos: 'noun' }]);
  });

  it('keeps a gloss language that the update leaves alone as stored', () => {
    const stored = { ...payload('a'), gloss: { en: 'one', fr: 'un' } };

    const { draft } = applyChangeSet(draftOf(stored), {
      intent: 'gloss',
      tokenAnalyses: updating({ before: payload('a', 'one'), after: payload('a', 'two') }),
    });

    expect(draft.analysis.tokenAnalyses[0].gloss).toStrictEqual({ en: 'two', fr: 'un' });
  });

  it('skips an update of a record not stored', () => {
    const { draft, applied } = applyChangeSet(draftOf(payload('a')), {
      intent: 'edit',
      tokenAnalyses: updating({ before: payload('b'), after: payload('b', 'bee') }),
    });

    expect(draft.analysis.tokenAnalyses).toStrictEqual([payload('a')]);
    expect(applied).toStrictEqual({ intent: 'edit' });
  });

  it('leaves out of what it applied an update that changes nothing stored', () => {
    const { applied } = applyChangeSet(draftOf(payload('a', 'two')), {
      intent: 'edit',
      tokenAnalyses: updating({ before: payload('a', 'one'), after: payload('a', 'two') }),
    });

    expect(applied).toStrictEqual({ intent: 'edit' });
  });

  it('deletes a stored record', () => {
    const { draft, applied } = applyChangeSet(draftOf(payload('a'), payload('b')), {
      intent: 'delete',
      tokenAnalyses: deleting([payload('a')]),
    });

    expect(draft.analysis.tokenAnalyses).toStrictEqual([payload('b')]);
    expect(applied.tokenAnalyses).toStrictEqual({ puts: [], deletes: ['a'] });
  });

  it('leaves out of what it applied a delete of a record not stored', () => {
    const { applied } = applyChangeSet(draftOf(payload('a')), {
      intent: 'deleteMissing',
      tokenAnalyses: deleting([payload('missing')]),
    });

    expect(applied).toStrictEqual({ intent: 'deleteMissing' });
  });

  it("updates the scope's record field by field", () => {
    const stored = { ...draftOf(), dirty: true, suggestedDescription: 'Old' };
    const segmentation = { removedVerseStarts: ['GEN 1:2'], addedStarts: [] };
    const read = scopeRecordOf(draftOf());

    const { draft, applied } = applyChangeSet(stored, {
      intent: 'boundaries',
      scope: { before: read, after: { ...read, segmentation } },
    });

    const scope = { ...scopeRecordOf(stored), segmentation };
    expect(draft).toStrictEqual({ ...scope, dirty: true, analysis: stored.analysis });
    expect(applied.scope).toStrictEqual(scope);
  });

  it('marks the draft unsaved', () => {
    const { draft } = applyChangeSet(draftOf(payload('a')), {
      intent: 'edit',
      tokenAnalyses: updating({ before: payload('a'), after: payload('a', 'ay') }),
    });

    expect(draft.dirty).toBe(true);
  });

  it('leaves the draft it was given as it was', () => {
    const stored = draftOf(payload('a'));
    const read = scopeRecordOf(stored);

    applyChangeSet(stored, {
      intent: 'edit',
      scope: { before: read, after: { ...read, suggestedDescription: 'New' } },
      tokenAnalyses: {
        creates: [payload('b')],
        updates: [{ before: payload('a'), after: payload('a', 'ay') }],
        deletes: [],
      },
    });

    expect(stored).toStrictEqual(draftOf(payload('a')));
  });

  it('refuses an id both updated and deleted', () => {
    expect(() =>
      applyChangeSet(draftOf(payload('a')), {
        intent: 'conflict',
        tokenAnalyses: {
          creates: [],
          updates: [{ before: payload('a'), after: payload('a', 'ay') }],
          deletes: [payload('a')],
        },
      }),
    ).toThrow('a change set names token analysis record a more than once');
  });

  it('refuses an id created twice', () => {
    expect(() =>
      applyChangeSet(draftOf(), {
        intent: 'conflict',
        tokenAnalyses: creating([payload('a'), payload('a', 'ay')]),
      }),
    ).toThrow('a change set names token analysis record a more than once');
  });

  it('refuses a create of a stored record', () => {
    expect(() =>
      applyChangeSet(draftOf(payload('a')), {
        intent: 'conflict',
        tokenAnalyses: creating([payload('a', 'ay')]),
      }),
    ).toThrow('a change set creates token analysis record a, which is stored');
  });

  it('refuses an update whose before and after name different records', () => {
    expect(() =>
      applyChangeSet(draftOf(payload('a')), {
        intent: 'conflict',
        tokenAnalyses: updating({ before: payload('b'), after: payload('a') }),
      }),
    ).toThrow('an update of token analysis record a reads as record b');
  });

  it("refuses a scope's record of another source project", () => {
    const read = scopeRecordOf(draftOf());

    expect(() =>
      applyChangeSet(draftOf(), {
        intent: 'conflict',
        scope: { before: read, after: { ...read, sourceProjectId: 'other' } },
      }),
    ).toThrow('a change set for source project other cannot apply to the draft of src');
  });

  it('applies the changes of every record kind', () => {
    const { draft } = applyChangeSet(draftOf(), {
      intent: 'everyKind',
      segmentAnalyses: creating([{ id: 'sa', ...FIXTURE_STAMPS, surfaceText: 'In' }]),
      segmentAnalysisLinks: creating([makeSegmentLink('sa', 'GEN 1:1', { id: 'sl' })]),
      tokenAnalyses: creating([payload('a')]),
      tokenAnalysisLinks: creating([makeTokenLink('a', 'GEN 1:1:0', { id: 'tl' })]),
      phraseAnalyses: creating([{ id: 'pa', ...FIXTURE_STAMPS, surfaceText: 'In the' }]),
      phraseAnalysisLinks: creating([{ ...makePhraseLink('pa', ['GEN 1:1:0']), id: 'pl' }]),
    });

    const { analysis } = draft;
    expect(
      [
        analysis.segmentAnalyses,
        analysis.segmentAnalysisLinks,
        analysis.tokenAnalyses,
        analysis.tokenAnalysisLinks,
        analysis.phraseAnalyses,
        analysis.phraseAnalysisLinks,
      ].map((records) => records.map(({ id }) => id)),
    ).toStrictEqual([['sa'], ['sl'], ['a'], ['tl'], ['pa'], ['pl']]);
  });
  describe('cascade', () => {
    const kept = makeTokenLink('a', 'GEN 1:1:0', { id: 'kept' });
    const other = makeTokenLink('b', 'GEN 1:1:1', { id: 'other' });

    const phrase = { id: 'pa', ...FIXTURE_STAMPS, surfaceText: 'In' };
    const segment = { id: 'sa', ...FIXTURE_STAMPS, surfaceText: 'In' };

    it('deletes each link naming an analysis it deletes, reporting the delete and the link taken', () => {
      const { draft, applied } = applyChangeSet(
        draftWith({
          tokenAnalyses: [payload('a'), payload('b')],
          tokenAnalysisLinks: [kept, other],
        }),
        { intent: 'delete', tokenAnalyses: deleting([payload('a')]) },
      );

      expect(draft.analysis.tokenAnalysisLinks).toStrictEqual([other]);
      expect(applied.tokenAnalysisLinks).toStrictEqual({
        puts: [],
        deletes: ['kept'],
        taken: [kept],
      });
    });

    it.each<{
      kind: string;
      stored: Partial<TextAnalysis>;
      changes: ChangeSet;
      links: 'phraseAnalysisLinks' | 'segmentAnalysisLinks';
      linkId: string;
    }>([
      {
        kind: 'phrase',
        stored: {
          phraseAnalyses: [phrase],
          phraseAnalysisLinks: [{ ...makePhraseLink('pa', ['GEN 1:1:0']), id: 'pl' }],
        },
        changes: { intent: 'delete', phraseAnalyses: deleting([phrase]) },
        links: 'phraseAnalysisLinks',
        linkId: 'pl',
      },
      {
        kind: 'segment',
        stored: {
          segmentAnalyses: [segment],
          segmentAnalysisLinks: [makeSegmentLink('sa', 'GEN 1:1', { id: 'sl' })],
        },
        changes: { intent: 'delete', segmentAnalyses: deleting([segment]) },
        links: 'segmentAnalysisLinks',
        linkId: 'sl',
      },
    ])(
      'deletes the $kind links of the analyses it deletes',
      ({ stored, changes, links, linkId }) => {
        const { draft, applied } = applyChangeSet(draftWith(stored), changes);

        expect(draft.analysis[links]).toStrictEqual([]);
        expect(applied[links]?.deletes).toStrictEqual([linkId]);
      },
    );

    it('refuses to create a link on an analysis that the changes delete', () => {
      expect(() =>
        applyChangeSet(draftWith({ tokenAnalyses: [payload('a')] }), {
          intent: 'delete',
          tokenAnalyses: deleting([payload('a')]),
          tokenAnalysisLinks: creating([kept]),
        }),
      ).toThrow('token analysis link kept');
    });

    it('refuses to keep a link that the changes update on an analysis they delete', () => {
      expect(() =>
        applyChangeSet(draftWith({ tokenAnalyses: [payload('a')], tokenAnalysisLinks: [kept] }), {
          intent: 'delete',
          tokenAnalyses: deleting([payload('a')]),
          tokenAnalysisLinks: updating({ before: kept, after: { ...kept, status: 'suggested' } }),
        }),
      ).toThrow('token analysis link kept');
    });

    it('refuses to keep a link on its stored analysis that the changes delete, though the read link names another', () => {
      const read = { ...kept, analysisId: 'b' };

      expect(() =>
        applyChangeSet(
          draftWith({ tokenAnalyses: [payload('a'), payload('b')], tokenAnalysisLinks: [kept] }),
          {
            intent: 'delete',
            tokenAnalyses: deleting([payload('a')]),
            tokenAnalysisLinks: updating({ before: read, after: { ...read, status: 'suggested' } }),
          },
        ),
      ).toThrow('token analysis link kept');
    });

    it('passes over an update of a link not stored that names an analysis the changes delete', () => {
      const { draft } = applyChangeSet(draftWith({ tokenAnalyses: [payload('a')] }), {
        intent: 'delete',
        tokenAnalyses: deleting([payload('a')]),
        tokenAnalysisLinks: updating({ before: kept, after: { ...kept, status: 'suggested' } }),
      });

      expect(draft.analysis.tokenAnalysisLinks).toStrictEqual([]);
    });

    it('leaves alone a link that the changes move onto another analysis', () => {
      const moved = { ...kept, analysisId: 'b' };

      const { draft, applied } = applyChangeSet(
        draftWith({ tokenAnalyses: [payload('a'), payload('b')], tokenAnalysisLinks: [kept] }),
        {
          intent: 'move',
          tokenAnalyses: deleting([payload('a')]),
          tokenAnalysisLinks: updating({ before: kept, after: moved }),
        },
      );

      expect(draft.analysis.tokenAnalysisLinks).toStrictEqual([moved]);
      expect(applied.tokenAnalysisLinks).toStrictEqual({ puts: [moved], deletes: [] });
    });

    it('names once a link that the changes also delete', () => {
      const { applied } = applyChangeSet(
        draftWith({ tokenAnalyses: [payload('a')], tokenAnalysisLinks: [kept] }),
        {
          intent: 'delete',
          tokenAnalyses: deleting([payload('a')]),
          tokenAnalysisLinks: deleting([kept]),
        },
      );

      expect(applied.tokenAnalysisLinks).toStrictEqual({ puts: [], deletes: ['kept'] });
    });

    it("adds the links it takes to the changes' own link changes", () => {
      const added = makeTokenLink('b', 'GEN 1:1:2', { id: 'added' });

      const { draft, applied } = applyChangeSet(
        draftWith({
          tokenAnalyses: [payload('a'), payload('b')],
          tokenAnalysisLinks: [kept, other],
        }),
        {
          intent: 'relink',
          tokenAnalyses: deleting([payload('a')]),
          tokenAnalysisLinks: { creates: [added], updates: [], deletes: [other] },
        },
      );

      expect(draft.analysis.tokenAnalysisLinks).toStrictEqual([added]);
      expect(applied.tokenAnalysisLinks).toStrictEqual({
        puts: [added],
        deletes: ['other', 'kept'],
        taken: [kept],
      });
    });

    it('takes no link with a delete of an analysis not stored', () => {
      const { draft, applied } = applyChangeSet(draftWith({ tokenAnalysisLinks: [kept] }), {
        intent: 'delete',
        tokenAnalyses: deleting([payload('a')]),
      });

      expect(draft.analysis.tokenAnalysisLinks).toStrictEqual([kept]);
      expect(applied).toStrictEqual({ intent: 'delete' });
    });
  });
});

describe('invertChangeSet', () => {
  it('deletes what the changes created', () => {
    const changes = { intent: 'add', tokenAnalyses: creating([payload('a')]) };

    expect(
      invertChangeSet(changes, {
        intent: 'add',
        tokenAnalyses: { puts: [payload('a')], deletes: [] },
      }),
    ).toStrictEqual({ intent: 'add', tokenAnalyses: deleting([payload('a')]) });
  });

  it('updates back what the changes updated', () => {
    const changes = {
      intent: 'edit',
      tokenAnalyses: updating({ before: payload('a', 'one'), after: payload('a', 'two') }),
    };

    expect(
      invertChangeSet(changes, {
        intent: 'edit',
        tokenAnalyses: { puts: [payload('a', 'two')], deletes: [] },
      }),
    ).toStrictEqual({
      intent: 'edit',
      tokenAnalyses: updating({ before: payload('a', 'two'), after: payload('a', 'one') }),
    });
  });

  it('creates again the links that a deleted analysis took, as taken', () => {
    const link = makeTokenLink('a', 'GEN 1:1:0', { id: 'taken' });
    const changes = { intent: 'delete', tokenAnalyses: deleting([payload('a')]) };

    expect(
      invertChangeSet(changes, {
        intent: 'delete',
        tokenAnalyses: { puts: [], deletes: ['a'] },
        tokenAnalysisLinks: { puts: [], deletes: ['taken'], taken: [link] },
      }),
    ).toStrictEqual({
      intent: 'delete',
      tokenAnalyses: creating([payload('a')]),
      tokenAnalysisLinks: creating([link]),
    });
  });

  it('creates again what the changes deleted', () => {
    const changes = { intent: 'delete', tokenAnalyses: deleting([payload('a')]) };

    expect(
      invertChangeSet(changes, { intent: 'delete', tokenAnalyses: { puts: [], deletes: ['a'] } }),
    ).toStrictEqual({ intent: 'delete', tokenAnalyses: creating([payload('a')]) });
  });

  it('leaves out each change that the apply skipped', () => {
    const changes = {
      intent: 'edit',
      tokenAnalyses: {
        creates: [],
        updates: [{ before: payload('a'), after: payload('a', 'ay') }],
        deletes: [payload('b')],
      },
    };

    expect(invertChangeSet(changes, { intent: 'edit' })).toStrictEqual({ intent: 'edit' });
  });

  it('undoes only what the apply reports applied, among changes of one kind it partly skipped', () => {
    const changes = {
      intent: 'edit',
      tokenAnalyses: {
        creates: [payload('a'), payload('b')],
        updates: [
          { before: payload('c'), after: payload('c', 'cee') },
          { before: payload('d'), after: payload('d', 'dee') },
        ],
        deletes: [payload('e'), payload('f')],
      },
    };

    expect(
      invertChangeSet(changes, {
        intent: 'edit',
        tokenAnalyses: { puts: [payload('a'), payload('c', 'cee')], deletes: ['e'] },
      }),
    ).toStrictEqual({
      intent: 'edit',
      tokenAnalyses: {
        creates: [payload('e')],
        updates: [{ before: payload('c', 'cee'), after: payload('c') }],
        deletes: [payload('a')],
      },
    });
  });

  it('does not restore a link that a deleted analysis took with it', () => {
    const changes = { intent: 'delete', tokenAnalyses: deleting([payload('a')]) };

    expect(
      invertChangeSet(changes, {
        intent: 'delete',
        tokenAnalyses: { puts: [], deletes: ['a'] },
        tokenAnalysisLinks: { puts: [], deletes: ['link-a'] },
      }),
    ).toStrictEqual({ intent: 'delete', tokenAnalyses: creating([payload('a')]) });
  });

  it('leaves out a kind left with no changes to undo', () => {
    const changes = { intent: 'delete', tokenAnalyses: deleting([payload('a')]) };

    expect(
      invertChangeSet(changes, { intent: 'delete', tokenAnalyses: { puts: [], deletes: ['b'] } }),
    ).toStrictEqual({ intent: 'delete' });
  });

  it("swaps the scope's update", () => {
    const before = scopeRecordOf(draftOf());
    const after = { ...before, suggestedDescription: 'New' };

    expect(
      invertChangeSet({ intent: 'describe', scope: { before, after } }, { intent: 'describe' })
        .scope,
    ).toStrictEqual({ before: after, after: before });
  });

  it('undoes every record kind', () => {
    const record = { id: 'x' };

    const inverse = invertChangeSet(
      {
        intent: 'a',
        ...Object.fromEntries(RECORD_KINDS.map((kind) => [kind, creating([record])])),
      },
      {
        intent: 'a',
        ...Object.fromEntries(RECORD_KINDS.map((kind) => [kind, { puts: [record], deletes: [] }])),
      },
    );

    expect(inverse).toStrictEqual({
      intent: 'a',
      ...Object.fromEntries(RECORD_KINDS.map((kind) => [kind, deleting([record])])),
    });
  });

  it('undoes the changes when applied after them', () => {
    const stored = draftOf(payload('a', 'one'), payload('b'));
    const changes = {
      intent: 'edit',
      tokenAnalyses: {
        creates: [payload('c')],
        updates: [{ before: payload('a', 'one'), after: payload('a', 'two') }],
        deletes: [payload('b')],
      },
    };
    const { draft, applied } = applyChangeSet(stored, changes);

    const undone = applyChangeSet(draft, invertChangeSet(changes, applied)).draft;

    expect(undone.analysis.tokenAnalyses).toEqual(
      expect.arrayContaining(stored.analysis.tokenAnalyses),
    );
    expect(undone.analysis.tokenAnalyses).toHaveLength(2);
  });
});

describe('isEmptyChangeSet', () => {
  it('finds a change set naming only its intent empty', () => {
    expect(isEmptyChangeSet({ intent: 'none' })).toBe(true);
  });

  it('finds a change set with record changes not empty', () => {
    expect(isEmptyChangeSet({ intent: 'edit', tokenAnalyses: deleting([payload('a')]) })).toBe(
      false,
    );
  });

  it("finds a change set updating the scope's record not empty", () => {
    const scope = scopeRecordOf(draftOf());

    expect(isEmptyChangeSet({ intent: 'edit', scope: { before: scope, after: scope } })).toBe(
      false,
    );
  });
});

describe('mergeChangeSets', () => {
  it('applies as its two change sets applied in turn', () => {
    const draft = draftOf(payload('a'), payload('b'), payload('c'), payload('f'));
    const first = {
      intent: 'first',
      tokenAnalyses: {
        creates: [payload('d'), payload('g')],
        updates: [
          { before: payload('a'), after: payload('a', 'one') },
          { before: payload('f'), after: payload('f', 'one') },
        ],
        deletes: [payload('b')],
      },
    };
    const then = {
      intent: 'then',
      tokenAnalyses: {
        creates: [payload('e')],
        updates: [
          { before: payload('a', 'one'), after: payload('a', 'two') },
          { before: payload('g'), after: payload('g', 'gee') },
        ],
        deletes: [payload('d'), payload('c'), payload('f', 'one')],
      },
    };

    const merged = applyChangeSet(draft, mergeChangeSets(first, then)).draft;
    const inTurn = applyChangeSet(applyChangeSet(draft, first).draft, then).draft;

    expect(merged.analysis.tokenAnalyses).toEqual(
      expect.arrayContaining(inTurn.analysis.tokenAnalyses),
    );
    expect(merged.analysis.tokenAnalyses).toHaveLength(inTurn.analysis.tokenAnalyses.length);
  });

  it('merges two updates of a record into one from the first read to the later edit', () => {
    const merged = mergeChangeSets(
      {
        intent: 'a',
        tokenAnalyses: updating({ before: payload('a'), after: payload('a', 'one') }),
      },
      {
        intent: 'b',
        tokenAnalyses: updating({ before: payload('a', 'one'), after: payload('a', 'two') }),
      },
    );

    expect(merged.tokenAnalyses).toStrictEqual(
      updating({ before: payload('a'), after: payload('a', 'two') }),
    );
  });

  it('reads a keyed field key by key, writing the keys that either change set changes', () => {
    const read = { ...payload('a'), gloss: { en: 'one', fr: 'un' } };
    const draft = draftOf({ ...read, gloss: { en: 'teammate', fr: 'un' } });
    const firstLeft = { ...read, gloss: { en: 'one', fr: 'deux' } };
    const thenRead = { ...read, gloss: { en: 'teammate', fr: 'deux' } };

    const merged = mergeChangeSets(
      { intent: 'a', tokenAnalyses: updating({ before: read, after: firstLeft }) },
      { intent: 'b', tokenAnalyses: updating({ before: thenRead, after: firstLeft }) },
    );

    expect(applyChangeSet(draft, merged).draft.analysis.tokenAnalyses).toStrictEqual([firstLeft]);
  });

  it('merges an update then a delete into a delete of the record as first read', () => {
    const merged = mergeChangeSets(
      {
        intent: 'a',
        tokenAnalyses: updating({ before: payload('a'), after: payload('a', 'one') }),
      },
      { intent: 'b', tokenAnalyses: deleting([payload('a', 'one')]) },
    );

    expect(merged.tokenAnalyses).toStrictEqual(deleting([payload('a')]));
  });

  it('keeps a delete that a later update or delete of the record follows', () => {
    const merged = mergeChangeSets(
      {
        intent: 'a',
        tokenAnalysisLinks: deleting([
          makeTokenLink('a', 'GEN 1:1:0', { id: 'l' }),
          makeTokenLink('a', 'GEN 1:1:1', { id: 'm' }),
        ]),
      },
      {
        intent: 'b',
        tokenAnalysisLinks: {
          creates: [],
          updates: [
            {
              before: makeTokenLink('a', 'GEN 1:1:0', { id: 'l' }),
              after: makeTokenLink('b', 'GEN 1:1:0', { id: 'l' }),
            },
          ],
          deletes: [makeTokenLink('a', 'GEN 1:1:1', { id: 'm' })],
        },
      },
    );

    expect(merged.tokenAnalysisLinks).toStrictEqual(
      deleting([
        makeTokenLink('a', 'GEN 1:1:0', { id: 'l' }),
        makeTokenLink('a', 'GEN 1:1:1', { id: 'm' }),
      ]),
    );
  });

  it('drops a record that the first change set creates and the later one deletes', () => {
    const merged = mergeChangeSets(
      { intent: 'a', tokenAnalyses: creating([payload('a')]) },
      { intent: 'b', tokenAnalyses: deleting([payload('a')]) },
    );

    expect(merged.tokenAnalyses).toStrictEqual({ creates: [], updates: [], deletes: [] });
  });

  it.each(['segmentAnalyses', 'tokenAnalyses', 'phraseAnalyses'] as const)(
    'throws when the later change set creates one of %s that the first deletes',
    (kind) => {
      const first = { intent: 'a', [kind]: deleting([{ id: 'x' }]) };
      const then = { intent: 'b', [kind]: creating([{ id: 'x' }]) };

      expect(() => mergeChangeSets(first, then)).toThrow(/delete and then create .* x/);
    },
  );

  it('throws when the later change set creates a record that the first leaves stored', () => {
    expect(() =>
      mergeChangeSets(
        {
          intent: 'a',
          tokenAnalysisLinks: creating([makeTokenLink('a', 'GEN 1:1:0', { id: 'l' })]),
        },
        {
          intent: 'b',
          tokenAnalysisLinks: creating([makeTokenLink('a', 'GEN 1:1:0', { id: 'l' })]),
        },
      ),
    ).toThrow('cannot merge change sets that create token analysis link l while it is stored');
  });

  it('merges a link that the first change set deletes and the later one creates into an update', () => {
    const link = makeTokenLink('a', 'GEN 1:1:0', { id: 'l' });
    const relinked = makeTokenLink('b', 'GEN 1:1:0', { id: 'l' });

    const merged = mergeChangeSets(
      { intent: 'a', tokenAnalysisLinks: deleting([link]) },
      { intent: 'b', tokenAnalysisLinks: creating([relinked]) },
    );

    expect(merged.tokenAnalysisLinks).toStrictEqual(updating({ before: link, after: relinked }));
  });

  it('merges a create then an update of a record into a create of the record as updated', () => {
    const merged = mergeChangeSets(
      { intent: 'a', tokenAnalyses: creating([payload('a')]) },
      {
        intent: 'b',
        tokenAnalyses: updating({ before: payload('a'), after: payload('a', 'one') }),
      },
    );

    expect(merged.tokenAnalyses).toStrictEqual(creating([payload('a', 'one')]));
  });

  it("is named by the first change set's intent", () => {
    expect(mergeChangeSets({ intent: 'first' }, { intent: 'then' }).intent).toBe('first');
  });

  it("updates the scope's record from the first read to the later edit when both update it", () => {
    const read = scopeRecordOf(draftOf());
    const earlier = { ...read, suggestedDescription: 'Earlier' };
    const later = { ...read, suggestedDescription: 'Later' };

    expect(
      mergeChangeSets(
        { intent: 'a', scope: { before: read, after: earlier } },
        { intent: 'b', scope: { before: earlier, after: later } },
      ).scope,
    ).toStrictEqual({ before: read, after: later });
  });

  it('reads each scope field that the later change set changes as it read it', () => {
    const read = scopeRecordOf(draftOf());
    const earlier = { ...read, suggestedDescription: 'Earlier' };
    const stored = { ...earlier, analysisLanguages: ['fr'] };

    expect(
      mergeChangeSets(
        { intent: 'a', scope: { before: read, after: earlier } },
        { intent: 'b', scope: { before: stored, after: earlier } },
      ).scope,
    ).toStrictEqual({ before: { ...read, analysisLanguages: ['fr'] }, after: earlier });
  });

  it("keeps the first change set's scope update when only it has one", () => {
    const read = scopeRecordOf(draftOf());
    const scope = { before: read, after: { ...read, suggestedDescription: 'Earlier' } };

    expect(mergeChangeSets({ intent: 'a', scope }, { intent: 'b' }).scope).toBe(scope);
  });

  it("keeps the later change set's scope update when only it has one", () => {
    const read = scopeRecordOf(draftOf());
    const scope = { before: read, after: { ...read, suggestedDescription: 'Later' } };

    expect(mergeChangeSets({ intent: 'a' }, { intent: 'b', scope }).scope).toBe(scope);
  });

  it('merges every record kind both change sets change', () => {
    const deletingIn = (id: string) =>
      Object.fromEntries(RECORD_KINDS.map((kind) => [kind, deleting([{ id }])]));

    const merged = mergeChangeSets(
      { intent: 'a', ...deletingIn('x') },
      { intent: 'b', ...deletingIn('y') },
    );

    expect(merged).toStrictEqual({
      intent: 'a',
      ...Object.fromEntries(
        RECORD_KINDS.map((kind) => [kind, deleting([{ id: 'x' }, { id: 'y' }])]),
      ),
    });
  });

  it('carries each kind that either change set changes, and no other', () => {
    const merged = mergeChangeSets(
      { intent: 'a', tokenAnalyses: creating([payload('a')]) },
      {
        intent: 'b',
        segmentAnalyses: deleting([{ id: 's', ...FIXTURE_STAMPS, surfaceText: 's' }]),
      },
    );

    expect(merged).toStrictEqual({
      intent: 'a',
      tokenAnalyses: creating([payload('a')]),
      segmentAnalyses: deleting([{ id: 's', ...FIXTURE_STAMPS, surfaceText: 's' }]),
    });
  });
});

describe('mergeOverStaleRead', () => {
  it('reads each field that the later change set changes as it read it, and every other field as the first read it', () => {
    const glossed = payload('a', 'one');
    const thenRead = { ...glossed, surfaceText: 'stored' };
    const thenLeft = { ...glossed, surfaceText: 'b' };

    const merged = mergeOverStaleRead(
      { intent: 'a', tokenAnalyses: updating({ before: payload('a'), after: glossed }) },
      { intent: 'b', tokenAnalyses: updating({ before: thenRead, after: thenLeft }) },
    );

    expect(merged.tokenAnalyses).toStrictEqual(
      updating({ before: { ...payload('a'), surfaceText: 'stored' }, after: thenLeft }),
    );
  });

  it('writes a field that the later change set returns to its first read, when storage held it otherwise', () => {
    const approved = makeSegmentLink('fa', 'GEN 1:1', { id: 'l' });
    const stale = { ...approved, status: 'stale' as const };
    const draft = draftWith({ segmentAnalysisLinks: [stale] });

    const merged = mergeOverStaleRead(
      { intent: 'a', segmentAnalysisLinks: updating({ before: approved, after: stale }) },
      { intent: 'b', segmentAnalysisLinks: updating({ before: stale, after: approved }) },
    );

    expect(applyChangeSet(draft, merged).draft.analysis.segmentAnalysisLinks).toStrictEqual([
      approved,
    ]);
  });

  it('reads each scope field that the later change set changes as it read it, and every other field as the first read it', () => {
    const read = scopeRecordOf(draftOf());
    const earlier = { ...read, suggestedDescription: 'Earlier' };
    const thenRead = { ...earlier, analysisLanguages: ['fr'] };
    const later = { ...earlier, analysisLanguages: ['de'] };

    expect(
      mergeOverStaleRead(
        { intent: 'a', scope: { before: read, after: earlier } },
        { intent: 'b', scope: { before: thenRead, after: later } },
      ).scope,
    ).toStrictEqual({ before: { ...read, analysisLanguages: ['fr'] }, after: later });
  });
});

describe('touched', () => {
  it('lists the applied puts, then the records the inverse creates and updates to', () => {
    const put = { id: 'a' };
    const restored = { id: 'b' };
    const reverted = { id: 'c' };

    expect(
      touched(
        { puts: [put], deletes: ['b'] },
        {
          creates: [restored],
          updates: [{ before: { id: 'c' }, after: reverted }],
          deletes: [put],
        },
      ),
    ).toStrictEqual([put, restored, reverted]);
  });

  it('lists nothing for a kind that neither side changes', () => {
    expect(touched(undefined, undefined)).toStrictEqual([]);
  });
});
