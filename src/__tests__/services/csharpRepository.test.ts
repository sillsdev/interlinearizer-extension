import {
  CSharpRepository,
  openHostProject,
  REPOSITORY_COMMAND_PREFIX,
  updateHostMetadata,
} from '../../services/csharpRepository';
import {
  isDraftRepository,
  SUMMARY_PLACE_COUNT,
  type AnalysisRepository,
  type ScopeRecord,
} from '../../types/analysis-repository';
import { emptyAnalysis, emptyDraft } from '../../types/empty-factories';
import { CURRENT_MODEL_VERSION } from '../../types/model-version';
import { scopeRecordOf } from '../../utils/change-set';
import { deleting, FIXTURE_STAMPS, makeProjectSummary } from '../test-helpers';

const PROJECT = 'project-1';
const SOURCE = 'source-project';

/** The project's own fields as the host replies with them, every field set. */
const HOST_SCOPE = {
  analysisLanguages: ['en', 'fr'],
  targetProjectId: 'target-project',
  description: 'Notes',
  segmentation: { removedVerseStarts: ['GEN 1:2:0'], addedStarts: [] },
};

/** {@link HOST_SCOPE} as the scope's record. */
const SCOPE: ScopeRecord = {
  sourceProjectId: SOURCE,
  modelVersion: CURRENT_MODEL_VERSION,
  analysisLanguages: ['en', 'fr'],
  targetProjectId: 'target-project',
  suggestedDescription: 'Notes',
  segmentation: { removedVerseStarts: ['GEN 1:2:0'], addedStarts: [] },
};

function createRepository(onLanguagesApplied?: (analysisLanguages: string[]) => Promise<void>) {
  const send = jest.fn();
  return { send, repository: new CSharpRepository(send, SOURCE, PROJECT, onLanguagesApplied) };
}

