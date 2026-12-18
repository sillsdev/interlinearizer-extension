import type {
  InterlinearProject,
  SegmentationDelta,
  TextAnalysis,
  TokenAnalysis,
} from 'interlinearizer';
import { REPOSITORY_COMMAND_PREFIX } from '../../services/csharpRepository';
import { DraftRepository } from '../../services/draftRepository';
import {
  APPLY_CHUNK_RECORDS,
  copyAnalysisInto,
  copyToStoreProject,
  IncompleteCopyError,
  movedId,
  openStoreProject,
  type SavedProjects,
  withFreshIds,
} from '../../services/storeProjects';
import { emptyAnalysis, emptyDraft } from '../../types/empty-factories';
import { toProjectSummary } from '../../types/interlinear-project-summary';
import {
  FIXTURE_STAMPS,
  makeSegmentLink,
  makeStubProject,
  makeTokenLink,
  memoryStorage,
  seedRepository,
  silentLogger,
} from '../test-helpers';

const SOURCE = 'src-project';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const MOVED_BOUNDARY = { removedVerseStarts: ['GEN 1:2'], addedStarts: [] };

/** A time after {@link FIXTURE_STAMPS}, for a record stamped later than the saved one. */
const LATER = '2030-01-01T00:00:00.000Z';

const BEGINNING: TokenAnalysis = { id: 'ta-1', ...FIXTURE_STAMPS, surfaceText: 'beginning' };

/** An analysis of one token analysis, linked to `GEN 1:1:0`. */
function analysisOfBeginning(): TextAnalysis {
  return {
    ...emptyAnalysis(),
    tokenAnalyses: [BEGINNING],
    tokenAnalysisLinks: [makeTokenLink('ta-1', 'GEN 1:1:0', { id: 'link-1' })],
  };
}

/** Mints `id-1`, `id-2`, and so on. */
function counting(): () => string {
  let count = 0;
  return () => {
    count += 1;
    return `id-${count}`;
  };
}

/** A draft repository for {@link SOURCE} over memory. */
function memoryRepository(): DraftRepository {
  return new DraftRepository(memoryStorage().storage, SOURCE, silentLogger());
}

describe('withFreshIds', () => {
  it('gives every record a fresh id, each link naming its analysis by its fresh id', () => {
    expect(withFreshIds(analysisOfBeginning(), counting())).toStrictEqual({
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...BEGINNING, id: 'id-1' }],
      tokenAnalysisLinks: [
        { ...makeTokenLink('ta-1', 'GEN 1:1:0'), id: 'id-2', analysisId: 'id-1' },
      ],
    });
  });

  it('gives every morpheme of a token analysis a fresh id', () => {
    const morpheme = { id: 'm-1', form: 'plov', writingSystem: 'en' };
    const analysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...BEGINNING, morphemes: [morpheme] }],
    };

    expect(withFreshIds(analysis, counting()).tokenAnalyses).toStrictEqual([
      { ...BEGINNING, id: 'id-1', morphemes: [{ ...morpheme, id: 'id-2' }] },
    ]);
  });

  it('keeps the id that a link names when the analysis is absent', () => {
    const analysis = {
      ...emptyAnalysis(),
      segmentAnalysisLinks: [makeSegmentLink('gone', 'GEN 1:1')],
    };

    expect(withFreshIds(analysis, counting())).toStrictEqual({
      ...emptyAnalysis(),
      segmentAnalysisLinks: [{ ...makeSegmentLink('gone', 'GEN 1:1'), id: 'id-1' }],
    });
  });

  it("tells the mint each id it replaces, a morpheme's as its record's fresh id and its own", () => {
    const morpheme = { id: 'm-1', form: 'plov', writingSystem: 'en' };
    const analysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...BEGINNING, morphemes: [morpheme] }],
    };

    expect(withFreshIds(analysis, (id) => `new-${id}`).tokenAnalyses).toStrictEqual([
      { ...BEGINNING, id: 'new-ta-1', morphemes: [{ ...morpheme, id: 'new-new-ta-1/m-1' }] },
    ]);
  });

  it('mints GUIDs unless told otherwise', () => {
    const [copy] = withFreshIds(analysisOfBeginning()).tokenAnalyses;

    expect(copy.id).toMatch(GUID);
  });
});

