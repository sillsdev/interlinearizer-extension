import type { TextAnalysis } from 'interlinearizer';
import { CSharpRepository, REPOSITORY_COMMAND_PREFIX } from '../../services/csharpRepository';
import type { AnalysisRepository, ScopeRecord } from '../../types/analysis-repository';
import { emptyAnalysis, emptyDraft } from '../../types/empty-factories';
import { CURRENT_MODEL_VERSION } from '../../types/model-version';
import { scopeRecordOf } from '../../utils/change-set';
import { deleting, FIXTURE_STAMPS, makeTokenLink } from '../test-helpers';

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

function createRepository() {
  const send = jest.fn();
  return { send, repository: new CSharpRepository(send, SOURCE, PROJECT) };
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
        call: (r) => r.findLinksToAnalyses(['a']),
        sent: { ids: ['a'] },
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

    await expect(repository.apply(changes)).resolves.toStrictEqual({
      applied,
      wasDirty: false,
      dirty: false,
    });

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

  it('summarizes the token analyses from every record the host holds', async () => {
    const { send, repository } = createRepository();
    const analysis: TextAnalysis = {
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'a', surfaceText: 'and' }],
      tokenAnalysisLinks: [makeTokenLink('a', 'GEN 1:1:0', { surfaceText: 'and' })],
    };
    send.mockResolvedValue(analysis);

    await expect(repository.summarizeTokenAnalyses()).resolves.toStrictEqual([
      {
        analysis: analysis.tokenAnalyses[0],
        approvalsByBook: { GEN: 1 },
        staleByBook: {},
        firstApprovals: ['GEN 1:1:0'],
        firstStale: [],
      },
    ]);
    expect(send).toHaveBeenCalledWith(`${REPOSITORY_COMMAND_PREFIX}readAll`, {
      sourceProjectId: SOURCE,
      projectId: PROJECT,
    });
  });

  it('counts the text in each language over every record the host holds', async () => {
    const { send, repository } = createRepository();
    send.mockResolvedValue({
      ...emptyAnalysis(),
      tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'a', surfaceText: 'and', gloss: { en: 'and' } }],
    });

    await expect(repository.countTextByTag()).resolves.toStrictEqual({
      en: { glosses: 1, freeTranslations: 0 },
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

  it('marks the draft clean without asking the host, since every apply is stored', async () => {
    const { send, repository } = createRepository();

    await expect(repository.markClean()).resolves.toBeUndefined();

    expect(send).not.toHaveBeenCalled();
  });

  const unsupported: { method: string; call: (r: AnalysisRepository) => Promise<unknown> }[] = [
    { method: 'exportForCopy', call: (r) => r.exportForCopy() },
    { method: 'getDraftState', call: (r) => r.getDraftState() },
    { method: 'findUnlinkedPayloads', call: (r) => r.findUnlinkedPayloads() },
  ];

  it.each(unsupported)('$method throws, since the host stores no draft record', async (c) => {
    const { send, repository } = createRepository();

    await expect(c.call(repository)).rejects.toThrow(`${c.method} is not supported`);

    expect(send).not.toHaveBeenCalled();
  });
});