describe('CSharpRepository', () => {
  it('is writable', () => {
    expect(createRepository().repository.capabilities).toStrictEqual({ readOnly: false });
  });

  describe('forwarding', () => {
    const answer = { answered: true };
    const cases: {
      command: string;
      call: (r: AnalysisRepository) => Promise<unknown>;
      sent: object;
    }[] = [
      { command: 'getTokenAnalyses', call: (r) => r.getTokenAnalyses(['a']), sent: { ids: ['a'] } },
      {
        command: 'getPhraseAnalyses',
        call: (r) => r.getPhraseAnalyses(['a']),
        sent: { ids: ['a'] },
      },
      {
        command: 'getSegmentAnalyses',
        call: (r) => r.getSegmentAnalyses(['a']),
        sent: { ids: ['a'] },
      },
      {
        command: 'getPhraseAnalysisLinks',
        call: (r) => r.getPhraseAnalysisLinks(['a']),
        sent: { ids: ['a'] },
      },
      {
        command: 'findLinksByToken',
        call: (r) => r.findLinksByToken(['GEN 1:1:0']),
        sent: { keys: ['GEN 1:1:0'] },
      },
      {
        command: 'findLinksBySegment',
        call: (r) => r.findLinksBySegment(['GEN 1:1']),
        sent: { keys: ['GEN 1:1'] },
      },
      {
        command: 'findLinksToAnalyses',
        call: (r) => r.findLinksToAnalyses(['a'], ['stale']),
        sent: { ids: ['a'], statuses: ['stale'] },
      },
      {
        command: 'findLinksInBooks',
        call: (r) => r.findLinksInBooks(['GEN'], ['approved']),
        sent: { bookCodes: ['GEN'], statuses: ['approved'] },
      },
      { command: 'findLinkedBooks', call: (r) => r.findLinkedBooks(), sent: {} },
      {
        command: 'findTokenAnalysesByForm',
        call: (r) => r.findTokenAnalysesByForm(['and']),
        sent: { keys: ['and'] },
      },
      {
        command: 'findPhraseAnalysesByForm',
        call: (r) => r.findPhraseAnalysesByForm(['in the']),
        sent: { keys: ['in the'] },
      },
      { command: 'countApprovals', call: (r) => r.countApprovals(['a']), sent: { ids: ['a'] } },
      {
        command: 'findApprovalsByForm',
        call: (r) => r.findApprovalsByForm(['and']),
        sent: { keys: ['and'] },
      },
      {
        command: 'summarizeTokenAnalyses',
        call: (r) => r.summarizeTokenAnalyses(),
        sent: { placeCount: SUMMARY_PLACE_COUNT },
      },
      { command: 'countTextByTag', call: (r) => r.countTextByTag(), sent: {} },
      {
        command: 'findPayloadsWithTextIn',
        call: (r) => r.findPayloadsWithTextIn('fr'),
        sent: { tag: 'fr' },
      },
    ];

    it.each(cases)('$command sends its command and answers with the reply', async (c) => {
      const { send, repository } = createRepository();
      send.mockResolvedValue(answer);

      await expect(c.call(repository)).resolves.toBe(answer);

      expect(send).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}${c.command}`, {
        sourceProjectId: SOURCE,
        projectId: PROJECT,
        ...c.sent,
      });
    });
  });

  it('applies through the host, reporting what the host applied and a clean draft', async () => {
    const { send, repository } = createRepository();
    const applied = {
      intent: 'edit',
      tokenAnalyses: { puts: [], deletes: ['a'] },
      tokenAnalysisLinks: { puts: [], deletes: ['l'] },
    };
    send.mockResolvedValue(applied);
    const changes = {
      intent: 'edit',
      tokenAnalyses: deleting([{ id: 'a', ...FIXTURE_STAMPS, surfaceText: 'a' }]),
    };

    await expect(repository.apply(changes)).resolves.toStrictEqual({ applied });

    expect(send).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}apply`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
      changes,
    });
  });

  it("sends the scope's update as the project's fields", async () => {
    const { send, repository } = createRepository();
    send.mockResolvedValue({ intent: 'rescope' });

    await repository.apply({
      intent: 'rescope',
      scope: { before: scopeRecordOf(emptyDraft(SOURCE)), after: SCOPE },
    });

    expect(send).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}apply`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
      changes: {
        intent: 'rescope',
        scope: {
          before: { analysisLanguages: [] },
          after: HOST_SCOPE,
        },
      },
    });
  });

  it("reports the project's fields that the host applied as the scope's record", async () => {
    const { send, repository } = createRepository();
    send.mockResolvedValue({ intent: 'rescope', scope: HOST_SCOPE });

    const { applied } = await repository.apply({
      intent: 'rescope',
      scope: { before: scopeRecordOf(emptyDraft(SOURCE)), after: SCOPE },
    });

    expect(applied).toStrictEqual({ intent: 'rescope', scope: SCOPE });
  });

  it('passes on the analysis languages that the host applied, when the changes alter them', async () => {
    const onLanguagesApplied = jest.fn(async () => {});
    const { send, repository } = createRepository(onLanguagesApplied);
    send.mockResolvedValue({
      intent: 'rescope',
      scope: { ...HOST_SCOPE, analysisLanguages: ['fr'] },
    });

    await repository.apply({
      intent: 'rescope',
      scope: { before: { ...SCOPE, analysisLanguages: ['de'] }, after: SCOPE },
    });

    expect(onLanguagesApplied).toHaveBeenCalledWith(['fr']);
  });

  it('passes on no analysis languages when the changes leave them alone', async () => {
    const onLanguagesApplied = jest.fn(async () => {});
    const { send, repository } = createRepository(onLanguagesApplied);
    send.mockResolvedValue({ intent: 'rescope', scope: HOST_SCOPE });

    await repository.apply({
      intent: 'rescope',
      scope: { before: { ...SCOPE, targetProjectId: 'other-target' }, after: SCOPE },
    });

    expect(onLanguagesApplied).not.toHaveBeenCalled();
  });

  it("refuses a scope's record of another source project, sending nothing", async () => {
    const { send, repository } = createRepository();
    const read = scopeRecordOf(emptyDraft(SOURCE));

    await expect(
      repository.apply({
        intent: 'rescope',
        scope: { before: read, after: { ...read, sourceProjectId: 'other-project' } },
      }),
    ).rejects.toThrow('source project other-project');

    expect(send).not.toHaveBeenCalled();
  });

  it("reads the scope's record from the project's fields", async () => {
    const { send, repository } = createRepository();
    send.mockResolvedValue(HOST_SCOPE);

    await expect(repository.getScope()).resolves.toStrictEqual(SCOPE);
    expect(send).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}getScope`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
    });
  });

  it("leaves out of the scope's record each field the project lacks", async () => {
    const { send, repository } = createRepository();
    send.mockResolvedValue({ analysisLanguages: ['en'] });

    await expect(repository.getScope()).resolves.toStrictEqual({
      sourceProjectId: SOURCE,
      modelVersion: CURRENT_MODEL_VERSION,
      analysisLanguages: ['en'],
    });
  });

  it("exports every record and the scope's record through one command, in a draft marked saved, and reads the whole draft the same way", async () => {
    const { send, repository } = createRepository();
    const analysis = { ...emptyAnalysis(), tokenAnalyses: [{ id: 'a' }] };
    send.mockResolvedValue({ scope: HOST_SCOPE, analysis });
    const draft = { ...SCOPE, analysis, dirty: false };

    await expect(repository.exportAll()).resolves.toStrictEqual({ draft, unreadableBooks: [] });
    expect(send).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}exportAll`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
    });
    await expect(repository.getWholeDraft()).resolves.toStrictEqual(draft);
  });

  it('reports no index differences, keeping no index', async () => {
    const { send, repository } = createRepository();

    await expect(repository.checkIndexes()).resolves.toStrictEqual([]);

    expect(send).not.toHaveBeenCalled();
  });

  it("reads the analysis's state from the project, with no anchor versions", async () => {
    const { send, repository } = createRepository();
    send.mockResolvedValue({ empty: false, hasFreeTranslations: true });

    await expect(repository.getState()).resolves.toStrictEqual({
      empty: false,
      hasFreeTranslations: true,
      anchoredVersions: {},
    });
    expect(send).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}getState`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
    });
  });

  it('keeps no draft', () => {
    expect(isDraftRepository(createRepository().repository)).toBe(false);
  });
});