describe('movedId', () => {
  it('derives a GUID from the project and the id alone', () => {
    expect(movedId('proj-1', 'ta-1')).toMatch(GUID);
    expect(movedId('proj-1', 'ta-1')).toBe(movedId('proj-1', 'ta-1'));
  });

  it.each([
    ['project', 'proj-2', 'ta-1'],
    ['id', 'proj-1', 'ta-2'],
  ])('derives a different GUID for a different %s', (_case, projectId, id) => {
    expect(movedId(projectId, id)).not.toBe(movedId('proj-1', 'ta-1'));
  });
});

/** Mints the id that a copy into `proj-9` gives the record or morpheme `id`. */
function intoProj9(id: string): string {
  return movedId('proj-9', id);
}

describe('copyAnalysisInto', () => {
  it('replaces the records that the target stores with copies under the minted ids', async () => {
    const target = memoryRepository();
    await seedRepository(target, {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['en'],
      analysis: {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...BEGINNING, id: 'old' }],
      },
    });

    await copyAnalysisInto(
      target,
      { analysis: analysisOfBeginning(), analysisLanguages: ['en'] },
      intoProj9,
    );

    const { analysis } = await target.getWholeDraft();
    expect(analysis.tokenAnalyses).toStrictEqual([{ ...BEGINNING, id: intoProj9('ta-1') }]);
    expect(analysis.tokenAnalysisLinks).toStrictEqual([
      makeTokenLink(intoProj9('ta-1'), 'GEN 1:1:0', { id: intoProj9('link-1') }),
    ]);
  });

  it('writes no records when the target already holds the copy', async () => {
    const target = memoryRepository();
    const copied = { analysis: analysisOfBeginning(), analysisLanguages: ['en'] };
    await copyAnalysisInto(target, copied, intoProj9);
    const apply = jest.spyOn(target, 'apply');

    await copyAnalysisInto(target, copied, intoProj9);

    expect(apply.mock.calls).toStrictEqual([
      [{ intent: 'copyProject', scope: expect.any(Object) }],
    ]);
  });

  it('updates a copy that the target holds with other content', async () => {
    const target = memoryRepository();
    await seedRepository(target, {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['en'],
      analysis: {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...BEGINNING, id: intoProj9('ta-1'), surfaceText: 'earlier' }],
      },
    });

    await copyAnalysisInto(
      target,
      { analysis: analysisOfBeginning(), analysisLanguages: ['en'] },
      intoProj9,
    );

    const { analysis } = await target.getWholeDraft();
    expect(analysis.tokenAnalyses).toStrictEqual([{ ...BEGINNING, id: intoProj9('ta-1') }]);
  });

  it('deletes the links that the copy lacks before the analyses', async () => {
    const target = memoryRepository();
    await seedRepository(target, {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['en'],
      analysis: {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...BEGINNING, id: 'old' }],
        tokenAnalysisLinks: [makeTokenLink('old', 'GEN 1:1:0', { id: 'old-link' })],
      },
    });
    const apply = jest.spyOn(target, 'apply');

    await copyAnalysisInto(
      target,
      { analysis: emptyAnalysis(), analysisLanguages: ['en'] },
      intoProj9,
    );

    expect(apply.mock.calls.map(([changes]) => Object.keys(changes))).toStrictEqual([
      ['intent', 'scope'],
      ['intent', 'tokenAnalysisLinks'],
      ['intent', 'tokenAnalyses'],
    ]);
    await expect(target.getWholeDraft()).resolves.toMatchObject({ analysis: emptyAnalysis() });
  });

  it('keeps a link that the copy moves off an analysis that it deletes', async () => {
    const target = memoryRepository();
    await seedRepository(target, {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['en'],
      analysis: {
        ...emptyAnalysis(),
        tokenAnalyses: [
          { ...BEGINNING, id: intoProj9('ta-1') },
          { ...BEGINNING, id: intoProj9('donor') },
        ],
        tokenAnalysisLinks: [
          makeTokenLink(intoProj9('ta-1'), 'GEN 1:1:0', { id: intoProj9('link-1') }),
          makeTokenLink(intoProj9('donor'), 'GEN 1:1:1', { id: intoProj9('link-2') }),
        ],
      },
    });
    const merged = analysisOfBeginning();
    merged.tokenAnalysisLinks.push(makeTokenLink('ta-1', 'GEN 1:1:1', { id: 'link-2' }));

    await copyAnalysisInto(target, { analysis: merged, analysisLanguages: ['en'] }, intoProj9);

    const { analysis } = await target.getWholeDraft();
    expect(analysis.tokenAnalyses).toStrictEqual([{ ...BEGINNING, id: intoProj9('ta-1') }]);
    expect(analysis.tokenAnalysisLinks).toStrictEqual([
      makeTokenLink(intoProj9('ta-1'), 'GEN 1:1:0', { id: intoProj9('link-1') }),
      makeTokenLink(intoProj9('ta-1'), 'GEN 1:1:1', { id: intoProj9('link-2') }),
    ]);
  });

  it("gives the target the copy's languages, target project and boundaries, keeping its description", async () => {
    const target = memoryRepository();
    await seedRepository(target, {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['en'],
      suggestedDescription: 'kept',
    });

    await copyAnalysisInto(
      target,
      {
        analysis: emptyAnalysis(),
        analysisLanguages: ['fr'],
        targetProjectId: 'tgt',
        segmentation: MOVED_BOUNDARY,
      },
      intoProj9,
    );

    await expect(target.getScope()).resolves.toMatchObject({
      analysisLanguages: ['fr'],
      targetProjectId: 'tgt',
      suggestedDescription: 'kept',
      segmentation: MOVED_BOUNDARY,
    });
  });

  it('clears the target project and boundaries of the target when the copy has none', async () => {
    const target = memoryRepository();
    await seedRepository(target, {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['en'],
      targetProjectId: 'tgt',
      segmentation: MOVED_BOUNDARY,
    });

    await copyAnalysisInto(
      target,
      { analysis: emptyAnalysis(), analysisLanguages: ['en'] },
      intoProj9,
    );

    const scope = await target.getScope();
    expect(scope.targetProjectId).toBeUndefined();
    expect(scope.segmentation).toBeUndefined();
  });
});

