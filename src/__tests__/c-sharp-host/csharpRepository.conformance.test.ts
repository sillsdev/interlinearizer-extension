/// <reference types="jest" />

import { mkdtempSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import type { TokenAnalysis } from 'interlinearizer';
import { AnalysisSessions } from '../../services/analysisSessions';
import type { ChangeBuffer } from '../../services/commands/changeBuffer';
import {
  CSharpRepository,
  openHostProject,
  REPOSITORY_COMMAND_PREFIX,
  type CommandSender,
} from '../../services/csharpRepository';
import { EditHistory } from '../../services/editHistory';
import type {
  ApplyResult,
  ChangeSet,
  DraftExport,
  ScopeRecord,
} from '../../types/analysis-repository';
import { scopeRecordOf } from '../../utils/change-set';
import {
  describeAnalysisRepositoryConformance,
  type ConformanceStore,
} from '../analysis-repository-conformance';
import {
  creating,
  deleting,
  FIXTURE_STAMPS,
  makeProjectSummary,
  makeTokenLink,
  updating,
} from '../test-helpers';
import { FakePapi } from './fake-papi';

let dataDirectory: string;
let papi: FakePapi;

beforeAll(async () => {
  dataDirectory = mkdtempSync(path.join(os.tmpdir(), 'i13r-conformance-'));
  papi = await FakePapi.start(dataDirectory);
}, 60_000);

afterAll(async () => {
  await papi.stop();
  rmSync(dataDirectory, { recursive: true, force: true });
});

/** The sources the current store had the host open, closed after its test. */
let opened: Set<string>;

afterEach(async () => {
  await Promise.all(
    [...opened].map((sourceProjectId) =>
      papi.invoke(`command:${REPOSITORY_COMMAND_PREFIX}closeSource`, { sourceProjectId }),
    ),
  );
});

let storeCount = 0;

/** `scope`, under the source project `to` when it names `from`. */
function renamed<T extends ScopeRecord>(scope: T, from: string, to: string): T {
  return scope.sourceProjectId === from ? { ...scope, sourceProjectId: to } : scope;
}

/**
 * A repository over a source on the host, whose scope records carry the source id that the test
 * uses instead of the host's.
 */
class RenamedSource extends CSharpRepository {
  constructor(
    send: CommandSender,
    private readonly sourceOnHost: string,
    projectId: string,
    private readonly sourceInTest: string,
  ) {
    super(send, sourceOnHost, projectId);
  }

  override async getScope(): Promise<ScopeRecord> {
    return renamed(await super.getScope(), this.sourceOnHost, this.sourceInTest);
  }

  override async exportAll(): Promise<DraftExport> {
    const { draft, ...rest } = await super.exportAll();
    return { ...rest, draft: renamed(draft, this.sourceOnHost, this.sourceInTest) };
  }

  override async apply({ scope, ...records }: ChangeSet): Promise<ApplyResult> {
    const { sourceOnHost, sourceInTest } = this;
    const result = await super.apply({
      ...records,
      ...(scope && {
        scope: {
          before: renamed(scope.before, sourceInTest, sourceOnHost),
          after: renamed(scope.after, sourceInTest, sourceOnHost),
        },
      }),
    });
    const appliedScope = result.applied.scope;
    return appliedScope
      ? {
          ...result,
          applied: {
            ...result.applied,
            scope: renamed(appliedScope, sourceOnHost, sourceInTest),
          },
        }
      : result;
  }
}

/**
 * One store of host projects. The host keeps a database per source for the life of the run. Each
 * store names its sources after itself, so no store sees what an earlier one stored. Its
 * repositories name the sources as the test does. Each source holds one project, under an id minted
 * for it, because the host's project ids are GUIDs.
 */
function createStore(): ConformanceStore {
  storeCount += 1;
  const store = storeCount;
  const sourceOnHost = (sourceProjectId: string) => `store-${store}-${sourceProjectId}`;
  const storeOpened = new Set<string>();
  opened = storeOpened;
  const projectIds = new Map<string, string>();
  const open = async (sourceProjectId: string) => {
    const source = sourceOnHost(sourceProjectId);
    let projectId = projectIds.get(source);
    if (projectId === undefined) {
      projectId = crypto.randomUUID();
      projectIds.set(source, projectId);
      await papi.invoke(`command:${REPOSITORY_COMMAND_PREFIX}createProject`, {
        sourceProjectId: source,
        projectId,
      });
      storeOpened.add(source);
    }
    return new RenamedSource(
      (command, args) => papi.invoke(`command:${command}`, args),
      source,
      projectId,
      sourceProjectId,
    );
  };
  return {
    open,
    seed: async (sourceProjectId, draft) => {
      const { analysis } = draft;
      const repository = await open(sourceProjectId);
      await repository.apply({
        intent: 'seed',
        scope: { before: await repository.getScope(), after: scopeRecordOf(draft) },
        segmentAnalyses: creating(analysis.segmentAnalyses),
        segmentAnalysisLinks: creating(analysis.segmentAnalysisLinks),
        tokenAnalyses: creating(analysis.tokenAnalyses),
        tokenAnalysisLinks: creating(analysis.tokenAnalysisLinks),
        phraseAnalyses: creating(analysis.phraseAnalyses),
        phraseAnalysisLinks: creating(analysis.phraseAnalysisLinks),
      });
    },
    readAll: async (sourceProjectId) => (await (await open(sourceProjectId)).exportAll()).draft,
  };
}

describeAnalysisRepositoryConformance('CSharpRepository', ['scope', 'undo'], createStore);

describe('EditHistory over CSharpRepository', () => {
  const analysis: TokenAnalysis = {
    id: crypto.randomUUID(),
    ...FIXTURE_STAMPS,
    surfaceText: 'beginning',
    gloss: { en: 'start' },
  };
  const link = makeTokenLink(analysis.id, 'GEN 1:1:9', { id: crypto.randomUUID() });
  const glossing: ChangeSet = {
    intent: 'gloss',
    tokenAnalyses: updating({ before: analysis, after: { ...analysis, gloss: { en: 'origin' } } }),
  };

  /** A history over a host project holding `analysis` and `link`. */
  async function overLinkedAnalysis() {
    const store = createStore();
    const repository = await store.open('source');
    await repository.apply({
      intent: 'seed',
      tokenAnalyses: creating([analysis]),
      tokenAnalysisLinks: creating([link]),
    });
    return { history: new EditHistory(repository), repository };
  }

  it('undoes an edit, returning the analysis as it was', async () => {
    const { history, repository } = await overLinkedAnalysis();
    await history.apply(glossing);

    await history.undo();

    const [stored] = await repository.getTokenAnalyses([analysis.id]);
    expect(stored.gloss).toStrictEqual({ en: 'start' });
  });

  it('reports an undo as leaving the draft saved', async () => {
    const { history } = await overLinkedAnalysis();
    await history.apply(glossing);

    await expect(history.undo()).resolves.toMatchObject({ dirty: false });
  });

  it('redoes an undone edit', async () => {
    const { history, repository } = await overLinkedAnalysis();
    await history.apply(glossing);
    await history.undo();

    await history.redo();

    const [stored] = await repository.getTokenAnalyses([analysis.id]);
    expect(stored.gloss).toStrictEqual({ en: 'origin' });
  });

  it('undoes an analysis delete, bringing back the links it took', async () => {
    const { history, repository } = await overLinkedAnalysis();
    await history.apply({ intent: 'delete', tokenAnalyses: deleting([analysis]) });

    await history.undo();

    const { tokenAnalysisLinks } = await repository.findLinksToAnalyses([analysis.id]);
    expect(tokenAnalysisLinks.map(({ id }) => id)).toStrictEqual([link.id]);
  });
});

describe('AnalysisSessions over the C# store', () => {
  const analysis: TokenAnalysis = {
    id: crypto.randomUUID(),
    ...FIXTURE_STAMPS,
    surfaceText: 'beginning',
    gloss: { en: 'start' },
  };
  const link = makeTokenLink(analysis.id, 'GEN 1:1:9', { id: crypto.randomUUID() });
  const glossing = async (buffer: ChangeBuffer) =>
    buffer.update('tokenAnalyses', analysis, { ...analysis, gloss: { en: 'origin' } });
  let sourceCount = 0;

  /**
   * A session on a new host project holding `analysis` and `link`. A second repository over the
   * project stands in for a teammate.
   */
  async function sessionOnHost() {
    sourceCount += 1;
    const sourceProjectId = `session-${sourceCount}`;
    opened = new Set([sourceProjectId]);
    const project = makeProjectSummary({ id: crypto.randomUUID(), sourceProjectId });
    const send: CommandSender = (command, args) => papi.invoke(`command:${command}`, args);
    const teammate = await openHostProject(send, project);
    await teammate.apply({
      intent: 'seed',
      tokenAnalyses: creating([analysis]),
      tokenAnalysisLinks: creating([link]),
    });
    const sessions = new AnalysisSessions({
      findProject: async () => project,
      createProject: async () => {
        throw new Error('no projects created here');
      },
      openDraftRepository: () => {
        throw new Error('no drafts here');
      },
      releaseDraftRepository: async () => {},
      isStoreProject: async () => false,
      openPt9ImportRepository: () => {
        throw new Error('no imports here');
      },
      openCSharpRepository: (summary) => openHostProject(send, summary),
      releaseCSharpSource: async () => {},
      getInterfaceLanguages: async () => ['en'],
      startTextRead: async () => {},
      stopTextRead: async () => {},
      holdTextRead: () => {},
      heldBook: () => undefined,
      getOpenVerseBook: async () => undefined,
      reportChange: () => {},
    });
    sessions.setCSharpStore(true);
    const { sessionId } = await sessions.open(sourceProjectId, project.id);
    return { sessions, sessionId, teammate };
  }

  async function storedAnalysis(teammate: CSharpRepository) {
    const [stored] = await teammate.getTokenAnalyses([analysis.id]);
    return stored;
  }

  it('undoes an edit', async () => {
    const { sessions, sessionId, teammate } = await sessionOnHost();
    await sessions.edit(sessionId, 'gloss', glossing);
    await expect(storedAnalysis(teammate)).resolves.toMatchObject({ gloss: { en: 'origin' } });

    await sessions.undo(sessionId);

    await expect(storedAnalysis(teammate)).resolves.toMatchObject({ gloss: { en: 'start' } });
  });

  it('redoes an undone edit', async () => {
    const { sessions, sessionId, teammate } = await sessionOnHost();
    await sessions.edit(sessionId, 'gloss', glossing);
    await sessions.undo(sessionId);

    await sessions.redo(sessionId);

    await expect(storedAnalysis(teammate)).resolves.toMatchObject({ gloss: { en: 'origin' } });
  });

  it("undoes only the fields that its edit changed, keeping a teammate's later commit", async () => {
    const { sessions, sessionId, teammate } = await sessionOnHost();
    await sessions.edit(sessionId, 'gloss', glossing);
    const glossed = await storedAnalysis(teammate);
    await teammate.apply({
      intent: 'tag',
      tokenAnalyses: updating({ before: glossed, after: { ...glossed, pos: 'noun' } }),
    });

    await sessions.undo(sessionId);

    await expect(storedAnalysis(teammate)).resolves.toMatchObject({
      gloss: { en: 'start' },
      pos: 'noun',
    });
  });
});
