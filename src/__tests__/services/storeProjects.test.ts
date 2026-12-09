import type { InterlinearProject, TextAnalysis, TokenAnalysis } from 'interlinearizer';
import { REPOSITORY_COMMAND_PREFIX } from '../../services/csharpRepository';
import { DraftRepository } from '../../services/draftRepository';
import {
  copyAnalysisInto,
  copyToStoreProject,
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

  it('mints GUIDs unless told otherwise', () => {
    const [copy] = withFreshIds(analysisOfBeginning()).tokenAnalyses;

    expect(copy.id).toMatch(GUID);
  });
});

describe('copyAnalysisInto', () => {
  it('replaces the records that the target stores with copies under fresh ids', async () => {
    const target = memoryRepository();
    await seedRepository(target, {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['en'],
      analysis: {
        ...emptyAnalysis(),
        tokenAnalyses: [{ id: 'old', ...FIXTURE_STAMPS, surfaceText: 'earlier' }],
      },
    });

    await copyAnalysisInto(
      target,
      { analysis: analysisOfBeginning(), analysisLanguages: ['en'] },
      'copy',
    );

    const { analysis } = await target.getWholeDraft();
    expect(analysis.tokenAnalyses).toStrictEqual([
      { ...BEGINNING, id: expect.stringMatching(GUID) },
    ]);
    expect(analysis.tokenAnalysisLinks).toStrictEqual([
      expect.objectContaining({ analysisId: analysis.tokenAnalyses[0].id }),
    ]);
  });

  it('returns the changes that put back what the target stored before the copy', async () => {
    const target = memoryRepository();
    const before = {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['en'],
      analysis: {
        ...emptyAnalysis(),
        tokenAnalyses: [{ id: 'old', ...FIXTURE_STAMPS, surfaceText: 'earlier' }],
      },
    };
    await seedRepository(target, before);
    const scopeBefore = await target.getScope();

    const undo = await copyAnalysisInto(
      target,
      {
        analysis: analysisOfBeginning(),
        analysisLanguages: ['fr'],
        targetProjectId: 'tgt',
        segmentation: MOVED_BOUNDARY,
      },
      'copy',
    );
    await target.apply(undo);

    const { analysis } = await target.getWholeDraft();
    expect(analysis).toStrictEqual(before.analysis);
    await expect(target.getScope()).resolves.toStrictEqual(scopeBefore);
  });

  it("gives the target the copy's languages, target project and boundaries, keeping its description", async () => {
    const target = memoryRepository();
    await seedRepository(target, {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['en'],
      suggestedDescription: 'kept',
    });
    const segmentation = MOVED_BOUNDARY;

    await copyAnalysisInto(
      target,
      {
        analysis: emptyAnalysis(),
        analysisLanguages: ['fr'],
        targetProjectId: 'tgt',
        segmentation,
      },
      'copy',
    );

    await expect(target.getScope()).resolves.toMatchObject({
      analysisLanguages: ['fr'],
      targetProjectId: 'tgt',
      suggestedDescription: 'kept',
      segmentation,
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
      'copy',
    );

    const scope = await target.getScope();
    expect(scope.targetProjectId).toBeUndefined();
    expect(scope.segmentation).toBeUndefined();
  });
});

/**
 * A stand-in for the C# host's repository commands, recording every apply. Its project `proj-1`
 * holds analysis when `hostHolds` says so, and has `hostLanguages` as its analysis languages.
 */
function fakeHostCommands({ hostHolds = false, hostLanguages = ['en'] } = {}) {
  const applied: unknown[] = [];
  const sender = jest.fn().mockImplementation(async (command: string, args: object) => {
    const method = command.slice(REPOSITORY_COMMAND_PREFIX.length);
    if (method === 'listProjects') return [{ id: 'proj-1' }];
    if (method === 'getState') return { empty: !hostHolds, hasFreeTranslations: false };
    if (method === 'getScope') return { analysisLanguages: hostLanguages };
    if (method === 'exportAll')
      return { scope: { analysisLanguages: hostLanguages }, analysis: emptyAnalysis() };
    if (method === 'apply') {
      applied.push(args);
      return { intent: 'copy', scope: { analysisLanguages: hostLanguages } };
    }
    return undefined;
  });
  return { sender, applied };
}

/**
 * Saved projects holding `project`, if any, recording each read, each mark, each emptying and each
 * language write.
 */
function savedHolding(project?: InterlinearProject) {
  const getProject = jest.fn<
    ReturnType<SavedProjects['getProject']>,
    Parameters<SavedProjects['getProject']>
  >(async () => project);
  const markStoreProject = jest.fn<
    ReturnType<SavedProjects['markStoreProject']>,
    Parameters<SavedProjects['markStoreProject']>
  >(async () => {});
  const clearAnalysis = jest.fn<
    ReturnType<SavedProjects['clearAnalysis']>,
    Parameters<SavedProjects['clearAnalysis']>
  >(async () => project);
  const setAnalysisLanguages = jest.fn<
    ReturnType<SavedProjects['setAnalysisLanguages']>,
    Parameters<SavedProjects['setAnalysisLanguages']>
  >(async () => {});
  const saved: SavedProjects = {
    getProject,
    markStoreProject,
    clearAnalysis,
    setAnalysisLanguages,
  };
  return { saved, getProject, markStoreProject, clearAnalysis, setAnalysisLanguages };
}

/** `proj-1` as saved, with the analysis of {@link analysisOfBeginning}. */
function savedWithAnalysis(): InterlinearProject {
  return { ...makeStubProject('proj-1'), analysis: analysisOfBeginning() };
}

/** `proj-1`'s summary, as the host opens it. */
const PROJ_1_SUMMARY = toProjectSummary(makeStubProject('proj-1'));

describe('openStoreProject', () => {
  it("moves a saved project's analysis to the empty project on the host, then empties the saved project", async () => {
    const { sender, applied } = fakeHostCommands();
    const { saved, clearAnalysis } = savedHolding(savedWithAnalysis());

    await openStoreProject(sender, saved, PROJ_1_SUMMARY);

    expect(applied).toStrictEqual([
      expect.objectContaining({
        projectId: 'proj-1',
        changes: expect.objectContaining({
          intent: 'moveSavedProject',
          tokenAnalyses: {
            creates: [expect.objectContaining({ surfaceText: 'beginning' })],
            updates: [],
            deletes: [],
          },
        }),
      }),
    ]);
    expect(clearAnalysis).toHaveBeenCalledWith('proj-1');
  });

  it('marks the saved project as on the store', async () => {
    const { sender } = fakeHostCommands();
    const { saved, markStoreProject } = savedHolding(makeStubProject('proj-1'));

    await openStoreProject(sender, saved, PROJ_1_SUMMARY);

    expect(markStoreProject).toHaveBeenCalledWith('proj-1');
  });

  it('rethrows, opening nothing on the host, when marking the saved project fails', async () => {
    const { sender } = fakeHostCommands();
    const { saved, markStoreProject } = savedHolding(makeStubProject('proj-1'));
    markStoreProject.mockRejectedValue(new Error('storage refused the mark'));

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY)).rejects.toThrow(
      'storage refused the mark',
    );
    expect(sender).not.toHaveBeenCalled();
  });

  it('refuses to open when the project on the host and the saved project both hold analysis', async () => {
    const { sender, applied } = fakeHostCommands({ hostHolds: true });
    const { saved, clearAnalysis } = savedHolding(savedWithAnalysis());

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY)).rejects.toThrow(
      'proj-1 holds analysis both on the C# store and in its saved project',
    );
    expect(applied).toStrictEqual([]);
    expect(clearAnalysis).not.toHaveBeenCalled();
  });

  it.each([
    ['the saved project holds no analysis', makeStubProject('proj-1')],
    ['no project is saved under the id', undefined],
  ])('moves nothing when %s', async (_case, project) => {
    const { sender, applied } = fakeHostCommands();
    const { saved, clearAnalysis } = savedHolding(project);

    await openStoreProject(sender, saved, PROJ_1_SUMMARY);

    expect(applied).toStrictEqual([]);
    expect(clearAnalysis).not.toHaveBeenCalled();
  });

  it('undoes the move and rethrows when emptying the saved project fails and leaves its analysis', async () => {
    const { sender, applied } = fakeHostCommands();
    const { saved, clearAnalysis } = savedHolding(savedWithAnalysis());
    clearAnalysis.mockRejectedValue(new Error('storage refused the write'));

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY)).rejects.toThrow(
      'storage refused the write',
    );
    expect(applied).toHaveLength(2);
    expect(applied[1]).toStrictEqual(
      expect.objectContaining({
        projectId: 'proj-1',
        changes: expect.objectContaining({
          intent: 'moveSavedProject',
          tokenAnalyses: {
            creates: [],
            updates: [],
            deletes: [expect.objectContaining({ surfaceText: 'beginning' })],
          },
        }),
      }),
    );
  });

  it('writes no analysis languages to the saved project while moving it, the undo included', async () => {
    const { sender, applied } = fakeHostCommands({ hostLanguages: ['en'] });
    const { saved, clearAnalysis, setAnalysisLanguages } = savedHolding({
      ...savedWithAnalysis(),
      analysisLanguages: ['fr'],
    });
    clearAnalysis.mockRejectedValue(new Error('storage refused the write'));

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY)).rejects.toThrow(
      'storage refused the write',
    );
    expect(applied).toHaveLength(2);
    expect(setAnalysisLanguages).not.toHaveBeenCalled();
  });

  it('keeps the move and rethrows when emptying the saved project fails after it persisted', async () => {
    const { sender, applied } = fakeHostCommands();
    const { saved, getProject, clearAnalysis } = savedHolding(savedWithAnalysis());
    clearAnalysis.mockImplementation(async () => {
      getProject.mockResolvedValue(makeStubProject('proj-1'));
      throw new Error('the reply timed out');
    });

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY)).rejects.toThrow(
      'the reply timed out',
    );
    expect(applied).toHaveLength(1);
  });

  it("keeps the move and rethrows the emptying's error when the saved project cannot be read after emptying it fails", async () => {
    const { sender, applied } = fakeHostCommands();
    const { saved, getProject, clearAnalysis } = savedHolding(savedWithAnalysis());
    clearAnalysis.mockImplementation(async () => {
      getProject.mockRejectedValue(new Error('storage is unreachable'));
      throw new Error('storage refused the write');
    });

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY)).rejects.toThrow(
      'storage refused the write',
    );
    expect(applied).toHaveLength(1);
  });

  it("gives the saved project the host's analysis languages when they differ", async () => {
    const { sender } = fakeHostCommands({ hostLanguages: ['fr'] });
    const { saved, setAnalysisLanguages } = savedHolding(makeStubProject('proj-1'));

    await openStoreProject(sender, saved, PROJ_1_SUMMARY);

    expect(setAnalysisLanguages).toHaveBeenCalledWith('proj-1', ['fr']);
  });

  it("leaves the saved project's analysis languages alone when they match the host's", async () => {
    const { sender } = fakeHostCommands();
    const { saved, setAnalysisLanguages } = savedHolding(makeStubProject('proj-1'));

    await openStoreProject(sender, saved, PROJ_1_SUMMARY);

    expect(setAnalysisLanguages).not.toHaveBeenCalled();
  });

  it('gives the saved project the analysis languages that the host reports after an apply that changes them', async () => {
    const { sender } = fakeHostCommands({ hostLanguages: ['de'] });
    const { saved, setAnalysisLanguages } = savedHolding(makeStubProject('proj-1'));
    const repository = await openStoreProject(sender, saved, {
      ...PROJ_1_SUMMARY,
      analysisLanguages: ['de'],
    });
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

    await expect(openStoreProject(sender, saved, PROJ_1_SUMMARY)).rejects.toThrow(
      'the host refused the changes',
    );
    expect(clearAnalysis).not.toHaveBeenCalled();
  });
});