/**
 * A stand-in for the C# host's repository commands, recording every apply. Its project `proj-1`
 * holds `hostHolds`, plus the boundaries `hostSegmentation` when given, and has `hostLanguages` as
 * its analysis languages.
 */
function fakeHostCommands({
  hostHolds = emptyAnalysis(),
  hostSegmentation,
  hostLanguages = ['en'],
}: {
  hostHolds?: TextAnalysis;
  hostSegmentation?: SegmentationDelta;
  hostLanguages?: string[];
} = {}) {
  const applied: unknown[] = [];
  const sender = jest.fn().mockImplementation(async (command: string, args: object) => {
    const method = command.slice(REPOSITORY_COMMAND_PREFIX.length);
    if (method === 'listProjects') return [{ id: 'proj-1' }];
    if (method === 'getScope') return { analysisLanguages: hostLanguages };
    if (method === 'exportAll')
      return {
        scope: {
          analysisLanguages: hostLanguages,
          ...(hostSegmentation && { segmentation: hostSegmentation }),
        },
        analysis: hostHolds,
      };
    if (method === 'apply') {
      applied.push(args);
      return { intent: 'copy', scope: { analysisLanguages: hostLanguages } };
    }
    return undefined;
  });
  return { sender, applied };
}

/** Saved projects holding `project`, if any, recording each emptying and each language write. */
function savedHolding(project?: InterlinearProject) {
  const clearAnalysis = jest.fn<
    ReturnType<SavedProjects['clearAnalysis']>,
    Parameters<SavedProjects['clearAnalysis']>
  >(async () => project);
  const setAnalysisLanguages = jest.fn<
    ReturnType<SavedProjects['setAnalysisLanguages']>,
    Parameters<SavedProjects['setAnalysisLanguages']>
  >(async () => {});
  const saved: SavedProjects = {
    getProject: async () => project,
    clearAnalysis,
    setAnalysisLanguages,
  };
  return { saved, clearAnalysis, setAnalysisLanguages };
}

/** `proj-1` as saved, with the analysis of {@link analysisOfBeginning}. */
function savedWithAnalysis(): InterlinearProject {
  return { ...makeStubProject('proj-1'), analysis: analysisOfBeginning() };
}