describe('openHostProject', () => {
  const summary = makeProjectSummary({
    id: PROJECT,
    sourceProjectId: SOURCE,
    name: 'Draft one',
    description: 'Notes',
    targetProjectId: 'target-project',
    analysisLanguages: ['fr'],
  });

  it('stores the project on the host with its fields when the host stores none of its id', async () => {
    const send = jest.fn().mockResolvedValue([{ id: 'other-project' }]);

    await openHostProject(send, summary);

    expect(send).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}listProjects`, {
      sourceProjectId: SOURCE,
    });
    expect(send).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}createProject`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
      name: 'Draft one',
      description: 'Notes',
      targetProjectId: 'target-project',
      analysisLanguages: ['fr'],
    });
  });

  /** `summary` as the host lists it. */
  const HOSTED = {
    id: PROJECT,
    name: 'Draft one',
    description: 'Notes',
    targetProjectId: 'target-project',
  };

  it('stores nothing when the host stores the project already with its metadata', async () => {
    const send = jest.fn().mockResolvedValue([HOSTED]);

    await openHostProject(send, summary);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['name', 'Old name', 'Draft one'],
    ['description', 'Old notes', 'Notes'],
    ['targetProjectId', 'old-target', 'target-project'],
  ])("replaces the host's %s with the summary's when they differ", async (field, old, wanted) => {
    const send = jest.fn().mockResolvedValue([{ ...HOSTED, [field]: old }]);

    await openHostProject(send, summary);

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(`${REPOSITORY_COMMAND_PREFIX}updateProject`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
      [field]: wanted,
    });
  });

  it('clears each field on the host that the summary lacks', async () => {
    const send = jest.fn().mockResolvedValue([HOSTED]);

    await openHostProject(send, makeProjectSummary({ id: PROJECT, sourceProjectId: SOURCE }));

    expect(send).toHaveBeenLastCalledWith(`${REPOSITORY_COMMAND_PREFIX}updateProject`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
      // eslint-disable-next-line no-null/no-null
      name: null,
      // eslint-disable-next-line no-null/no-null
      description: null,
      // eslint-disable-next-line no-null/no-null
      targetProjectId: null,
    });
  });

  it("stores nothing when the host's nulls match the summary's absent fields", async () => {
    // eslint-disable-next-line no-null/no-null
    const send = jest.fn().mockResolvedValue([{ id: PROJECT, name: null, description: null }]);

    await openHostProject(send, makeProjectSummary({ id: PROJECT, sourceProjectId: SOURCE }));

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('opens a repository over the project in its source', async () => {
    const send = jest.fn().mockResolvedValue([HOSTED]);
    const repository = await openHostProject(send, summary);
    send.mockResolvedValue({ analysisLanguages: ['fr'] });

    await repository.getScope();

    expect(send).toHaveBeenLastCalledWith(`${REPOSITORY_COMMAND_PREFIX}getScope`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
    });
  });
});

describe('updateHostMetadata', () => {
  const summary = makeProjectSummary({ id: PROJECT, sourceProjectId: SOURCE, name: 'New name' });

  it("gives the host's project the summary's metadata", async () => {
    const send = jest.fn().mockResolvedValue([{ id: PROJECT, name: 'Old name' }]);

    await updateHostMetadata(send, summary);

    expect(send).toHaveBeenLastCalledWith(`${REPOSITORY_COMMAND_PREFIX}updateProject`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
      name: 'New name',
    });
  });

  it('stores nothing when the host stores no project of its id', async () => {
    const send = jest.fn().mockResolvedValue([{ id: 'other-project' }]);

    await updateHostMetadata(send, summary);

    expect(send).toHaveBeenCalledTimes(1);
  });
});