describe('copyToStoreProject', () => {
  it('copies what the repository stores into the project on the host, emptying the saved project', async () => {
    const { sender, applied } = fakeHostCommands();
    const target = makeStubProject('proj-1');
    const { saved, clearAnalysis } = savedHolding(target);
    const from = memoryRepository();
    await seedRepository(from, {
      ...emptyDraft(SOURCE),
      analysisLanguages: ['fr'],
      targetProjectId: 'tgt',
      analysis: analysisOfBeginning(),
    });

    await expect(copyToStoreProject(sender, saved, from, toProjectSummary(target))).resolves.toBe(
      target,
    );

    expect(applied).toStrictEqual([
      expect.objectContaining({
        projectId: 'proj-1',
        changes: expect.objectContaining({
          intent: 'copyProject',
          tokenAnalyses: {
            creates: [expect.objectContaining({ surfaceText: 'beginning' })],
            updates: [],
            deletes: [],
          },
        }),
      }),
    ]);
    expect(clearAnalysis).toHaveBeenCalledWith('proj-1', {
      analysisLanguages: ['fr'],
      targetProjectId: 'tgt',
    });
  });

  it('marks the saved project as on the store', async () => {
    const { sender } = fakeHostCommands();
    const { saved, markStoreProject } = savedHolding(makeStubProject('proj-1'));
    const from = memoryRepository();
    await seedRepository(from, emptyDraft(SOURCE));

    await copyToStoreProject(sender, saved, from, PROJ_1_SUMMARY);

    expect(markStoreProject).toHaveBeenCalledWith('proj-1');
  });

  it('rethrows, opening nothing on the host, when marking the saved project fails', async () => {
    const { sender } = fakeHostCommands();
    const { saved, markStoreProject } = savedHolding(makeStubProject('proj-1'));
    markStoreProject.mockRejectedValue(new Error('storage refused the mark'));
    const from = memoryRepository();
    await seedRepository(from, emptyDraft(SOURCE));

    await expect(copyToStoreProject(sender, saved, from, PROJ_1_SUMMARY)).rejects.toThrow(
      'storage refused the mark',
    );
    expect(sender).not.toHaveBeenCalled();
  });

  it('gives the saved project no target project when the copy has none', async () => {
    const { sender } = fakeHostCommands();
    const { saved, clearAnalysis } = savedHolding(makeStubProject('proj-1'));
    const from = memoryRepository();
    await seedRepository(from, { ...emptyDraft(SOURCE), analysisLanguages: ['fr'] });

    await copyToStoreProject(sender, saved, from, toProjectSummary(makeStubProject('proj-1')));

    expect(clearAnalysis).toHaveBeenCalledWith('proj-1', { analysisLanguages: ['fr'] });
  });
});