/** {@link analysisOfBeginning}'s token analysis as the move gives it to the host. */
const MOVED_BEGINNING: TokenAnalysis = { ...BEGINNING, id: movedId('proj-1', 'ta-1') };

function ignoreProgress(): void {}

/** `proj-1`'s summary, as the host opens it. */
const PROJ_1_SUMMARY = toProjectSummary(makeStubProject('proj-1'));

/** The records that each apply in `applied` creates, by kind, leaving out kinds it does not change. */
function createsOf(applied: unknown[]): Record<string, number>[] {
  return applied.map((args) => {
    const changes: unknown =
      typeof args === 'object' && args && 'changes' in args ? args.changes : {};
    return Object.fromEntries(
      Object.entries(typeof changes === 'object' && changes ? changes : {}).flatMap(
        ([kind, value]) =>
          typeof value === 'object' && value && 'creates' in value && Array.isArray(value.creates)
            ? [[kind, value.creates.length]]
            : [],
      ),
    );
  });
}

describe('openStoreProject', () => {
  it("moves a saved project's languages and boundaries to the host, then its records under moved ids, then empties the saved project", async () => {
    const { sender, applied } = fakeHostCommands();
    const project = {
      ...savedWithAnalysis(),
      analysisLanguages: ['fr'],
      segmentation: MOVED_BOUNDARY,
    };
    const { saved, clearAnalysis } = savedHolding(project);

    await openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress);

    expect(applied).toStrictEqual([
      {
        sourceProjectId: SOURCE,
        projectId: 'proj-1',
        changes: {
          intent: 'moveSavedProject',
          scope: {
            before: expect.objectContaining({ analysisLanguages: ['en'] }),
            after: expect.objectContaining({
              analysisLanguages: ['fr'],
              segmentation: MOVED_BOUNDARY,
            }),
          },
        },
      },
      {
        sourceProjectId: SOURCE,
        projectId: 'proj-1',
        changes: {
          intent: 'moveSavedProject',
          tokenAnalyses: { creates: [MOVED_BEGINNING], updates: [], deletes: [] },
        },
      },
      {
        sourceProjectId: SOURCE,
        projectId: 'proj-1',
        changes: {
          intent: 'moveSavedProject',
          tokenAnalysisLinks: {
            creates: [
              {
                ...makeTokenLink('ta-1', 'GEN 1:1:0'),
                id: movedId('proj-1', 'link-1'),
                analysisId: MOVED_BEGINNING.id,
              },
            ],
            updates: [],
            deletes: [],
          },
        },
      },
    ]);
    expect(clearAnalysis).toHaveBeenCalledWith('proj-1');
  });

  it(`creates at most ${APPLY_CHUNK_RECORDS} records in each apply`, async () => {
    const { sender, applied } = fakeHostCommands();
    const tokenAnalyses = Array.from({ length: APPLY_CHUNK_RECORDS + 1 }, (_, index) => ({
      ...BEGINNING,
      id: `ta-${index}`,
    }));
    const { saved } = savedHolding({
      ...makeStubProject('proj-1'),
      analysis: { ...emptyAnalysis(), tokenAnalyses },
    });

    await openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress);

    expect(createsOf(applied)).toStrictEqual([
      {},
      { tokenAnalyses: APPLY_CHUNK_RECORDS },
      { tokenAnalyses: 1 },
    ]);
  });

  it('creates only the records that the host lacks when an earlier move stopped partway', async () => {
    const { sender, applied } = fakeHostCommands({
      hostHolds: { ...emptyAnalysis(), tokenAnalyses: [MOVED_BEGINNING] },
    });
    const { saved, clearAnalysis } = savedHolding(savedWithAnalysis());

    await openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress);

    expect(createsOf(applied)).toStrictEqual([{}, { tokenAnalysisLinks: 1 }]);
    expect(clearAnalysis).toHaveBeenCalledWith('proj-1');
  });

  it('reports the records that the host holds before the first apply of records and after each', async () => {
    const { sender, applied } = fakeHostCommands({
      hostHolds: { ...emptyAnalysis(), tokenAnalyses: [MOVED_BEGINNING] },
    });
    const tokenAnalysisLinks = Array.from({ length: APPLY_CHUNK_RECORDS + 1 }, (_, index) =>
      makeTokenLink('ta-1', 'GEN 1:1:0', { id: `link-${index}` }),
    );
    const { saved } = savedHolding({
      ...makeStubProject('proj-1'),
      analysis: { ...emptyAnalysis(), tokenAnalyses: [BEGINNING], tokenAnalysisLinks },
    });

    // Reports join the applies in one log, so the log shows when each report came.
    await openStoreProject(sender, saved, PROJ_1_SUMMARY, (progress) => applied.push(progress));

    const total = APPLY_CHUNK_RECORDS + 2;
    const log = applied.map((entry) =>
      typeof entry === 'object' && entry && 'moved' in entry ? entry : 'apply',
    );
    expect(log).toStrictEqual([
      'apply',
      { moved: 1, total },
      'apply',
      { moved: APPLY_CHUNK_RECORDS + 1, total },
      'apply',
      { moved: total, total },
    ]);
  });

  it('refuses to open when the host holds a record that the move would not create', async () => {
    const { sender, applied } = fakeHostCommands({
      hostHolds: { ...emptyAnalysis(), tokenAnalyses: [{ ...BEGINNING, id: 'other' }] },
    });
    const { saved, clearAnalysis } = savedHolding(savedWithAnalysis());

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress)).rejects.toThrow(
      'proj-1 holds analysis both on the C# store and in its saved project',
    );
    expect(applied).toStrictEqual([]);
    expect(clearAnalysis).not.toHaveBeenCalled();
  });

  it('creates only the records that the host lacks when a moved record differs only in its timestamps', async () => {
    const { sender, applied } = fakeHostCommands({
      hostHolds: {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...MOVED_BEGINNING, createdAt: LATER, updatedAt: LATER }],
      },
    });
    const { saved } = savedHolding(savedWithAnalysis());

    await openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress);

    expect(createsOf(applied)).toStrictEqual([{}, { tokenAnalysisLinks: 1 }]);
  });

  it('refuses to open when the host holds a moved record whose content differs from the saved one', async () => {
    const { sender, applied } = fakeHostCommands({
      hostHolds: {
        ...emptyAnalysis(),
        tokenAnalyses: [{ ...MOVED_BEGINNING, gloss: { en: 'left' } }],
      },
    });
    const { saved, clearAnalysis } = savedHolding(savedWithAnalysis());

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress)).rejects.toThrow(
      'proj-1 holds analysis both on the C# store and in its saved project',
    );
    expect(applied).toStrictEqual([]);
    expect(clearAnalysis).not.toHaveBeenCalled();
  });

  it('refuses to open when the host holds boundaries that the saved project lacks', async () => {
    const { sender, applied } = fakeHostCommands({ hostSegmentation: MOVED_BOUNDARY });
    const { saved, clearAnalysis } = savedHolding(savedWithAnalysis());

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress)).rejects.toThrow(
      'proj-1 holds analysis both on the C# store and in its saved project',
    );
    expect(applied).toStrictEqual([]);
    expect(clearAnalysis).not.toHaveBeenCalled();
  });

  it("finishes the move when the host holds the saved project's boundaries, whatever their key order", async () => {
    const { sender, applied } = fakeHostCommands({ hostSegmentation: MOVED_BOUNDARY });
    const reordered = {
      addedStarts: [],
      removedVerseStarts: [...MOVED_BOUNDARY.removedVerseStarts],
    };
    const { saved, clearAnalysis } = savedHolding({
      ...savedWithAnalysis(),
      segmentation: reordered,
    });

    await openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress);

    expect(createsOf(applied)).toStrictEqual([{}, { tokenAnalyses: 1 }, { tokenAnalysisLinks: 1 }]);
    expect(clearAnalysis).toHaveBeenCalledWith('proj-1');
  });

  it.each([
    ['the saved project holds no analysis', makeStubProject('proj-1')],
    ['no project is saved under the id', undefined],
  ])('moves nothing when %s', async (_case, project) => {
    const { sender, applied } = fakeHostCommands();
    const { saved, clearAnalysis } = savedHolding(project);

    await openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress);

    expect(applied).toStrictEqual([]);
    expect(clearAnalysis).not.toHaveBeenCalled();
  });

  it('keeps the move and rethrows when emptying the saved project fails', async () => {
    const { sender, applied } = fakeHostCommands();
    const { saved, clearAnalysis } = savedHolding(savedWithAnalysis());
    clearAnalysis.mockRejectedValue(new Error('storage refused the write'));

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress)).rejects.toThrow(
      'storage refused the write',
    );
    expect(createsOf(applied)).toStrictEqual([{}, { tokenAnalyses: 1 }, { tokenAnalysisLinks: 1 }]);
  });

  it("gives the saved project the host's analysis languages when they differ", async () => {
    const { sender } = fakeHostCommands({ hostLanguages: ['fr'] });
    const { saved, setAnalysisLanguages } = savedHolding(makeStubProject('proj-1'));

    await openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress);

    expect(setAnalysisLanguages).toHaveBeenCalledWith('proj-1', ['fr']);
  });

  it("leaves the saved project's analysis languages alone when they match the host's", async () => {
    const { sender } = fakeHostCommands();
    const { saved, setAnalysisLanguages } = savedHolding(makeStubProject('proj-1'));

    await openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress);

    expect(setAnalysisLanguages).not.toHaveBeenCalled();
  });

  it('gives the saved project the analysis languages that the host reports after an apply that changes them', async () => {
    const { sender } = fakeHostCommands({ hostLanguages: ['de'] });
    const { saved, setAnalysisLanguages } = savedHolding(makeStubProject('proj-1'));
    const repository = await openStoreProject(
      sender,
      saved,
      { ...PROJ_1_SUMMARY, analysisLanguages: ['de'] },
      ignoreProgress,
    );
    const before = await repository.getScope();
    expect(setAnalysisLanguages).not.toHaveBeenCalled();

    await repository.apply({
      intent: 'setAnalysisLanguage',
      scope: { before, after: { ...before, analysisLanguages: ['es'] } },
    });

    expect(setAnalysisLanguages).toHaveBeenCalledWith('proj-1', ['de']);
  });

  it('keeps the saved project when the move fails', async () => {
    const { sender } = fakeHostCommands();
    const answer = sender.getMockImplementation();
    sender.mockImplementation(async (command: string, args: object) => {
      if (command === `${REPOSITORY_COMMAND_PREFIX}apply`)
        throw new Error('the host refused the changes');
      return answer?.(command, args);
    });
    const { saved, clearAnalysis } = savedHolding(savedWithAnalysis());

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY, ignoreProgress)).rejects.toThrow(
      'the host refused the changes',
    );
    expect(clearAnalysis).not.toHaveBeenCalled();
  });
});

describe('copyToStoreProject', () => {
  it('copies what the repository stores into the project on the host under moved ids, returning the saved project', async () => {
    const { sender, applied } = fakeHostCommands();
    const target = makeStubProject('proj-1');
    const { saved, clearAnalysis } = savedHolding(target);
    clearAnalysis.mockResolvedValue({ ...target, updatedAt: '2026-03-01T00:00:00.000Z' });
    const from = memoryRepository();
    await seedRepository(from, { ...emptyDraft(SOURCE), analysis: analysisOfBeginning() });

    await expect(copyToStoreProject(sender, saved, from, toProjectSummary(target))).resolves.toBe(
      target,
    );

    expect(createsOf(applied)).toStrictEqual([{}, { tokenAnalyses: 1 }, { tokenAnalysisLinks: 1 }]);
    expect(applied[1]).toMatchObject({
      projectId: 'proj-1',
      changes: { intent: 'copyProject', tokenAnalyses: { creates: [MOVED_BEGINNING] } },
    });
  });

  it("empties the saved project before the copy, giving it the copy's languages and target project", async () => {
    const { sender } = fakeHostCommands();
    const { saved, clearAnalysis } = savedHolding(makeStubProject('proj-1'));
    clearAnalysis.mockImplementation(async () => {
      expect(sender).not.toHaveBeenCalled();
      return makeStubProject('proj-1');
    });
    const from = memoryRepository();
    await seedRepository(from, {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['fr'],
      targetProjectId: 'tgt',
    });

    await copyToStoreProject(sender, saved, from, PROJ_1_SUMMARY);

    expect(clearAnalysis).toHaveBeenCalledWith('proj-1', {
      analysisLanguages: ['fr'],
      targetProjectId: 'tgt',
    });
  });

  it('copies nothing when the saved project is no longer saved', async () => {
    const { sender } = fakeHostCommands();
    const { saved } = savedHolding(undefined);
    const from = memoryRepository();
    await seedRepository(from, { ...emptyDraft(SOURCE), analysis: analysisOfBeginning() });

    await expect(copyToStoreProject(sender, saved, from, PROJ_1_SUMMARY)).resolves.toBeUndefined();
    expect(sender).not.toHaveBeenCalled();
  });

  it('resolves undefined when the saved project is deleted during the copy', async () => {
    const { sender, applied } = fakeHostCommands();
    const { saved, clearAnalysis } = savedHolding(undefined);
    clearAnalysis.mockResolvedValue(makeStubProject('proj-1'));
    const from = memoryRepository();
    await seedRepository(from, { ...emptyDraft(SOURCE), analysis: analysisOfBeginning() });

    await expect(copyToStoreProject(sender, saved, from, PROJ_1_SUMMARY)).resolves.toBeUndefined();
    expect(createsOf(applied)).toStrictEqual([{}, { tokenAnalyses: 1 }, { tokenAnalysisLinks: 1 }]);
  });

  it(`writes at most ${APPLY_CHUNK_RECORDS} records in each apply`, async () => {
    const { sender, applied } = fakeHostCommands();
    const { saved } = savedHolding(makeStubProject('proj-1'));
    const tokenAnalyses = Array.from({ length: APPLY_CHUNK_RECORDS + 1 }, (_, index) => ({
      ...BEGINNING,
      id: `ta-${index}`,
    }));
    const from = memoryRepository();
    await seedRepository(from, {
      ...emptyDraft(SOURCE),
      analysis: { ...emptyAnalysis(), tokenAnalyses },
    });

    await copyToStoreProject(sender, saved, from, PROJ_1_SUMMARY);

    expect(createsOf(applied)).toStrictEqual([
      {},
      { tokenAnalyses: APPLY_CHUNK_RECORDS },
      { tokenAnalyses: 1 },
    ]);
  });

  it('creates only the records that the host lacks when an earlier copy stopped partway', async () => {
    const { sender, applied } = fakeHostCommands({
      hostHolds: { ...emptyAnalysis(), tokenAnalyses: [MOVED_BEGINNING] },
    });
    const { saved } = savedHolding(makeStubProject('proj-1'));
    const from = memoryRepository();
    await seedRepository(from, { ...emptyDraft(SOURCE), analysis: analysisOfBeginning() });

    await copyToStoreProject(sender, saved, from, PROJ_1_SUMMARY);

    expect(createsOf(applied)).toStrictEqual([{}, { tokenAnalysisLinks: 1 }]);
  });

  it('throws an IncompleteCopyError, caused by what the copy throws, when the copy fails', async () => {
    const { sender } = fakeHostCommands();
    const answer = sender.getMockImplementation();
    const refusal = new Error('the host refused the changes');
    sender.mockImplementation(async (command: string, args: object) => {
      if (command === `${REPOSITORY_COMMAND_PREFIX}apply`) throw refusal;
      return answer?.(command, args);
    });
    const { saved } = savedHolding(makeStubProject('proj-1'));
    const from = memoryRepository();
    await seedRepository(from, emptyDraft(SOURCE));

    const copying = copyToStoreProject(sender, saved, from, PROJ_1_SUMMARY);

    await expect(copying).rejects.toThrow('the copy into proj-1 stopped partway');
    await expect(copying).rejects.toBeInstanceOf(IncompleteCopyError);
    await expect(copying).rejects.toHaveProperty('cause', refusal);
  });

  it('gives the saved project no target project when the copy has none', async () => {
    const { sender } = fakeHostCommands();
    const { saved, clearAnalysis } = savedHolding(makeStubProject('proj-1'));
    const from = memoryRepository();
    await seedRepository(from, { ...emptyDraft(SOURCE), analysisLanguages: ['fr'] });

    await copyToStoreProject(sender, saved, from, PROJ_1_SUMMARY);

    expect(clearAnalysis).toHaveBeenCalledWith('proj-1', { analysisLanguages: ['fr'] });
  });
});
