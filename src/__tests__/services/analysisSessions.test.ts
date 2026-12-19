/// <reference types="jest" />

import type {
  Book,
  DraftProject,
  InterlinearProject,
  SegmentationDelta,
  SessionAnalysisChange,
  TextAnalysis,
} from 'interlinearizer';
import {
  AnalysisSessions,
  type SessionHost,
  UNDETERMINED_LANGUAGE,
} from '../../services/analysisSessions';
import { ApprovalRuleError } from '../../services/commands/approvalRule';
import type { ChangeBuffer } from '../../services/commands/changeBuffer';
import { DraftRepository } from '../../services/draftRepository';
import type { EditOptions } from '../../services/editHistory';
import { Pt9ImportRepository } from '../../services/pt9ImportRepository';
import { StoreOffError } from '../../types/store-off-error';
import { draftAnalysisKey, draftKey } from '../../services/storageKeys';
import * as sessionPages from '../../services/sessionPages';
import type { AnalysisRepository } from '../../types/analysis-repository';
import { LinkedAnalysisDeleteError } from '../../types/linked-analysis-delete-error';
import { ReadOnlyAnalysisError } from '../../types/read-only-analysis-error';
import { emptyAnalysis, emptyDraft } from '../../types/empty-factories';
import {
  toProjectSummary,
  type InterlinearProjectSummary,
} from '../../types/interlinear-project-summary';
import { CURRENT_MODEL_VERSION } from '../../types/model-version';
import {
  creating,
  FIXTURE_STAMPS,
  updating,
  makeStubProject,
  makeTokenLink,
  makeVerseBook,
  memoryStorage,
  seedRepository,
  silentLogger,
  tokenRefOf,
} from '../test-helpers';

const SOURCE = 'src-project';
const OTHER_SOURCE = 'other-project';

const FREE_TRANSLATED: TextAnalysis = {
  ...emptyAnalysis(),
  segmentAnalyses: [
    {
      id: 'sa-1',
      ...FIXTURE_STAMPS,
      surfaceText: 'In the beginning',
      freeTranslation: { en: 'At first' },
    },
  ],
};

function makeImport(overrides: Partial<InterlinearProject> = {}): InterlinearProject {
  return {
    ...makeStubProject('import-id'),
    pt9Import: { fileHashes: {}, importedAt: '2026-02-01T00:00:00.000Z' },
    ...overrides,
  };
}

/** Sessions over drafts in memory and over `projects`, with the host they reach them through. */
function makeSessions(projects: InterlinearProject[] = []) {
  const { storage } = memoryStorage();
  const logger = silentLogger();
  const host = {
    findProject: jest.fn(async (sourceProjectId: string, interlinearProjectId: string) => {
      const project = projects.find(
        ({ id, sourceProjectId: source }) =>
          id === interlinearProjectId && source === sourceProjectId,
      );
      return project && toProjectSummary(project);
    }),
    createProject: jest.fn(async (sourceProjectId: string, analysisLanguages: string[]) =>
      toProjectSummary({ ...makeStubProject('created'), sourceProjectId, analysisLanguages }),
    ),
    openDraftRepository: jest.fn(
      (sourceProjectId: string) => new DraftRepository(storage, sourceProjectId, logger),
    ),
    releaseDraftRepository: jest.fn<Promise<void>, [string]>(async () => {}),
    isStoreProject: jest.fn<Promise<boolean>, [string]>(async () => false),
    openPt9ImportRepository: jest.fn(
      (interlinearProjectId: string) =>
        new Pt9ImportRepository(
          interlinearProjectId,
          async () => {
            const project = projects.find(({ id }) => id === interlinearProjectId);
            return project && JSON.parse(JSON.stringify(project));
          },
          () => 0,
        ),
    ),
    openCSharpRepository: jest.fn<Promise<AnalysisRepository>, [InterlinearProjectSummary]>(),
    releaseCSharpSource: jest.fn<Promise<void>, [string]>(async () => {}),
    getInterfaceLanguages: jest.fn(async (): Promise<string[]> => []),
    startTextRead: jest.fn<Promise<void>, [string]>(async () => {}),
    stopTextRead: jest.fn<Promise<void>, [string]>(async () => {}),
    holdTextRead: jest.fn<void, [string, Promise<unknown>]>(),
    heldBook: jest.fn<Book | undefined, [string, string, SegmentationDelta | undefined]>(
      () => undefined,
    ),
    getOpenVerseBook: jest.fn<Promise<Book | undefined>, [string, string]>(async () => undefined),
    reportChange: jest.fn<void, [SessionAnalysisChange]>(),
  } satisfies SessionHost;
  const seedDraft = (draft: DraftProject) =>
    seedRepository(new DraftRepository(storage, draft.sourceProjectId, logger), draft);
  return { host, sessions: new AnalysisSessions(host), seedDraft, storage };
}

/** A promise a test settles when it chooses. */
function deferred() {
  let settle: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: () => settle() };
}

/** Lets every already-settled promise's callbacks run. */
const flushPromises = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

describe('AnalysisSessions', () => {
  describe('open', () => {
    it('opens an editable session on a draft', async () => {
      const { host, sessions, seedDraft } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysisLanguages: ['en'] });

      const opened = await sessions.open(SOURCE);

      expect(opened).toStrictEqual({
        sessionId: expect.any(String),
        readOnly: false,
        hasFreeTranslations: false,
        projectMissing: false,
        unreadableBooks: [],
        onCSharpStore: false,
        projectsOpenOnCSharpStore: false,
      });
      expect(host.openDraftRepository).toHaveBeenCalledWith(SOURCE);
      await expect(sessions.run(opened.sessionId, async ({ scope }) => scope)).resolves.toEqual({
        kind: 'draft',
        sourceProjectId: SOURCE,
      });
    });

    it('names the books whose stored analysis could not be read', async () => {
      const { sessions, seedDraft, storage } = makeSessions();
      await seedDraft({
        ...emptyDraft(SOURCE),
        analysisLanguages: ['en'],
        analysis: {
          ...emptyAnalysis(),
          tokenAnalyses: [{ id: 'ta-in', ...FIXTURE_STAMPS, surfaceText: 'In' }],
          tokenAnalysisLinks: [makeTokenLink('ta-in', 'GEN 1:1:0')],
        },
      });
      await storage.write(draftAnalysisKey(SOURCE, 'GEN'), 'not json');

      const opened = await sessions.open(SOURCE);

      expect(opened.unreadableBooks).toStrictEqual(['GEN']);
    });

    it("builds the repository's indexes once it opens, without waiting for a command", async () => {
      const { host, sessions } = makeSessions();
      const getScope = jest.spyOn(DraftRepository.prototype, 'getScope');

      await sessions.open(SOURCE);
      await flushPromises();

      expect(getScope).toHaveBeenCalledTimes(1);
      expect(host.openDraftRepository).toHaveBeenCalledTimes(1);
    });

    it('refuses to open when reading the draft fails, leaving the source with no session', async () => {
      const { sessions } = makeSessions();
      jest
        .spyOn(DraftRepository.prototype, 'getDraftState')
        .mockRejectedValue(new Error('storage is gone'));

      await expect(sessions.open(SOURCE)).rejects.toThrow('storage is gone');
      expect(sessions.sessionIdFor(SOURCE)).toBeUndefined();
    });

    it('reports a free translation in the draft', async () => {
      const { sessions, seedDraft } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysis: FREE_TRANSLATED });

      await expect(sessions.open(SOURCE)).resolves.toMatchObject({ hasFreeTranslations: true });
    });

    it('opens a draft with the interlinear project it saves to, reading the draft', async () => {
      const { sessions } = makeSessions([{ ...makeStubProject(), analysis: FREE_TRANSLATED }]);

      const opened = await sessions.open(SOURCE, 'proj-id');

      expect(opened).toMatchObject({ readOnly: false, hasFreeTranslations: false });
      await expect(sessions.run(opened.sessionId, async ({ scope }) => scope)).resolves.toEqual({
        kind: 'draft',
        sourceProjectId: SOURCE,
        interlinearProjectId: 'proj-id',
      });
    });

    it('opens a Paratext 9 import read-only, reading its analysis', async () => {
      const { host, sessions } = makeSessions([makeImport({ analysis: FREE_TRANSLATED })]);

      const opened = await sessions.open(SOURCE, undefined, 'import-id');

      expect(opened).toMatchObject({ readOnly: true, hasFreeTranslations: true });
      expect(host.openDraftRepository).not.toHaveBeenCalled();
      await expect(sessions.run(opened.sessionId, async ({ scope }) => scope)).resolves.toEqual({
        kind: 'pt9Import',
        sourceProjectId: SOURCE,
        interlinearProjectId: 'import-id',
      });
    });

    it('starts on the first analysis language its draft lists', async () => {
      const { host, sessions, seedDraft } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysisLanguages: ['fr', 'en'] });

      const { sessionId } = await sessions.open(SOURCE);

      await expect(
        sessions.run(sessionId, async ({ analysisLanguage }) => analysisLanguage),
      ).resolves.toBe('fr');
      expect(host.getInterfaceLanguages).not.toHaveBeenCalled();
    });

    it('starts on the first interface language when its draft lists none', async () => {
      const { host, sessions } = makeSessions();
      host.getInterfaceLanguages.mockResolvedValue(['de', 'en']);

      const { sessionId } = await sessions.open(SOURCE);

      await expect(
        sessions.run(sessionId, async ({ analysisLanguage }) => analysisLanguage),
      ).resolves.toBe('de');
    });

    it('starts on the undetermined language when neither its draft nor the platform lists one', async () => {
      const { sessions } = makeSessions();

      const { sessionId } = await sessions.open(SOURCE);

      await expect(
        sessions.run(sessionId, async ({ analysisLanguage }) => analysisLanguage),
      ).resolves.toBe(UNDETERMINED_LANGUAGE);
    });

    it("closes the source's earlier session, releasing its draft before reopening it", async () => {
      const { host, sessions } = makeSessions();
      const earlier = await sessions.open(SOURCE);

      const later = await sessions.open(SOURCE);

      await expect(sessions.run(earlier.sessionId, async () => {})).rejects.toThrow(
        `no session ${earlier.sessionId} is open`,
      );
      await expect(sessions.run(later.sessionId, async () => 'ran')).resolves.toBe('ran');
      expect(host.releaseDraftRepository).toHaveBeenCalledTimes(1);
      expect(host.releaseDraftRepository.mock.invocationCallOrder[0]).toBeLessThan(
        host.openDraftRepository.mock.invocationCallOrder[1],
      );
    });

    it("refuses to edit or start the text read of the source's earlier session", async () => {
      const { sessions } = makeSessions();
      const earlier = await sessions.open(SOURCE);

      await sessions.open(SOURCE);

      await expect(sessions.runEdit(earlier.sessionId, async () => {})).rejects.toThrow(
        `no session ${earlier.sessionId} is open`,
      );
      await expect(sessions.startTextRead(earlier.sessionId)).rejects.toThrow(
        `no session ${earlier.sessionId} is open`,
      );
    });

    it('reopens a source on what storage holds', async () => {
      const { sessions, seedDraft } = makeSessions();
      await sessions.open(SOURCE);
      await seedDraft({ ...emptyDraft(SOURCE), analysis: FREE_TRANSLATED });

      await expect(sessions.open(SOURCE)).resolves.toMatchObject({ hasFreeTranslations: true });
    });

    it("waits for the earlier session's commands before reopening the source", async () => {
      const { host, sessions } = makeSessions();
      const earlier = await sessions.open(SOURCE);
      const command = deferred();
      const running = sessions.run(earlier.sessionId, () => command.promise);

      const reopening = sessions.open(SOURCE);
      await flushPromises();

      expect(host.openDraftRepository).toHaveBeenCalledTimes(1);
      command.resolve();
      await running;
      await expect(reopening).resolves.toMatchObject({ readOnly: false });
      expect(host.openDraftRepository).toHaveBeenCalledTimes(2);
    });

    it('leaves the source with no session when the replacing open fails', async () => {
      const { sessions, storage } = makeSessions();
      const earlier = await sessions.open(SOURCE);
      await storage.write(
        draftKey(SOURCE),
        JSON.stringify({ ...emptyDraft(SOURCE), modelVersion: CURRENT_MODEL_VERSION + 1 }),
      );

      await expect(sessions.open(SOURCE)).rejects.toThrow('newer than this build supports');
      await expect(sessions.run(earlier.sessionId, async () => {})).rejects.toThrow(
        `no session ${earlier.sessionId} is open`,
      );
    });

    it('keeps the sessions of different source projects open together', async () => {
      const { host, sessions } = makeSessions();

      const first = await sessions.open(SOURCE);
      const second = await sessions.open(OTHER_SOURCE);

      await expect(sessions.run(first.sessionId, async () => 'first')).resolves.toBe('first');
      await expect(sessions.run(second.sessionId, async () => 'second')).resolves.toBe('second');
      expect(host.releaseDraftRepository).not.toHaveBeenCalled();
    });
  });

  describe('close', () => {
    it('refuses every command sent after it', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const closing = sessions.close(sessionId);

      await expect(sessions.run(sessionId, async () => {})).rejects.toThrow(
        `no session ${sessionId} is open`,
      );
      await closing;
    });

    it('releases the draft once the commands sent before it settle', async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      const command = deferred();
      const running = sessions.run(sessionId, () => command.promise);

      const closing = sessions.close(sessionId);
      await flushPromises();

      expect(host.releaseDraftRepository).not.toHaveBeenCalled();
      command.resolve();
      await running;
      await closing;
      expect(host.releaseDraftRepository).toHaveBeenCalledWith(SOURCE);
    });

    it("releases no draft for a Paratext 9 import's session", async () => {
      const { host, sessions } = makeSessions([makeImport()]);
      const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');

      await sessions.close(sessionId);

      expect(host.releaseDraftRepository).not.toHaveBeenCalled();
    });

    it('does nothing for a session that is not open', async () => {
      const { host, sessions } = makeSessions();

      await sessions.close('not-a-session');

      expect(host.releaseDraftRepository).not.toHaveBeenCalled();
    });

    it('releases once when sent twice', async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await Promise.all([sessions.close(sessionId), sessions.close(sessionId)]);

      expect(host.releaseDraftRepository).toHaveBeenCalledTimes(1);
    });

    it('rejects every close sent twice when the release fails', async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      host.releaseDraftRepository.mockRejectedValue(new Error('release failed'));

      const results = await Promise.allSettled([
        sessions.close(sessionId),
        sessions.close(sessionId),
      ]);

      expect(results).toEqual([
        { status: 'rejected', reason: new Error('release failed') },
        { status: 'rejected', reason: new Error('release failed') },
      ]);
    });

    it('releases once when sent before a replacing open takes its turn', async () => {
      const { host, sessions } = makeSessions();
      const earlier = await sessions.open(SOURCE);

      const reopening = sessions.open(SOURCE);
      const closing = sessions.close(earlier.sessionId);
      const later = await reopening;
      await closing;

      expect(host.releaseDraftRepository).toHaveBeenCalledTimes(1);
      await expect(sessions.run(later.sessionId, async () => 'ran')).resolves.toBe('ran');
    });
  });

  describe('closeAndRun', () => {
    it("closes the source's session, releasing its draft, before the step runs", async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await sessions.closeAndRun(SOURCE, async () => {
        expect(host.releaseDraftRepository).toHaveBeenCalledWith(SOURCE);
      });

      await expect(sessions.run(sessionId, async () => {})).rejects.toThrow(
        `no session ${sessionId} is open`,
      );
    });

    it('runs the step for a source with no session open, answering what it answers', async () => {
      const { host, sessions } = makeSessions();

      await expect(sessions.closeAndRun(SOURCE, async () => 'ran')).resolves.toBe('ran');
      expect(host.releaseDraftRepository).not.toHaveBeenCalled();
    });

    it('releases once when a close is sent before it takes its turn', async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const running = sessions.closeAndRun(SOURCE, async () => {});
      const closing = sessions.close(sessionId);
      await Promise.all([running, closing]);

      expect(host.releaseDraftRepository).toHaveBeenCalledTimes(1);
    });

    it('opens a session sent meanwhile on what the step leaves stored', async () => {
      const { sessions, seedDraft, storage } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysisLanguages: ['en'] });
      const step = deferred();

      const running = sessions.closeAndRun(SOURCE, async () => {
        await step.promise;
        await new DraftRepository(storage, SOURCE, silentLogger()).startOver({
          ...emptyDraft(SOURCE),
          analysisLanguages: ['fr'],
        });
      });
      const opening = sessions.open(SOURCE);
      step.resolve();
      await running;
      const { sessionId } = await opening;

      await expect(
        sessions.run(sessionId, (session) => session.repository.getScope()),
      ).resolves.toMatchObject({ analysisLanguages: ['fr'] });
    });
  });

  describe('closeAll', () => {
    it('closes every open session', async () => {
      const { host, sessions } = makeSessions();
      const first = await sessions.open(SOURCE);
      const second = await sessions.open(OTHER_SOURCE);

      await sessions.closeAll();

      await expect(sessions.run(first.sessionId, async () => {})).rejects.toThrow();
      await expect(sessions.run(second.sessionId, async () => {})).rejects.toThrow();
      expect(host.releaseDraftRepository).toHaveBeenCalledWith(SOURCE);
      expect(host.releaseDraftRepository).toHaveBeenCalledWith(OTHER_SOURCE);
    });

    it('closes a session whose open is still underway', async () => {
      const { host, sessions } = makeSessions();
      const languages = deferred();
      host.getInterfaceLanguages.mockImplementation(async () => {
        await languages.promise;
        return [];
      });
      const opening = sessions.open(SOURCE);
      await flushPromises();

      const closing = sessions.closeAll();
      languages.resolve();
      const { sessionId } = await opening;
      await closing;

      await expect(sessions.run(sessionId, async () => {})).rejects.toThrow(
        `no session ${sessionId} is open`,
      );
      expect(host.releaseDraftRepository).toHaveBeenCalledWith(SOURCE);
    });

    it('rejects only once every other session has closed', async () => {
      const { host, sessions } = makeSessions();
      await sessions.open(SOURCE);
      await sessions.open(OTHER_SOURCE);
      const otherRelease = deferred();
      host.releaseDraftRepository.mockImplementation(async (sourceProjectId) => {
        if (sourceProjectId === SOURCE) throw new Error('release failed');
        await otherRelease.promise;
      });
      let settled = false;
      const closing = sessions.closeAll().finally(() => {
        settled = true;
      });
      await flushPromises();

      expect(settled).toBe(false);
      otherRelease.resolve();
      await expect(closing).rejects.toThrow('release failed');
    });
  });

  describe('run', () => {
    it('runs commands one at a time, in the order they were sent', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      const steps: string[] = [];
      const first = deferred();

      const running = Promise.all([
        sessions.run(sessionId, async () => {
          steps.push('first started');
          await first.promise;
          steps.push('first ended');
        }),
        sessions.run(sessionId, async () => {
          steps.push('second ran');
        }),
      ]);
      await flushPromises();
      first.resolve();
      await running;

      expect(steps).toStrictEqual(['first started', 'first ended', 'second ran']);
    });

    it('runs later commands after one fails', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const failing = sessions.run(sessionId, async () => {
        throw new Error('command failed');
      });
      const later = sessions.run(sessionId, async () => 'ran');

      await expect(failing).rejects.toThrow('command failed');
      await expect(later).resolves.toBe('ran');
    });

    it('refuses a session that is not open', async () => {
      const { sessions } = makeSessions();

      await expect(sessions.run('not-a-session', async () => {})).rejects.toThrow(
        'no session not-a-session is open',
      );
    });
  });

  describe('runEdit', () => {
    it("refuses an edit on a Paratext 9 import's session without running it", async () => {
      const { sessions } = makeSessions([makeImport()]);
      const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');
      const edit = jest.fn(async () => {});

      await expect(sessions.runEdit(sessionId, edit)).rejects.toThrow(ReadOnlyAnalysisError);
      expect(edit).not.toHaveBeenCalled();
    });

    it("runs an edit on a draft's session", async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await expect(sessions.runEdit(sessionId, async () => 'edited')).resolves.toBe('edited');
    });

    it("holds the source's whole-text read until the edit settles", async () => {
      const { sessions, host } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const editing = sessions.runEdit(sessionId, async () => {});

      expect(host.holdTextRead).toHaveBeenCalledWith(SOURCE, editing);
      await editing;
    });

    it('holds no read for an edit it refuses', async () => {
      const { sessions, host } = makeSessions([makeImport()]);
      const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');

      await expect(sessions.runEdit(sessionId, async () => {})).rejects.toThrow(
        ReadOnlyAnalysisError,
      );

      expect(host.holdTextRead).not.toHaveBeenCalled();
    });

    it('holds no read for a session that is not open', async () => {
      const { sessions, host } = makeSessions();

      await expect(sessions.runEdit('not-a-session', async () => {})).rejects.toThrow(
        'no session not-a-session is open',
      );

      expect(host.holdTextRead).not.toHaveBeenCalled();
    });

    it('refuses a session that is not open', async () => {
      const { sessions } = makeSessions();

      await expect(sessions.runEdit('not-a-session', async () => {})).rejects.toThrow(
        'no session not-a-session is open',
      );
    });
  });

  describe('undo and redo', () => {
    const creatingPayload = (id: string) => ({
      intent: `put ${id}`,
      tokenAnalyses: creating([{ id, ...FIXTURE_STAMPS, surfaceText: id }]),
    });

    /** The ids of the token payloads the source project's stored draft holds. */
    async function storedIds(storage: ReturnType<typeof makeSessions>['storage']) {
      const { draft } = await new DraftRepository(storage, SOURCE, silentLogger()).exportAll();
      return draft.analysis.tokenAnalyses.map(({ id }) => id);
    }

    it("undoes and redoes an edit applied through the session's history", async () => {
      const { sessions, storage } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.runEdit(sessionId, (session) => session.history.apply(creatingPayload('a')));

      await expect(sessions.undo(sessionId)).resolves.toMatchObject({
        changes: { intent: 'put a', tokenAnalyses: { puts: [], deletes: ['a'] } },
      });
      await expect(storedIds(storage)).resolves.toStrictEqual([]);
      await expect(sessions.redo(sessionId)).resolves.toMatchObject({
        changes: {
          intent: 'put a',
          tokenAnalyses: { puts: [{ id: 'a', ...FIXTURE_STAMPS, surfaceText: 'a' }], deletes: [] },
        },
      });
      await expect(storedIds(storage)).resolves.toStrictEqual(['a']);
    });

    it('starts a reopened source with nothing to undo', async () => {
      const { sessions } = makeSessions();
      const earlier = await sessions.open(SOURCE);
      await sessions.runEdit(earlier.sessionId, (session) =>
        session.history.apply(creatingPayload('a')),
      );

      const { sessionId } = await sessions.open(SOURCE);

      await expect(sessions.undo(sessionId)).resolves.toBeUndefined();
    });

    it("refuses an undo on a Paratext 9 import's session", async () => {
      const { sessions } = makeSessions([makeImport()]);
      const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');

      await expect(sessions.undo(sessionId)).rejects.toThrow(ReadOnlyAnalysisError);
    });

    it("refuses a redo on a Paratext 9 import's session", async () => {
      const { sessions } = makeSessions([makeImport()]);
      const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');

      await expect(sessions.redo(sessionId)).rejects.toThrow(ReadOnlyAnalysisError);
    });
  });

  describe('edit', () => {
    const payload = (id: string) => ({ id, ...FIXTURE_STAMPS, surfaceText: id });
    const approvedLink = (id: string) => ({
      id,
      analysisId: 'a',
      ...FIXTURE_STAMPS,
      status: 'approved' as const,
      token: { tokenRef: 'GEN 1:1:0', surfaceText: 'a' },
    });

    /** The source project's draft as stored. */
    const stored = async (storage: ReturnType<typeof makeSessions>['storage']) =>
      (await new DraftRepository(storage, SOURCE, silentLogger()).exportAll()).draft;

    it('applies what the command stages as one undo step, marking the draft dirty', async () => {
      const { sessions, storage } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const { changes } = await sessions.edit(sessionId, 'add', async (buffer) => {
        buffer.create('tokenAnalyses', payload('a'));
        buffer.create('tokenAnalyses', payload('b'));
      });

      expect(changes).toMatchObject({ intent: 'add' });
      await expect(stored(storage)).resolves.toMatchObject({
        dirty: true,
        analysis: { tokenAnalyses: [payload('a'), payload('b')] },
      });
      await sessions.undo(sessionId);
      await expect(stored(storage)).resolves.toMatchObject({ analysis: { tokenAnalyses: [] } });
    });

    it('records how often the form of a token it links occurs in the verse the host holds', async () => {
      const { host, sessions, storage } = makeSessions();
      host.heldBook.mockReturnValue(makeVerseBook([{ sid: 'GEN 1:1', text: 'wug blicket wug' }]));
      const { sessionId } = await sessions.open(SOURCE);

      await sessions.edit(sessionId, 'link', async (buffer) => {
        buffer.create('tokenAnalyses', payload('a'));
        buffer.create(
          'tokenAnalysisLinks',
          makeTokenLink('a', 'GEN 1:1:0', { surfaceText: 'wug' }),
        );
      });

      const { analysis } = await stored(storage);
      expect(analysis.tokenAnalysisLinks[0].token).toStrictEqual({
        tokenRef: 'GEN 1:1:0',
        surfaceText: 'wug',
        formCount: 2,
      });
    });

    it("lists the session's analysis language on a draft listing none, undoing it with the edit", async () => {
      const { host, sessions, storage } = makeSessions();
      host.getInterfaceLanguages.mockResolvedValue(['de']);
      const { sessionId } = await sessions.open(SOURCE);

      await sessions.edit(sessionId, 'add', async (buffer) => {
        buffer.create('tokenAnalyses', payload('a'));
      });

      await expect(stored(storage)).resolves.toMatchObject({ analysisLanguages: ['de'] });
      await sessions.undo(sessionId);
      await expect(stored(storage)).resolves.toMatchObject({ analysisLanguages: [] });
    });

    it("keeps the scope the command staged when listing the session's analysis language", async () => {
      const { host, sessions, storage } = makeSessions();
      host.getInterfaceLanguages.mockResolvedValue(['de']);
      const { sessionId } = await sessions.open(SOURCE);
      const segmentation = { removedVerseStarts: ['GEN 1:2:0'], addedStarts: [] };

      await sessions.edit(sessionId, 'merge', async (buffer) => {
        buffer.putScope({ ...(await buffer.getScope()), segmentation });
      });

      await expect(stored(storage)).resolves.toMatchObject({
        analysisLanguages: ['de'],
        segmentation,
      });
      await sessions.undo(sessionId);
      await expect(stored(storage)).resolves.not.toHaveProperty('segmentation');
    });

    it('leaves the analysis languages of a draft listing some', async () => {
      const { sessions, storage, seedDraft } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysisLanguages: ['fr', 'en'] });
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.setAnalysisLanguage(sessionId, 'de');

      const { changes } = await sessions.edit(sessionId, 'add', async (buffer) => {
        buffer.create('tokenAnalyses', payload('a'));
      });

      expect(changes.scope).toBeUndefined();
      await expect(stored(storage)).resolves.toMatchObject({ analysisLanguages: ['fr', 'en'] });
    });

    it('applies nothing, and records no undo step, for a command staging nothing', async () => {
      const { sessions, storage } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await expect(sessions.edit(sessionId, 'nothing', async () => {})).resolves.toStrictEqual({
        changeId: expect.any(String),
        changes: { intent: 'nothing' },
        poolBuckets: {},
        poolAnalyses: [],
        resegmentedBooks: [],
        staleTranslationBooks: [],
        staleGlossBooks: [],
        canUndo: false,
        canRedo: false,
      });

      await expect(sessions.undo(sessionId)).resolves.toBeUndefined();
      await expect(stored(storage)).resolves.toMatchObject({ dirty: false });
    });

    it('replies with the books in which it put or removed a stale token link', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const reply = await sessions.edit(sessionId, 'stale', async (buffer) => {
        buffer.create('tokenAnalyses', payload('a'));
        buffer.create('tokenAnalysisLinks', makeTokenLink('a', 'GEN 1:1:0', { status: 'stale' }));
      });

      expect(reply.staleGlossBooks).toStrictEqual(['GEN']);
    });

    it('gives the command the session it runs on', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.setAnalysisLanguage(sessionId, 'fr');

      await sessions.edit(sessionId, 'read', async (_buffer, session) => {
        expect(session.analysisLanguage).toBe('fr');
      });
    });

    it('refuses changes that would approve a second analysis for a token, applying nothing', async () => {
      const { sessions, storage } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await expect(
        sessions.edit(sessionId, 'approveTwice', async (buffer) => {
          buffer.create('tokenAnalyses', payload('a'));
          buffer.create('tokenAnalysisLinks', approvedLink('l-1'));
          buffer.create('tokenAnalysisLinks', approvedLink('l-2'));
        }),
      ).rejects.toThrow(ApprovalRuleError);

      await expect(stored(storage)).resolves.toMatchObject({
        analysis: { tokenAnalysisLinks: [] },
      });
    });

    it('refuses changes that would remove an analysis a kept link names, applying nothing', async () => {
      const { sessions, storage } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.edit(sessionId, 'link', async (buffer) => {
        buffer.create('tokenAnalyses', payload('a'));
        buffer.create('tokenAnalysisLinks', approvedLink('l-1'));
      });

      await expect(
        sessions.edit(sessionId, 'orphan', async (buffer) => {
          buffer.delete('tokenAnalyses', payload('a'));
        }),
      ).rejects.toThrow(LinkedAnalysisDeleteError);

      await expect(stored(storage)).resolves.toMatchObject({
        analysis: { tokenAnalyses: [payload('a')], tokenAnalysisLinks: [approvedLink('l-1')] },
      });
    });

    it("refuses an edit on a Paratext 9 import's session without running it", async () => {
      const { sessions } = makeSessions([makeImport()]);
      const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');
      const command = jest.fn(async () => {});

      await expect(sessions.edit(sessionId, 'add', command)).rejects.toThrow(ReadOnlyAnalysisError);
      expect(command).not.toHaveBeenCalled();
    });
    it.each([
      ['an unsaved', true],
      ['a saved', false],
    ])('leaves %s draft as it was when the edit keeps the unsaved mark', async (_case, dirty) => {
      const { sessions, storage, seedDraft } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysisLanguages: ['en'], dirty });
      const { sessionId } = await sessions.open(SOURCE);

      await sessions.edit(
        sessionId,
        'add',
        async (buffer) => buffer.create('tokenAnalyses', payload('a')),
        { unsavedMark: 'keep' },
      );

      await expect(stored(storage)).resolves.toMatchObject({
        dirty,
        analysis: { tokenAnalyses: [payload('a')] },
      });
    });

    it('marks the draft saved when the edit clears the mark', async () => {
      const { sessions, storage, seedDraft } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysisLanguages: ['en'], dirty: true });
      const { sessionId } = await sessions.open(SOURCE);

      await sessions.edit(
        sessionId,
        'add',
        async (buffer) => buffer.create('tokenAnalyses', payload('a')),
        { unsavedMark: 'clear' },
      );

      await expect(stored(storage)).resolves.toMatchObject({
        dirty: false,
        analysis: { tokenAnalyses: [payload('a')] },
      });
    });

    it('marks the draft saved when an edit clearing the mark stages nothing', async () => {
      const { sessions, storage, seedDraft } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysisLanguages: ['en'], dirty: true });
      const { sessionId } = await sessions.open(SOURCE);

      await sessions.edit(sessionId, 'nothing', async () => {}, { unsavedMark: 'clear' });

      await expect(stored(storage)).resolves.toMatchObject({ dirty: false });
      await expect(sessions.undo(sessionId)).resolves.toBeUndefined();
    });

    it('reads an unsaved mark given as a function from the session in the edit turn', async () => {
      const { sessions, storage, seedDraft } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysisLanguages: ['en'], dirty: true });
      const { sessionId } = await sessions.open(SOURCE);
      const readMark = jest.fn((): EditOptions['unsavedMark'] => 'clear');

      await sessions.edit(
        sessionId,
        'add',
        async (buffer) => buffer.create('tokenAnalyses', payload('a')),
        { unsavedMark: readMark },
      );

      expect(readMark).toHaveBeenCalledWith(
        expect.objectContaining({ scope: expect.objectContaining({ sourceProjectId: SOURCE }) }),
      );
      await expect(stored(storage)).resolves.toMatchObject({ dirty: false });
    });

    it('refuses a session that is not open', async () => {
      const { sessions } = makeSessions();

      await expect(sessions.edit('not-a-session', 'nothing', async () => {})).rejects.toThrow(
        'no session not-a-session is open',
      );
    });
  });

  describe('while Send/Receive blocks edits', () => {
    const LOCKED_SOURCE = SOURCE.toUpperCase();
    const adding = async (buffer: ChangeBuffer) => {
      buffer.create('tokenAnalyses', { id: 'a', ...FIXTURE_STAMPS, surfaceText: 'a' });
    };

    it('refuses an edit to the blocked source without running it', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      sessions.setSyncLockedSources([LOCKED_SOURCE]);
      const command = jest.fn(async () => {});

      await expect(sessions.edit(sessionId, 'add', command)).rejects.toThrow(ReadOnlyAnalysisError);
      expect(command).not.toHaveBeenCalled();
    });

    it('edits a source that is not blocked', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      sessions.setSyncLockedSources([OTHER_SOURCE.toUpperCase()]);

      await expect(sessions.edit(sessionId, 'add', adding)).resolves.toMatchObject({
        changes: { intent: 'add' },
      });
    });

    it('edits again once the block lifts', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      sessions.setSyncLockedSources([LOCKED_SOURCE]);
      await expect(sessions.edit(sessionId, 'add', adding)).rejects.toThrow(ReadOnlyAnalysisError);

      sessions.setSyncLockedSources([]);

      await expect(sessions.edit(sessionId, 'add', adding)).resolves.toMatchObject({
        changes: { intent: 'add' },
      });
    });

    it('refuses an edit sent before the block, once its turn comes during it', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const earlier = sessions.run(sessionId, () => held);
      const command = jest.fn(adding);
      const queued = sessions.edit(sessionId, 'add', command);

      sessions.setSyncLockedSources([LOCKED_SOURCE]);
      release();
      await earlier;

      await expect(queued).rejects.toThrow(ReadOnlyAnalysisError);
      expect(command).not.toHaveBeenCalled();
    });

    it('applies nothing when the block starts while the edit stages', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await expect(
        sessions.edit(sessionId, 'add', async (buffer) => {
          await adding(buffer);
          sessions.setSyncLockedSources([LOCKED_SOURCE]);
        }),
      ).rejects.toThrow(ReadOnlyAnalysisError);
      sessions.setSyncLockedSources([]);
      await expect(sessions.undo(sessionId)).resolves.toBeUndefined();
    });

    it.each(['undo', 'redo'] as const)('refuses a %s', async (move) => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.edit(sessionId, 'add', adding);
      await sessions.edit(sessionId, 'add', async (buffer) => {
        buffer.create('tokenAnalyses', { id: 'b', ...FIXTURE_STAMPS, surfaceText: 'b' });
      });
      await sessions.undo(sessionId);
      sessions.setSyncLockedSources([LOCKED_SOURCE]);

      await expect(sessions[move](sessionId)).rejects.toThrow(ReadOnlyAnalysisError);
    });

    it('still sets where the draft saves to', async () => {
      const { sessions } = makeSessions([makeStubProject('proj-1')]);
      const { sessionId } = await sessions.open(SOURCE);
      sessions.setSyncLockedSources([LOCKED_SOURCE]);

      await sessions.setSaveTarget(sessionId, 'proj-1');

      await expect(sessions.run(sessionId, async ({ scope }) => scope)).resolves.toMatchObject({
        interlinearProjectId: 'proj-1',
      });
    });

    it('refuses a write outside the sessions on the blocked source', () => {
      const { sessions } = makeSessions();
      sessions.setSyncLockedSources([LOCKED_SOURCE]);

      expect(() => sessions.refuseWritesWhileSyncLocked(SOURCE)).toThrow(ReadOnlyAnalysisError);
    });

    it('allows a write outside the sessions on a source that is not blocked', () => {
      const { sessions } = makeSessions();
      sessions.setSyncLockedSources([LOCKED_SOURCE]);

      expect(() => sessions.refuseWritesWhileSyncLocked(OTHER_SOURCE)).not.toThrow();
    });
  });

  describe('replies', () => {
    const payload = (id: string) => ({ id, ...FIXTURE_STAMPS, surfaceText: id });
    const linking = (buffer: ChangeBuffer, tokenRef: string) => {
      buffer.create('tokenAnalyses', payload('a'));
      buffer.create('tokenAnalysisLinks', makeTokenLink('a', tokenRef));
    };
    // Placed off the linked token, so a step read from the changes would not match it.
    const step = { location: 'GEN 1:2:0' };

    it('carries the pool buckets of the forms an edit touched', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const reply = await sessions.edit(sessionId, 'link', async (buffer) =>
        linking(buffer, 'GEN 1:1:0'),
      );

      expect(reply.poolBuckets).toStrictEqual({ a: [{ analysisId: 'a', frequency: 1 }] });
      expect(reply.poolAnalyses).toStrictEqual([payload('a')]);
    });

    it('carries the change id the edit was sent with', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const reply = await sessions.edit(sessionId, 'nothing', async () => {}, {
        changeId: 'change-1',
      });

      expect(reply.changeId).toBe('change-1');
    });

    it('gives each edit sent without a change id a fresh one', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const first = await sessions.edit(sessionId, 'nothing', async () => {});
      const second = await sessions.edit(sessionId, 'nothing', async () => {});

      expect(first.changeId).not.toBe(second.changeId);
    });

    it('answers an edit sent again under its change id with the first reply, applying it once', async () => {
      const { sessions, storage } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      const command = jest.fn(async (buffer: ChangeBuffer) => linking(buffer, 'GEN 1:1:0'));

      const first = await sessions.edit(sessionId, 'link', command, { changeId: 'change-1' });
      const again = await sessions.edit(sessionId, 'link', command, { changeId: 'change-1' });

      expect(again).toBe(first);
      expect(command).toHaveBeenCalledTimes(1);
      await sessions.undo(sessionId);
      await expect(sessions.undo(sessionId)).resolves.toBeUndefined();
      const { draft } = await new DraftRepository(storage, SOURCE, silentLogger()).exportAll();
      expect(draft.analysis.tokenAnalyses).toStrictEqual([]);
    });

    it('runs an edit sent again under the change id of an attempt that failed', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      const command = jest
        .fn<Promise<void>, [ChangeBuffer]>()
        .mockRejectedValueOnce(new Error('first attempt'))
        .mockImplementationOnce(async (buffer) => linking(buffer, 'GEN 1:1:0'));

      await expect(
        sessions.edit(sessionId, 'link', command, { changeId: 'change-1' }),
      ).rejects.toThrow('first attempt');
      const again = await sessions.edit(sessionId, 'link', command, { changeId: 'change-1' });

      expect(again.changes.tokenAnalyses?.puts).toStrictEqual([payload('a')]);
    });

    it("keeps the error of an edit that applied before its reply failed, so it isn't applied again", async () => {
      const { sessions, host } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      // The first call counts the edit's forms before it applies; the reply's call fails.
      host.heldBook.mockReturnValueOnce(undefined).mockImplementation(() => {
        throw new Error('read failed');
      });
      const command = jest.fn(async (buffer: ChangeBuffer) => linking(buffer, 'GEN 1:1:0'));

      await expect(
        sessions.edit(sessionId, 'link', command, { changeId: 'change-1' }),
      ).rejects.toThrow('read failed');
      await expect(
        sessions.edit(sessionId, 'link', command, { changeId: 'change-1' }),
      ).rejects.toThrow('read failed');

      expect(command).toHaveBeenCalledTimes(1);
    });

    it('keeps the error of an undo that applied before its reply failed, undoing once', async () => {
      const { sessions, host } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.edit(sessionId, 'link', async (buffer) => linking(buffer, 'GEN 1:1:0'));
      await sessions.edit(sessionId, 'link b', async (buffer) => {
        buffer.create('tokenAnalyses', payload('b'));
        buffer.create('tokenAnalysisLinks', makeTokenLink('b', 'GEN 1:1:1'));
      });
      host.heldBook.mockImplementation(() => {
        throw new Error('read failed');
      });

      await expect(sessions.undo(sessionId, 'undo-1')).rejects.toThrow('read failed');
      await expect(sessions.undo(sessionId, 'undo-1')).rejects.toThrow('read failed');
      host.heldBook.mockReturnValue(undefined);

      await expect(sessions.undo(sessionId)).resolves.toMatchObject({
        changes: { intent: 'link' },
      });
    });

    it('says the draft it leaves has no free translation, when its command asks and removed the last', async () => {
      const { sessions, seedDraft } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysis: FREE_TRANSLATED });
      const { sessionId } = await sessions.open(SOURCE);

      const reply = await sessions.edit(sessionId, 'unlink', async (buffer) => {
        FREE_TRANSLATED.segmentAnalyses.forEach((record) =>
          buffer.delete('segmentAnalyses', record),
        );
        return { reportsFreeTranslations: true };
      });

      expect(reply.hasFreeTranslations).toBe(false);
    });

    it('says the draft it leaves has a free translation, when its command asks and created the first', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const reply = await sessions.edit(sessionId, 'translate', async (buffer) => {
        FREE_TRANSLATED.segmentAnalyses.forEach((record) =>
          buffer.create('segmentAnalyses', record),
        );
        return { reportsFreeTranslations: true };
      });

      expect(reply.hasFreeTranslations).toBe(true);
    });

    it('says whether the draft it leaves has a free translation, when its command asks and it staged nothing', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const reply = await sessions.edit(sessionId, 'nothing', async () => ({
        reportsFreeTranslations: true,
      }));

      expect(reply.hasFreeTranslations).toBe(false);
    });

    it('says nothing of free translations when its command does not ask', async () => {
      const { sessions, seedDraft } = makeSessions();
      await seedDraft({ ...emptyDraft(SOURCE), analysis: FREE_TRANSLATED });
      const { sessionId } = await sessions.open(SOURCE);

      const reply = await sessions.edit(sessionId, 'link', async (buffer) => {
        linking(buffer, 'GEN 1:1:0');
      });

      expect(reply).not.toHaveProperty('hasFreeTranslations');
    });

    it('applies again an edit sent under a change id it has since forgotten', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      const command = jest.fn(async () => {});
      await sessions.edit(sessionId, 'first', command, { changeId: 'change-0' });
      await Promise.all(
        Array.from({ length: 16 }, (_unused, i) =>
          sessions.edit(sessionId, 'later', async () => {}, { changeId: `change-${i + 1}` }),
        ),
      );

      await sessions.edit(sessionId, 'first', command, { changeId: 'change-0' });

      expect(command).toHaveBeenCalledTimes(2);
    });

    it('undoes once for an undo sent again under its change id', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.edit(sessionId, 'link', async (buffer) => linking(buffer, 'GEN 1:1:0'));
      await sessions.edit(sessionId, 'link b', async (buffer) => {
        buffer.create('tokenAnalyses', payload('b'));
      });

      const first = await sessions.undo(sessionId, 'undo-1');
      const again = await sessions.undo(sessionId, 'undo-1');

      expect(again).toBe(first);
      expect(first?.changes.intent).toBe('link b');
      await expect(sessions.undo(sessionId)).resolves.toMatchObject({
        changes: { intent: 'link' },
      });
    });

    it('hands back with an undo and its redo the step the edit was made as', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.edit(sessionId, 'link', async (buffer) => {
        linking(buffer, 'GEN 1:1:0');
        return { step };
      });

      await expect(sessions.undo(sessionId)).resolves.toMatchObject({ step });
      await expect(sessions.redo(sessionId)).resolves.toMatchObject({ step });
    });

    it('replies to an edit with the step it was made as', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await expect(
        sessions.edit(sessionId, 'link', async (buffer) => {
          linking(buffer, 'GEN 1:1:0');
          return { step };
        }),
      ).resolves.toMatchObject({ step });
    });

    it('tells with each reply whether there is an edit to undo and one to redo', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const edited = await sessions.edit(sessionId, 'link', async (buffer) =>
        linking(buffer, 'GEN 1:1:0'),
      );
      const undone = await sessions.undo(sessionId);
      const redone = await sessions.redo(sessionId);

      expect(edited).toMatchObject({ canUndo: true, canRedo: false });
      expect(undone).toMatchObject({ canUndo: false, canRedo: true });
      expect(redone).toMatchObject({ canUndo: true, canRedo: false });
    });

    it('tells with an undo and a redo whether each left the draft unsaved', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.edit(sessionId, 'link', async (buffer) => linking(buffer, 'GEN 1:1:0'));

      const undone = await sessions.undo(sessionId);
      const redone = await sessions.redo(sessionId);

      expect(undone).toMatchObject({ dirty: false });
      expect(redone).toMatchObject({ dirty: true });
    });

    it('replies to an edit made as no step with none', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await expect(
        sessions.edit(sessionId, 'link', async (buffer) => linking(buffer, 'GEN 1:1:0')),
      ).resolves.not.toHaveProperty('step');
    });

    it('hands back no step with an undo of an edit made as none', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.edit(sessionId, 'link', async (buffer) => linking(buffer, 'GEN 1:1:0'));

      await expect(sessions.undo(sessionId)).resolves.not.toHaveProperty('step');
    });

    it('carries the pool buckets an undo and a redo touched, and their change ids', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.edit(sessionId, 'link', async (buffer) => linking(buffer, 'GEN 1:1:0'));

      const undone = await sessions.undo(sessionId, 'undo-1');
      const redone = await sessions.redo(sessionId, 'redo-1');

      expect(undone).toMatchObject({ changeId: 'undo-1', poolBuckets: { a: [] } });
      expect(redone).toMatchObject({
        changeId: 'redo-1',
        poolBuckets: { a: [{ analysisId: 'a', frequency: 1 }] },
      });
    });
  });

  describe('reported changes', () => {
    const book = makeVerseBook([
      { sid: 'GEN 1:1', text: 'alpha beta' },
      { sid: 'GEN 1:2', text: 'gamma' },
    ]);
    const gamma = tokenRefOf(book, 'gamma');
    const payload = (id: string) => ({ id, ...FIXTURE_STAMPS, surfaceText: id });

    async function sessionHolding() {
      const made = makeSessions();
      made.host.heldBook.mockImplementation((_source, bookId) =>
        bookId === 'GEN' ? book : undefined,
      );
      const { sessionId } = await made.sessions.open(SOURCE);
      return { ...made, sessionId };
    }

    it('reports what an edit touched under its change id', async () => {
      const { host, sessions, sessionId } = await sessionHolding();

      await sessions.edit(
        sessionId,
        'link',
        async (buffer) => {
          buffer.create('tokenAnalyses', payload('ta'));
          buffer.create('tokenAnalysisLinks', makeTokenLink('ta', gamma, { surfaceText: 'ta' }));
        },
        { changeId: 'change-1' },
      );

      expect(host.reportChange).toHaveBeenCalledWith({
        sessionId,
        changeId: 'change-1',
        books: [{ bookId: 'GEN', ranges: [{ start: 1, end: 2 }] }],
        analysisIds: ['ta'],
        forms: ['ta'],
        queries: ['getCatalogRows', 'getConcordance'],
      });
    });

    it('reports an edit whose pool read fails after it applied', async () => {
      const { host, sessions, sessionId } = await sessionHolding();
      jest
        .spyOn(sessionPages, 'readTouchedPoolBuckets')
        .mockRejectedValue(new Error('pool read failed'));

      await expect(
        sessions.edit(
          sessionId,
          'link',
          async (buffer) => {
            buffer.create('tokenAnalyses', payload('ta'));
            buffer.create('tokenAnalysisLinks', makeTokenLink('ta', gamma));
          },
          { changeId: 'change-1' },
        ),
      ).rejects.toThrow('pool read failed');

      expect(host.reportChange).toHaveBeenCalledWith(
        expect.objectContaining({ changeId: 'change-1' }),
      );
    });

    it('names whole a book whose boundaries the edit moved', async () => {
      const { host, sessions, sessionId } = await sessionHolding();
      const segmentation = {
        removedVerseStarts: [],
        addedStarts: [{ tokenRef: tokenRefOf(book, 'beta'), surfaceText: 'beta' }],
      };

      await sessions.edit(sessionId, 'split', async (buffer) => {
        buffer.putScope({ ...(await buffer.getScope()), segmentation });
        buffer.create('tokenAnalyses', payload('ta'));
        buffer.create('tokenAnalysisLinks', makeTokenLink('ta', 'EXO 1:1:0'));
      });

      expect(host.heldBook).toHaveBeenCalledWith(SOURCE, 'EXO', segmentation);
      expect(host.reportChange).toHaveBeenCalledWith(
        expect.objectContaining({ books: [{ bookId: 'GEN' }, { bookId: 'EXO' }] }),
      );
    });

    it('passes the boundaries the change leaves in the book it reads', async () => {
      const { host, sessions, sessionId, seedDraft } = await sessionHolding();
      const segmentation = {
        removedVerseStarts: [gamma],
        addedStarts: [],
      };
      await seedDraft({ ...emptyDraft(SOURCE), analysisLanguages: ['en'], segmentation });
      await sessions.close(sessionId);
      const reopened = await sessions.open(SOURCE);

      await sessions.edit(reopened.sessionId, 'link', async (buffer) => {
        buffer.create('tokenAnalyses', payload('ta'));
        buffer.create('tokenAnalysisLinks', makeTokenLink('ta', gamma));
      });

      expect(host.heldBook).toHaveBeenCalledWith(SOURCE, 'GEN', segmentation);
    });

    it('reports nothing for a change touching no analysis and no boundaries', async () => {
      const { host, sessions, sessionId } = await sessionHolding();

      await sessions.edit(sessionId, 'language', async (buffer) => {
        buffer.putScope({ ...(await buffer.getScope()), analysisLanguages: ['fr'] });
      });

      expect(host.reportChange).not.toHaveBeenCalled();
    });

    it('reports nothing for an edit staging nothing', async () => {
      const { host, sessions, sessionId } = await sessionHolding();

      await sessions.edit(sessionId, 'nothing', async () => {});

      expect(host.reportChange).not.toHaveBeenCalled();
    });

    it('reports what an undo touched under its change id', async () => {
      const { host, sessions, sessionId } = await sessionHolding();
      await sessions.edit(sessionId, 'link', async (buffer) => {
        buffer.create('tokenAnalyses', payload('ta'));
        buffer.create('tokenAnalysisLinks', makeTokenLink('ta', gamma));
      });

      await sessions.undo(sessionId, 'undo-1');

      expect(host.reportChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          changeId: 'undo-1',
          books: [{ bookId: 'GEN', ranges: [{ start: 1, end: 2 }] }],
        }),
      );
    });

    it('reports what a re-anchor pass changed', async () => {
      const before = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha beta' }]);
      const after = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha and beta' }]);
      const made = makeSessions();
      made.host.heldBook.mockReturnValue(after);
      await made.seedDraft({
        ...emptyDraft(SOURCE),
        analysis: {
          ...emptyAnalysis(),
          tokenAnalysisLinks: [
            makeTokenLink('ta', tokenRefOf(before, 'beta'), { id: 'tl', surfaceText: 'beta' }),
          ],
        },
      });
      const { sessionId } = await made.sessions.open(SOURCE);

      await made.sessions.reanchorBook(SOURCE, after);

      expect(made.host.reportChange).toHaveBeenCalledWith({
        sessionId,
        changeId: expect.any(String),
        keepsUnsavedMark: true,
        books: [{ bookId: 'GEN', ranges: [{ start: 0, end: 1 }] }],
        analysisIds: ['ta'],
        forms: ['beta'],
        queries: ['getCatalogRows', 'getConcordance'],
      });
    });

    it("leaves an edit's report free to mark the draft unsaved", async () => {
      const { host, sessions, sessionId } = await sessionHolding();

      await sessions.edit(sessionId, 'link', async (buffer) => {
        buffer.create('tokenAnalyses', payload('ta'));
        buffer.create('tokenAnalysisLinks', makeTokenLink('ta', gamma));
      });

      expect(host.reportChange.mock.calls[0][0]).not.toHaveProperty('keepsUnsavedMark');
    });

    it('reports nothing for a re-anchor pass that changed nothing', async () => {
      const { host, sessions } = await sessionHolding();

      await sessions.reanchorBook(SOURCE, book);

      expect(host.reportChange).not.toHaveBeenCalled();
    });

    describe('progress of the whole-text read', () => {
      it('names the read status, keeping the unsaved mark', async () => {
        const { host, sessions, sessionId } = await sessionHolding();

        await sessions.reportTextReadProgress(SOURCE, false);

        expect(host.reportChange).toHaveBeenCalledWith({
          sessionId,
          changeId: expect.any(String),
          keepsUnsavedMark: true,
          books: [],
          analysisIds: [],
          forms: [],
          queries: ['getTextReadStatus'],
        });
      });

      it('names the catalog too when the forms in the text may have changed', async () => {
        const { host, sessions } = await sessionHolding();

        await sessions.reportTextReadProgress(SOURCE, true);

        expect(host.reportChange.mock.calls[0][0].queries).toEqual([
          'getTextReadStatus',
          'getCatalogRows',
        ]);
      });

      it('reports nothing for a source with no session open', async () => {
        const { host, sessions } = makeSessions();

        await sessions.reportTextReadProgress(SOURCE, true);

        expect(host.reportChange).not.toHaveBeenCalled();
      });
    });

    describe('an edit to a book of the text', () => {
      const before = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha beta' }]);
      const after = makeVerseBook([{ sid: 'GEN 1:1', text: 'alpha and beta' }]);

      async function sessionLinkingBeta() {
        const made = makeSessions();
        made.host.heldBook.mockReturnValue(after);
        await made.seedDraft({
          ...emptyDraft(SOURCE),
          analysis: {
            ...emptyAnalysis(),
            tokenAnalysisLinks: [
              makeTokenLink('ta', tokenRefOf(before, 'beta'), { id: 'tl', surfaceText: 'beta' }),
            ],
          },
        });
        const { sessionId } = await made.sessions.open(SOURCE);
        return { ...made, sessionId };
      }

      it('reports what the pass to the edited text changed only with the edit', async () => {
        const { host, sessions, sessionId } = await sessionLinkingBeta();

        await sessions.reanchorBook(SOURCE, after, true);
        expect(host.reportChange).not.toHaveBeenCalled();
        await sessions.reportScriptureEdit(SOURCE, 'GEN');

        expect(host.reportChange).toHaveBeenCalledTimes(1);
        expect(host.reportChange).toHaveBeenCalledWith({
          sessionId,
          changeId: expect.any(String),
          keepsUnsavedMark: true,
          books: [{ bookId: 'GEN' }],
          analysisIds: ['ta'],
          forms: ['beta'],
          queries: ['getCatalogRows', 'getConcordance', 'getStaleSummary'],
        });
      });

      it('reports an edit whose pass changed nothing, naming the book whole', async () => {
        const { host, sessions, sessionId } = await sessionHolding();

        await sessions.reanchorBook(SOURCE, book, true);
        await sessions.reportScriptureEdit(SOURCE, 'GEN');

        expect(host.reportChange).toHaveBeenCalledWith({
          sessionId,
          changeId: expect.any(String),
          keepsUnsavedMark: true,
          books: [{ bookId: 'GEN' }],
          analysisIds: [],
          forms: [],
          queries: ['getCatalogRows', 'getConcordance', 'getStaleSummary'],
        });
      });

      it("reports an edit's passes once", async () => {
        const { host, sessions } = await sessionLinkingBeta();
        await sessions.reanchorBook(SOURCE, after, true);
        await sessions.reportScriptureEdit(SOURCE, 'GEN');

        await sessions.reportScriptureEdit(SOURCE, 'GEN');

        expect(host.reportChange).toHaveBeenLastCalledWith(
          expect.objectContaining({ analysisIds: [] }),
        );
      });

      it('reports nothing for a source with no session open', async () => {
        const { host, sessions } = makeSessions();

        await sessions.reportScriptureEdit(SOURCE, 'GEN');

        expect(host.reportChange).not.toHaveBeenCalled();
      });
    });
  });

  describe('clearHistory', () => {
    const putting = (id: string) => ({
      intent: `put ${id}`,
      tokenAnalyses: creating([{ id, ...FIXTURE_STAMPS, surfaceText: id }]),
    });

    it("leaves nothing to undo in the source project's session", async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.runEdit(sessionId, (session) => session.history.apply(putting('a')));

      await sessions.clearHistory(SOURCE);

      await expect(sessions.undo(sessionId)).resolves.toBeUndefined();
    });

    it("leaves nothing to redo in the source project's session", async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.runEdit(sessionId, (session) => session.history.apply(putting('a')));
      await sessions.undo(sessionId);

      await sessions.clearHistory(SOURCE);

      await expect(sessions.redo(sessionId)).resolves.toBeUndefined();
    });

    it("does nothing for a source project with no session open, leaving another's history", async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.runEdit(sessionId, (session) => session.history.apply(putting('a')));

      await sessions.clearHistory(OTHER_SOURCE);

      await expect(sessions.undo(sessionId)).resolves.toMatchObject({
        changes: { intent: 'put a' },
      });
    });

    it("resolves without error on a Paratext 9 import's session, which keeps no history", async () => {
      const { sessions } = makeSessions([makeImport()]);
      await sessions.open(SOURCE, undefined, 'import-id');

      await expect(sessions.clearHistory(SOURCE)).resolves.toBeUndefined();
    });
  });

  describe('sessionIdFor', () => {
    it("names the source project's open session", async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      expect(sessions.sessionIdFor(SOURCE)).toBe(sessionId);
      expect(sessions.sessionIdFor(OTHER_SOURCE)).toBeUndefined();
    });
  });

  describe('preview', () => {
    const payload = (id: string) => ({ id, ...FIXTURE_STAMPS, surfaceText: id });

    it('reports what the command stages, applying nothing', async () => {
      const { sessions, storage } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      const changes = await sessions.preview(sessionId, 'add', async (buffer) => {
        buffer.create('tokenAnalyses', payload('a'));
      });

      expect(changes).toStrictEqual({
        intent: 'add',
        tokenAnalyses: creating([payload('a')]),
      });
      await expect(sessions.undo(sessionId)).resolves.toBeUndefined();
      await expect(
        new DraftRepository(storage, SOURCE, silentLogger()).exportAll(),
      ).resolves.toMatchObject({ draft: { analysis: { tokenAnalyses: [] } } });
    });

    it("answers on a Paratext 9 import's session", async () => {
      const { sessions } = makeSessions([makeImport()]);
      const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');

      await expect(sessions.preview(sessionId, 'nothing', async () => {})).resolves.toStrictEqual({
        intent: 'nothing',
      });
    });

    it('refuses a session that is not open', async () => {
      const { sessions } = makeSessions();

      await expect(sessions.preview('no-session', 'nothing', async () => {})).rejects.toThrow(
        'no session no-session is open',
      );
    });
  });

  describe('the whole-text read', () => {
    it("starts no read of the source's whole text when a session opens", async () => {
      const { host, sessions } = makeSessions();

      await sessions.open(SOURCE);

      expect(host.startTextRead).not.toHaveBeenCalled();
    });

    it("starts reading the source's whole text the first time the session asks", async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await sessions.startTextRead(sessionId);

      expect(host.startTextRead).toHaveBeenCalledWith(SOURCE);
    });

    it('starts the read only once however often the session asks', async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await Promise.all([sessions.startTextRead(sessionId), sessions.startTextRead(sessionId)]);

      expect(host.startTextRead).toHaveBeenCalledTimes(1);
    });

    it('starts the read without waiting on the commands sent before', async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      const command = deferred();
      const running = sessions.run(sessionId, () => command.promise);

      await sessions.startTextRead(sessionId);

      expect(host.startTextRead).toHaveBeenCalledWith(SOURCE);
      command.resolve();
      await running;
    });

    it('refuses to start the read of a session that is not open', async () => {
      const { host, sessions } = makeSessions();

      await expect(sessions.startTextRead('no-session')).rejects.toThrow(
        'no session no-session is open',
      );
      expect(host.startTextRead).not.toHaveBeenCalled();
    });

    it('refuses to start the read of a closing session', async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      const closing = sessions.close(sessionId);

      await expect(sessions.startTextRead(sessionId)).rejects.toThrow(
        `no session ${sessionId} is open`,
      );
      await closing;
      expect(host.startTextRead).not.toHaveBeenCalled();
    });

    it('ends the read once the commands sent before the close settle', async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      await sessions.startTextRead(sessionId);
      const command = deferred();
      const running = sessions.run(sessionId, () => command.promise);

      const closing = sessions.close(sessionId);
      await flushPromises();
      expect(host.stopTextRead).not.toHaveBeenCalled();
      command.resolve();
      await Promise.all([running, closing]);

      expect(host.stopTextRead).toHaveBeenCalledWith(SOURCE);
    });

    it('leaves alone a read that the session never started when it closes', async () => {
      const { host, sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await sessions.close(sessionId);

      expect(host.stopTextRead).not.toHaveBeenCalled();
    });

    it("reads a reopened source's text again once its new session asks", async () => {
      const { host, sessions } = makeSessions();
      const first = await sessions.open(SOURCE);
      await sessions.startTextRead(first.sessionId);

      const second = await sessions.open(SOURCE);
      await sessions.startTextRead(second.sessionId);

      expect(host.stopTextRead).toHaveBeenCalledTimes(1);
      expect(host.startTextRead).toHaveBeenCalledTimes(2);
    });
  });

  describe('re-anchoring', () => {
    /** Genesis 1:1 reading `text`, versioned by its text as a book's content hash would be. */
    function genesis(text: string): Book {
      return { ...makeVerseBook([{ sid: 'GEN 1:1', text }]), textVersion: text };
    }

    /** A link to the payload `analysisId` on "beta" where `book` has it. */
    function betaLink(book: Book, analysisId: string) {
      return makeTokenLink(analysisId, tokenRefOf(book, 'beta'), {
        surfaceText: 'beta',
        id: 'tl-beta',
      });
    }

    const BEFORE = genesis('alpha beta');
    const AFTER = genesis('alpha and beta');

    /** The stored link on "beta". */
    async function storedLink(storage: ReturnType<typeof makeSessions>['storage']) {
      const { draft } = await new DraftRepository(storage, SOURCE, silentLogger()).exportAll();
      return draft.analysis.tokenAnalysisLinks[0];
    }

    /** A session over a draft glossing "beta" as `BEFORE` reads it. */
    async function sessionGlossingBeta() {
      const made = makeSessions();
      await made.seedDraft({
        ...emptyDraft(SOURCE),
        analysis: {
          ...emptyAnalysis(),
          tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'beta' }],
          tokenAnalysisLinks: [betaLink(BEFORE, 'ta-1')],
        },
      });
      const { sessionId } = await made.sessions.open(SOURCE);
      return { ...made, sessionId };
    }

    it("re-anchors the session's draft to a book's current text", async () => {
      const { sessions, storage } = await sessionGlossingBeta();

      await sessions.reanchorBook(SOURCE, AFTER);

      expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(AFTER, 'beta'));
    });

    it('adds no undo step', async () => {
      const { sessions, sessionId } = await sessionGlossingBeta();

      await sessions.reanchorBook(SOURCE, AFTER);

      await expect(sessions.undo(sessionId)).resolves.toBeUndefined();
    });

    /** A session over a draft that links into no book, and splits Genesis 1:1 at "beta". */
    async function sessionSplittingBeta() {
      const made = makeSessions();
      await made.seedDraft({
        ...emptyDraft(SOURCE),
        segmentation: {
          removedVerseStarts: [],
          addedStarts: [{ tokenRef: tokenRefOf(BEFORE, 'beta'), surfaceText: 'beta' }],
        },
      });
      const { sessionId } = await made.sessions.open(SOURCE);
      return { ...made, sessionId };
    }

    it('moves the splits of a book the draft does not link into', async () => {
      const { sessions, storage } = await sessionSplittingBeta();

      await sessions.reanchorBook(SOURCE, AFTER);

      const { draft } = await new DraftRepository(storage, SOURCE, silentLogger()).exportAll();
      expect(draft.segmentation?.addedStarts).toEqual([
        { tokenRef: tokenRefOf(AFTER, 'beta'), surfaceText: 'beta' },
      ]);
    });

    it('records the pass over a book the draft only splits', async () => {
      const { sessions, sessionId } = await sessionSplittingBeta();
      const applyPass = await sessions.run(sessionId, async (session) =>
        jest.spyOn(session.history, 'applyPass'),
      );

      await sessions.reanchorBook(SOURCE, AFTER);

      expect(applyPass).toHaveBeenCalledTimes(1);
    });

    it('applies a pass over a book it links into', async () => {
      const { sessions, sessionId } = await sessionGlossingBeta();
      const applyPass = await sessions.run(sessionId, async (session) =>
        jest.spyOn(session.history, 'applyPass'),
      );

      await sessions.reanchorBook(SOURCE, AFTER);

      expect(applyPass).toHaveBeenCalledTimes(1);
    });

    it('undoes and redoes edits re-anchored to the current text', async () => {
      const { sessions, sessionId, storage } = await sessionGlossingBeta();
      const relinking = (analysisId: string) => ({
        intent: `link ${analysisId}`,
        tokenAnalysisLinks: updating({
          before: betaLink(BEFORE, 'ta-1'),
          after: betaLink(BEFORE, analysisId),
        }),
      });
      await sessions.runEdit(sessionId, (session) => session.history.apply(relinking('ta-2')));
      await sessions.reanchorBook(SOURCE, AFTER);

      await sessions.undo(sessionId);
      expect(await storedLink(storage)).toEqual(
        expect.objectContaining({ analysisId: 'ta-1', token: betaLink(AFTER, 'ta-1').token }),
      );
      await sessions.redo(sessionId);
      expect(await storedLink(storage)).toEqual(
        expect.objectContaining({ analysisId: 'ta-2', token: betaLink(AFTER, 'ta-2').token }),
      );
    });

    it("re-anchors an edit to the books its command returns, in the edit's undo step", async () => {
      const { sessions, sessionId, storage } = await sessionGlossingBeta();

      const { changes } = await sessions.edit(sessionId, 'relink', async (buffer) => {
        buffer.create('tokenAnalyses', { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'beta' });
        buffer.update('tokenAnalysisLinks', betaLink(BEFORE, 'ta-1'), betaLink(BEFORE, 'ta-2'));
        return { reanchorTo: [AFTER] };
      });

      expect(changes.tokenAnalysisLinks?.puts).toEqual([
        expect.objectContaining({ analysisId: 'ta-2', token: betaLink(AFTER, 'ta-2').token }),
      ]);
      expect(await storedLink(storage)).toEqual(
        expect.objectContaining({ analysisId: 'ta-2', token: betaLink(AFTER, 'ta-2').token }),
      );
      await sessions.undo(sessionId);
      expect(await storedLink(storage)).toEqual(betaLink(BEFORE, 'ta-1'));
    });

    it.each([
      ['no books', []],
      ['books it needs no re-anchoring to', [BEFORE]],
    ])('applies an edit as staged when its command returns %s', async (_case, books) => {
      const { sessions, sessionId, storage } = await sessionGlossingBeta();

      await sessions.edit(sessionId, 'relink', async (buffer) => {
        buffer.create('tokenAnalyses', { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'beta' });
        await buffer.findLinksInBooks(['GEN']);
        buffer.put('tokenAnalysisLinks', betaLink(BEFORE, 'ta-2'));
        return { reanchorTo: books };
      });

      expect(await storedLink(storage)).toEqual(betaLink(BEFORE, 'ta-2'));
    });

    it('stales the links into the books the text lacks', async () => {
      const { sessions, storage } = await sessionGlossingBeta();

      await sessions.reanchorMissingBooks(SOURCE, ['EXO']);

      expect((await storedLink(storage)).status).toBe('stale');
    });

    it('leaves the links into the books holding text', async () => {
      const { sessions, storage } = await sessionGlossingBeta();

      await sessions.reanchorMissingBooks(SOURCE, ['GEN']);

      expect((await storedLink(storage)).status).toBe('approved');
    });

    it('stales the links into a book whose code is outside the canon', async () => {
      const { sessions, seedDraft, storage } = makeSessions();
      await seedDraft({
        ...emptyDraft(SOURCE),
        analysis: {
          ...emptyAnalysis(),
          tokenAnalyses: [{ ...FIXTURE_STAMPS, id: 'ta-1', surfaceText: 'beta' }],
          tokenAnalysisLinks: [
            makeTokenLink('ta-1', 'ZZZ front1:0', { surfaceText: 'beta', id: 'tl-beta' }),
          ],
        },
      });
      await sessions.open(SOURCE);

      await sessions.reanchorMissingBooks(SOURCE, ['GEN']);

      expect((await storedLink(storage)).status).toBe('stale');
    });

    it('skips the pass for a book that opened with the same text', async () => {
      const { host, sessions, sessionId } = await sessionGlossingBeta();
      host.getOpenVerseBook.mockResolvedValue(AFTER);
      await sessions.reanchorOpenedBook(sessionId, 'GEN');
      let read: jest.SpyInstance | undefined;
      await sessions.run(sessionId, async (session) => {
        read = jest.spyOn(session.repository, 'findLinksInBooks');
      });

      await sessions.reanchorBook(SOURCE, AFTER);

      expect(read).not.toHaveBeenCalled();
    });

    it('revives the links into a missing book that returns with the text it had', async () => {
      const { sessions, storage } = await sessionGlossingBeta();
      await sessions.reanchorBook(SOURCE, AFTER);
      await sessions.reanchorMissingBooks(SOURCE, []);

      await sessions.reanchorBook(SOURCE, AFTER);

      expect((await storedLink(storage)).status).toBe('approved');
    });

    it('revives the links into a missing book that returns with the text it had, after describing its pass failed', async () => {
      const { sessions, sessionId, storage } = await sessionGlossingBeta();
      await sessions.reanchorBook(SOURCE, AFTER);
      await sessions.run(sessionId, async ({ repository }) => {
        const getScope = repository.getScope.bind(repository);
        // The pass reads the scope first; describing the applied pass reads it second.
        jest
          .spyOn(repository, 'getScope')
          .mockImplementationOnce(getScope)
          .mockRejectedValueOnce(new Error('unreadable'));
      });
      await expect(sessions.reanchorMissingBooks(SOURCE, [])).rejects.toThrow('unreadable');

      await sessions.reanchorBook(SOURCE, AFTER);

      expect((await storedLink(storage)).status).toBe('approved');
    });

    it('skips the pass for an edit that leaves the same text', async () => {
      const { sessions, sessionId } = await sessionGlossingBeta();
      await sessions.reanchorBook(SOURCE, AFTER, true);
      let read: jest.SpyInstance | undefined;
      await sessions.run(sessionId, async (session) => {
        read = jest.spyOn(session.repository, 'findLinksInBooks');
      });

      await sessions.reanchorBook(SOURCE, AFTER, true);

      expect(read).not.toHaveBeenCalled();
    });

    it('re-anchors in the session turn, after the commands sent before', async () => {
      const { sessions, sessionId, storage } = await sessionGlossingBeta();
      const command = deferred();
      const running = sessions.run(sessionId, () => command.promise);

      const reanchoring = sessions.reanchorBook(SOURCE, AFTER);
      await flushPromises();
      expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(BEFORE, 'beta'));
      command.resolve();
      await Promise.all([running, reanchoring]);

      expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(AFTER, 'beta'));
    });

    describe("the whole-text read's passes", () => {
      it('let a command sent meanwhile run after the pass ahead of it, before those behind', async () => {
        const { sessions, sessionId } = await sessionGlossingBeta();
        const readLinkedBooks = await sessions.run(sessionId, async (session) =>
          jest.spyOn(session.repository, 'findLinkedBooks'),
        );
        const command = deferred();
        const running = sessions.run(sessionId, () => command.promise);
        const passes = [
          sessions.reanchorBook(SOURCE, AFTER),
          sessions.reanchorMissingBooks(SOURCE, ['GEN']),
        ];
        await flushPromises();

        const seen = sessions.run(sessionId, async (session) => {
          const { draft } = await session.repository.exportAll();
          return {
            tokenRef: draft.analysis.tokenAnalysisLinks[0].token.tokenRef,
            missingPassRan: readLinkedBooks.mock.calls.length !== 0,
          };
        });
        command.resolve();
        await Promise.all([running, ...passes]);

        await expect(seen).resolves.toEqual({
          tokenRef: tokenRefOf(AFTER, 'beta'),
          missingPassRan: false,
        });
        expect(readLinkedBooks).toHaveBeenCalled();
      });

      it("skip a book's text when a later text of the book was passed since", async () => {
        const { sessions, sessionId, storage } = await sessionGlossingBeta();
        const edited = genesis('beta alpha');
        const command = deferred();
        const running = sessions.run(sessionId, () => command.promise);
        const passes = [
          sessions.reanchorMissingBooks(SOURCE, ['GEN']),
          sessions.reanchorBook(SOURCE, AFTER),
          sessions.reanchorBook(SOURCE, edited, true),
        ];
        command.resolve();
        await Promise.all([running, ...passes]);

        expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(edited, 'beta'));
      });

      it.each([
        ['new text', AFTER],
        ['the text it had', BEFORE],
      ])(
        'leave the links into a missing book that returns with %s while the pass waits',
        async (_case, returned) => {
          const { sessions, sessionId, storage } = await sessionGlossingBeta();
          await sessions.reanchorBook(SOURCE, BEFORE);
          const command = deferred();
          const running = sessions.run(sessionId, () => command.promise);
          const missingPass = sessions.reanchorMissingBooks(SOURCE, []);

          const returning = sessions.reanchorBook(SOURCE, returned, true);
          command.resolve();
          await Promise.all([running, missingPass, returning]);

          expect((await storedLink(storage)).status).toBe('approved');
        },
      );

      it('skip a pass that reaches its turn after the session closes', async () => {
        const { sessions, sessionId, storage } = await sessionGlossingBeta();
        const command = deferred();
        const running = sessions.run(sessionId, () => command.promise);
        const passAhead = sessions.reanchorMissingBooks(SOURCE, ['GEN']);
        const pass = sessions.reanchorBook(SOURCE, AFTER);
        const closing = sessions.close(sessionId);
        command.resolve();

        await expect(pass).resolves.toBeUndefined();
        await Promise.all([running, passAhead, closing]);
        expect(await storedLink(storage)).toEqual(betaLink(BEFORE, 'ta-1'));
      });

      it('skip a pass already in the turn queue when a close is sent before its turn', async () => {
        const { sessions, sessionId, storage } = await sessionGlossingBeta();
        const command = deferred();
        const running = sessions.run(sessionId, () => command.promise);
        const pass = sessions.reanchorBook(SOURCE, AFTER);
        await flushPromises();
        const closing = sessions.close(sessionId);
        command.resolve();

        await expect(pass).resolves.toBeUndefined();
        await Promise.all([running, closing]);
        expect(await storedLink(storage)).toEqual(betaLink(BEFORE, 'ta-1'));
      });
    });

    it('does nothing for a source with no session open', async () => {
      const { sessions, seedDraft, storage } = makeSessions();
      await seedDraft({
        ...emptyDraft(SOURCE),
        analysis: { ...emptyAnalysis(), tokenAnalysisLinks: [betaLink(BEFORE, 'ta-1')] },
      });

      await sessions.reanchorBook(SOURCE, AFTER);
      await sessions.reanchorMissingBooks(SOURCE, []);

      expect(await storedLink(storage)).toEqual(betaLink(BEFORE, 'ta-1'));
    });

    it("does nothing for a Paratext 9 import's session", async () => {
      const { sessions } = makeSessions([makeImport()]);
      const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');
      const applied = jest.fn();
      await sessions.run(sessionId, async (session) => {
        jest.spyOn(session.repository, 'apply').mockImplementation(applied);
      });

      await sessions.reanchorBook(SOURCE, AFTER);
      await sessions.reanchorMissingBooks(SOURCE, []);

      expect(applied).not.toHaveBeenCalled();
    });

    describe('when the session opens a book', () => {
      it("re-anchors the draft to the book's current text", async () => {
        const { host, sessions, sessionId, storage } = await sessionGlossingBeta();
        host.getOpenVerseBook.mockResolvedValue(AFTER);

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect(host.getOpenVerseBook).toHaveBeenCalledWith(SOURCE, 'GEN');
        expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(AFTER, 'beta'));
      });

      it('skips the pass when the book opens again with the same text', async () => {
        const { host, sessions, sessionId } = await sessionGlossingBeta();
        host.getOpenVerseBook.mockResolvedValue(AFTER);
        await sessions.reanchorOpenedBook(sessionId, 'GEN');
        let read: jest.SpyInstance | undefined;
        await sessions.run(sessionId, async (session) => {
          read = jest.spyOn(session.repository, 'findLinksInBooks');
        });

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect(read).not.toHaveBeenCalled();
      });

      it('re-anchors again when the book opens with other text', async () => {
        const { host, sessions, sessionId, storage } = await sessionGlossingBeta();
        host.getOpenVerseBook.mockResolvedValueOnce(AFTER).mockResolvedValue(BEFORE);

        await sessions.reanchorOpenedBook(sessionId, 'GEN');
        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(BEFORE, 'beta'));
      });

      it('skips the pass for a book the whole-text read re-anchored to the same text', async () => {
        const { host, sessions, sessionId } = await sessionGlossingBeta();
        host.getOpenVerseBook.mockResolvedValue(AFTER);
        await sessions.reanchorBook(SOURCE, AFTER);
        let read: jest.SpyInstance | undefined;
        await sessions.run(sessionId, async (session) => {
          read = jest.spyOn(session.repository, 'findLinksInBooks');
        });

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect(read).not.toHaveBeenCalled();
      });

      it('tries again on the next open after a failed pass', async () => {
        const { host, sessions, sessionId, storage } = await sessionGlossingBeta();
        host.getOpenVerseBook
          .mockRejectedValueOnce(new Error('unreadable'))
          .mockResolvedValue(AFTER);

        await expect(sessions.reanchorOpenedBook(sessionId, 'GEN')).rejects.toThrow('unreadable');
        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(AFTER, 'beta'));
      });

      it('stores no draft for a source that had none', async () => {
        const { host, sessions, storage } = makeSessions();
        const { sessionId } = await sessions.open(SOURCE);
        host.getOpenVerseBook.mockResolvedValue(AFTER);

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        await expect(storage.read(draftKey(SOURCE))).resolves.toBeUndefined();
      });

      it('leaves the draft alone for a book the source has no text for', async () => {
        const { sessions, sessionId, storage } = await sessionGlossingBeta();

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect(await storedLink(storage)).toEqual(betaLink(BEFORE, 'ta-1'));
      });

      it('runs before a command sent after it', async () => {
        const { host, sessions, sessionId } = await sessionGlossingBeta();
        host.getOpenVerseBook.mockResolvedValue(AFTER);

        const reanchoring = sessions.reanchorOpenedBook(sessionId, 'GEN');
        const tokenRef = await sessions.run(sessionId, async (session) => {
          const { draft } = await session.repository.exportAll();
          return draft.analysis.tokenAnalysisLinks[0].token.tokenRef;
        });
        await reanchoring;

        expect(tokenRef).toBe(tokenRefOf(AFTER, 'beta'));
      });

      it('does nothing for a session that is not open', async () => {
        const { host, sessions } = makeSessions();

        await sessions.reanchorOpenedBook('no-such-session', 'GEN');

        expect(host.getOpenVerseBook).not.toHaveBeenCalled();
      });

      it("does nothing for a Paratext 9 import's session", async () => {
        const { host, sessions } = makeSessions([makeImport()]);
        const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect(host.getOpenVerseBook).not.toHaveBeenCalled();
      });
    });

    describe('in a later session', () => {
      /**
       * A session glossing "beta", with a spy on its reads of a book's links. An earlier session on
       * its draft opened Genesis as `AFTER` reads it.
       */
      async function reopenedAfterAnchoring() {
        const made = await sessionGlossingBeta();
        made.host.getOpenVerseBook.mockResolvedValue(AFTER);
        await made.sessions.reanchorOpenedBook(made.sessionId, 'GEN');
        await made.sessions.close(made.sessionId);
        const { sessionId } = await made.sessions.open(SOURCE);
        const read = await made.sessions.run(sessionId, async (session) =>
          jest.spyOn(session.repository, 'findLinksInBooks'),
        );
        return { ...made, sessionId, read };
      }

      /**
       * Stages a second gloss of "beta", linked where `AFTER` has it, and has the edit re-anchor
       * Genesis to `BEFORE`.
       */
      async function relinkingBeta(buffer: ChangeBuffer) {
        buffer.create('tokenAnalyses', { ...FIXTURE_STAMPS, id: 'ta-2', surfaceText: 'beta' });
        await buffer.findLinksInBooks(['GEN']);
        buffer.put('tokenAnalysisLinks', betaLink(AFTER, 'ta-2'));
        return { reanchorTo: [BEFORE] };
      }

      it('skips the first pass of a book stored as anchored to its text', async () => {
        const { sessions, sessionId, read } = await reopenedAfterAnchoring();

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect(read).not.toHaveBeenCalled();
      });

      it("skips the whole-text read's first pass of a book stored as anchored to its text", async () => {
        const { sessions, read } = await reopenedAfterAnchoring();

        await sessions.reanchorBook(SOURCE, AFTER);

        expect(read).not.toHaveBeenCalled();
      });

      it('re-anchors a book whose text changed since it was stored as anchored', async () => {
        const { host, sessions, sessionId, storage } = await reopenedAfterAnchoring();
        host.getOpenVerseBook.mockResolvedValue(BEFORE);

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(BEFORE, 'beta'));
      });

      it('re-anchors a book whose text returns to its stored version after other text', async () => {
        const { host, sessions, sessionId, storage } = await reopenedAfterAnchoring();
        host.getOpenVerseBook.mockResolvedValueOnce(BEFORE).mockResolvedValue(AFTER);

        await sessions.reanchorOpenedBook(sessionId, 'GEN');
        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(AFTER, 'beta'));
      });

      it('re-anchors a book stored as anchored once an edit has re-anchored it to other text', async () => {
        const { sessions, sessionId, storage } = await reopenedAfterAnchoring();
        await sessions.edit(sessionId, 'relink', relinkingBeta);

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(AFTER, 'beta'));
      });

      it('re-anchors, in a later session, a book stored as anchored once an edit has re-anchored it to other text', async () => {
        const { sessions, sessionId, storage } = await reopenedAfterAnchoring();
        await sessions.edit(sessionId, 'relink', relinkingBeta);
        await sessions.close(sessionId);
        const reopened = await sessions.open(SOURCE);

        await sessions.reanchorOpenedBook(reopened.sessionId, 'GEN');

        expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(AFTER, 'beta'));
      });

      it('re-anchors a book stored as anchored once an edit has re-anchored it, though reading the draft after then fails', async () => {
        const { sessions, sessionId, storage } = await reopenedAfterAnchoring();
        await sessions.run(sessionId, async (session) =>
          jest
            .spyOn(session.repository, 'getState')
            .mockRejectedValueOnce(new Error('read failed')),
        );
        await expect(
          sessions.edit(sessionId, 'relink', relinkingBeta, { unsavedMark: 'keep' }),
        ).rejects.toThrow('read failed');

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect((await storedLink(storage)).token.tokenRef).toBe(tokenRefOf(AFTER, 'beta'));
      });

      it('re-anchors a book stored as anchored once the text has lacked it', async () => {
        const { sessions, sessionId, read } = await reopenedAfterAnchoring();
        await sessions.reanchorMissingBooks(SOURCE, []);
        read.mockClear();

        await sessions.reanchorOpenedBook(sessionId, 'GEN');

        expect(read).toHaveBeenCalled();
      });
    });
  });

  describe('settled', () => {
    it("settles once the source's session has run what was sent before", async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      const command = deferred();
      sessions.run(sessionId, () => command.promise);
      let isSettled = false;

      const settling = sessions.settled(SOURCE).then(() => {
        isSettled = true;
        return isSettled;
      });
      await flushPromises();
      expect(isSettled).toBe(false);
      command.resolve();
      await settling;

      expect(isSettled).toBe(true);
    });

    it("settles once the whole-text read's passes sent before have run", async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      const readLinkedBooks = await sessions.run(sessionId, async (session) =>
        jest.spyOn(session.repository, 'findLinkedBooks'),
      );
      const command = deferred();
      const sent = [
        sessions.run(sessionId, () => command.promise),
        sessions.reanchorMissingBooks(SOURCE, []),
        sessions.reanchorMissingBooks(SOURCE, []),
      ];

      const settling = sessions.settled(SOURCE);
      command.resolve();
      await settling;

      expect(readLinkedBooks).toHaveBeenCalledTimes(2);
      await Promise.all(sent);
    });

    it('settles even when a command sent before fails', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);
      sessions
        .run(sessionId, async () => {
          throw new Error('failed');
        })
        .catch(() => {});

      await expect(sessions.settled(SOURCE)).resolves.toBeUndefined();
    });

    it('settles at once for a source with no session open', async () => {
      await expect(makeSessions().sessions.settled(SOURCE)).resolves.toBeUndefined();
    });
  });

  describe('setAnalysisLanguage', () => {
    it('sets the language the commands sent after it read', async () => {
      const { sessions } = makeSessions();
      const { sessionId } = await sessions.open(SOURCE);

      await sessions.setAnalysisLanguage(sessionId, 'fr');

      await expect(
        sessions.run(sessionId, async ({ analysisLanguage }) => analysisLanguage),
      ).resolves.toBe('fr');
    });

    it("sets the language of a Paratext 9 import's session", async () => {
      const { sessions } = makeSessions([makeImport()]);
      const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');

      await sessions.setAnalysisLanguage(sessionId, 'fr');

      await expect(
        sessions.run(sessionId, async ({ analysisLanguage }) => analysisLanguage),
      ).resolves.toBe('fr');
    });

    it('refuses a session that is not open', async () => {
      const { sessions } = makeSessions();

      await expect(sessions.setAnalysisLanguage('not-a-session', 'fr')).rejects.toThrow(
        'no session not-a-session is open',
      );
    });
  });
});

describe('AnalysisSessions save targets', () => {
  const payload = (id: string) => ({ id, ...FIXTURE_STAMPS, surfaceText: id });
  const adding = (id: string) => async (buffer: ChangeBuffer) => {
    buffer.create('tokenAnalyses', payload(id));
  };
  const removing = (id: string) => async (buffer: ChangeBuffer) => {
    buffer.delete('tokenAnalyses', payload(id));
  };
  const storedDraft = async (storage: ReturnType<typeof makeSessions>['storage']) =>
    (await new DraftRepository(storage, SOURCE, silentLogger()).exportAll()).draft;
  const scopeOf = (sessions: AnalysisSessions, sessionId: string) =>
    sessions.run(sessionId, async ({ scope }) => scope);

  it('saves the draft to another project from now on, keeping what there is to undo', async () => {
    const { sessions } = makeSessions([makeStubProject('proj-1'), makeStubProject('proj-2')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');
    await sessions.edit(sessionId, 'add', adding('a'));

    await sessions.setSaveTarget(sessionId, 'proj-2');

    await expect(scopeOf(sessions, sessionId)).resolves.toStrictEqual({
      kind: 'draft',
      sourceProjectId: SOURCE,
      interlinearProjectId: 'proj-2',
    });
    await expect(sessions.undo(sessionId)).resolves.toMatchObject({ changes: { intent: 'add' } });
  });

  it('saves the draft to no project once its target is cleared', async () => {
    const { sessions } = makeSessions([makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await sessions.setSaveTarget(sessionId, undefined);

    await expect(scopeOf(sessions, sessionId)).resolves.toStrictEqual({
      kind: 'draft',
      sourceProjectId: SOURCE,
    });
  });

  it('refuses a target the source has no project for, keeping the one it had', async () => {
    const { sessions } = makeSessions([makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await expect(sessions.setSaveTarget(sessionId, 'gone')).rejects.toThrow(
      'has no interlinear project gone',
    );
    await expect(scopeOf(sessions, sessionId)).resolves.toMatchObject({
      interlinearProjectId: 'proj-1',
    });
  });

  it('refuses a Paratext 9 import as the target of a draft', async () => {
    const { sessions } = makeSessions([makeImport()]);
    const { sessionId } = await sessions.open(SOURCE);

    await expect(sessions.setSaveTarget(sessionId, 'import-id')).rejects.toThrow(
      'cannot save a draft to the Paratext 9 import import-id',
    );
  });

  it('refuses to retarget a session on a Paratext 9 import', async () => {
    const { sessions } = makeSessions([makeImport(), makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, undefined, 'import-id');

    await expect(sessions.setSaveTarget(sessionId, 'proj-1')).rejects.toThrow(
      ReadOnlyAnalysisError,
    );
  });

  it('opens on the draft with no project to save to when the source has no such project', async () => {
    const { sessions } = makeSessions([
      { ...makeStubProject('proj-1'), sourceProjectId: OTHER_SOURCE },
    ]);

    const opened = await sessions.open(SOURCE, 'proj-1');

    expect(opened).toMatchObject({ readOnly: false, projectMissing: true });
    await expect(scopeOf(sessions, opened.sessionId)).resolves.toStrictEqual({
      kind: 'draft',
      sourceProjectId: SOURCE,
    });
  });

  it('marks a saved draft holding analysis unsaved when it opens on a missing project', async () => {
    const { sessions, storage } = makeSessions();
    const first = await sessions.open(SOURCE);
    await sessions.edit(first.sessionId, 'add', adding('a'), { unsavedMark: 'clear' });

    await sessions.open(SOURCE, 'gone');

    await expect(storedDraft(storage)).resolves.toMatchObject({ dirty: true });
  });

  it('leaves an empty, saved draft saved when it opens on a missing project', async () => {
    const { sessions, storage } = makeSessions();

    await sessions.open(SOURCE, 'gone');

    await expect(storedDraft(storage)).resolves.toMatchObject({ dirty: false });
  });

  it('leaves a saved draft holding analysis saved when it opens on a missing import', async () => {
    const { sessions, storage } = makeSessions();
    const first = await sessions.open(SOURCE);
    await sessions.edit(first.sessionId, 'add', adding('a'), { unsavedMark: 'clear' });

    const opened = await sessions.open(SOURCE, undefined, 'gone');

    expect(opened).toMatchObject({ readOnly: false, projectMissing: true });
    await expect(storedDraft(storage)).resolves.toMatchObject({ dirty: false });
  });

  it('refuses to open a draft saving to a Paratext 9 import', async () => {
    const { sessions } = makeSessions([makeImport()]);

    await expect(sessions.open(SOURCE, 'import-id')).rejects.toThrow(
      'cannot save a draft to the Paratext 9 import import-id',
    );
  });

  it('refuses to open a project that is not a Paratext 9 import as one', async () => {
    const { sessions } = makeSessions([makeStubProject('proj-1')]);

    await expect(sessions.open(SOURCE, undefined, 'proj-1')).rejects.toThrow(
      'proj-1 is not a Paratext 9 import',
    );
  });

  it('refuses to open on both a project and an import', async () => {
    const { sessions } = makeSessions([makeStubProject('proj-1'), makeImport()]);

    await expect(sessions.open(SOURCE, 'proj-1', 'import-id')).rejects.toThrow(
      'cannot open a session on both proj-1 and the Paratext 9 import import-id',
    );
  });

  it('writes nothing to an unsaved draft when it opens on a missing project', async () => {
    const { sessions } = makeSessions();
    const first = await sessions.open(SOURCE);
    await sessions.edit(first.sessionId, 'add', adding('a'));
    const apply = jest.spyOn(DraftRepository.prototype, 'apply');

    await sessions.open(SOURCE, 'gone');

    expect(apply).not.toHaveBeenCalled();
  });

  it('marks a draft holding analysis unsaved once its project is deleted', async () => {
    const { sessions, storage } = makeSessions([makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');
    await sessions.edit(sessionId, 'add', adding('a'), { unsavedMark: 'clear' });

    await sessions.detachFromProject(sessionId);

    await expect(storedDraft(storage)).resolves.toMatchObject({ dirty: true });
    await expect(scopeOf(sessions, sessionId)).resolves.toStrictEqual({
      kind: 'draft',
      sourceProjectId: SOURCE,
    });
  });

  it('counts no content the history holds as saved once its project is deleted', async () => {
    const { sessions, storage } = makeSessions([makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');
    await sessions.edit(sessionId, 'add', adding('a'), { unsavedMark: 'clear' });
    await sessions.edit(sessionId, 'add b', adding('b'));

    await sessions.detachFromProject(sessionId);
    await sessions.undo(sessionId);

    await expect(storedDraft(storage)).resolves.toMatchObject({ dirty: true });
  });

  it('marks the draft saved when an undo leads back to the empty draft it opened on, once its project is deleted', async () => {
    const { sessions, storage } = makeSessions([makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');
    await sessions.edit(sessionId, 'add', adding('a'));

    await sessions.detachFromProject(sessionId);
    await sessions.undo(sessionId);

    await expect(storedDraft(storage)).resolves.toMatchObject({ dirty: false });
  });

  it('marks the draft saved when an undo leads back to an empty draft that a discard restored, once its project is deleted', async () => {
    const { sessions, storage } = makeSessions([makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');
    await sessions.edit(sessionId, 'add', adding('a'), { unsavedMark: 'clear' });
    await sessions.edit(sessionId, 'remove', removing('a'), { unsavedMark: 'clear' });
    await sessions.edit(sessionId, 'add b', adding('b'));

    await sessions.detachFromProject(sessionId);
    await sessions.undo(sessionId);

    await expect(storedDraft(storage)).resolves.toMatchObject({ dirty: false });
  });

  it('marks the draft saved when an undo leads back to an empty draft that an edit kept saved, once its project is deleted', async () => {
    const { sessions, storage } = makeSessions([makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');
    await sessions.edit(sessionId, 'add', adding('a'), { unsavedMark: 'clear' });
    await sessions.edit(sessionId, 'remove', removing('a'), { unsavedMark: 'keep' });
    await sessions.edit(sessionId, 'add b', adding('b'));

    await sessions.detachFromProject(sessionId);
    await sessions.undo(sessionId);

    await expect(storedDraft(storage)).resolves.toMatchObject({ dirty: false });
  });

  it('marks the draft saved when an undo leads back to an empty draft that a discard changing nothing marked saved, once its project is deleted', async () => {
    const { sessions, storage } = makeSessions([makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');
    await sessions.edit(sessionId, 'add', adding('a'), { unsavedMark: 'clear' });
    await sessions.edit(sessionId, 'remove', removing('a'));
    await sessions.edit(sessionId, 'discard', async () => {}, { unsavedMark: 'clear' });
    await sessions.edit(sessionId, 'add b', adding('b'));

    await sessions.detachFromProject(sessionId);
    await sessions.undo(sessionId);

    await expect(storedDraft(storage)).resolves.toMatchObject({ dirty: false });
  });

  it('leaves an empty, saved draft saved once its project is deleted', async () => {
    const { sessions, storage } = makeSessions([makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await sessions.detachFromProject(sessionId);

    await expect(storedDraft(storage)).resolves.toMatchObject({ dirty: false });
  });
});

describe('AnalysisSessions on the C# store', () => {
  /**
   * Sessions turned onto the C# store. Their host opens `proj-1` on an in-memory store apart from
   * the drafts.
   */
  function onCSharpStore(projects = [makeStubProject('proj-1')]) {
    const made = makeSessions(projects);
    const store = new DraftRepository(memoryStorage().storage, SOURCE, silentLogger());
    made.host.openCSharpRepository.mockResolvedValue(store);
    made.sessions.setCSharpStore(true);
    return { ...made, store };
  }

  it('opens the named project on the C# store rather than a draft', async () => {
    const { host, sessions } = onCSharpStore();

    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await expect(sessions.run(sessionId, async ({ scope }) => scope)).resolves.toStrictEqual({
      kind: 'csharp',
      sourceProjectId: SOURCE,
      interlinearProjectId: 'proj-1',
    });
    expect(host.openCSharpRepository).toHaveBeenCalledWith(
      toProjectSummary(makeStubProject('proj-1')),
    );
    expect(host.openDraftRepository).not.toHaveBeenCalled();
  });

  it('replies that the session edits its project on the C# store', async () => {
    const { sessions } = onCSharpStore();

    await expect(sessions.open(SOURCE, 'proj-1')).resolves.toMatchObject({
      onCSharpStore: true,
      projectsOpenOnCSharpStore: true,
    });
  });

  it('creates a project and opens it on the C# store when the open names none', async () => {
    const { host, sessions } = onCSharpStore();

    const { sessionId } = await sessions.open(SOURCE);

    await expect(sessions.run(sessionId, async ({ scope }) => scope)).resolves.toStrictEqual({
      kind: 'csharp',
      sourceProjectId: SOURCE,
      interlinearProjectId: 'created',
    });
    expect(host.openDraftRepository).not.toHaveBeenCalled();
  });

  it('replies with the project that it created', async () => {
    const { sessions } = onCSharpStore();

    const opened = await sessions.open(SOURCE);

    expect(opened.createdProject).toMatchObject({ id: 'created', sourceProjectId: SOURCE });
  });

  it('creates the project in the first interface language', async () => {
    const { host, sessions } = onCSharpStore();
    host.getInterfaceLanguages.mockResolvedValue(['fr', 'en']);

    await sessions.open(SOURCE);

    expect(host.createProject).toHaveBeenCalledWith(SOURCE, ['fr']);
  });

  it('creates the project in the undetermined language when the platform lists none', async () => {
    const { host, sessions } = onCSharpStore();

    await sessions.open(SOURCE);

    expect(host.createProject).toHaveBeenCalledWith(SOURCE, [UNDETERMINED_LANGUAGE]);
  });

  it('creates no project when the open names one', async () => {
    const { host, sessions } = onCSharpStore();

    const opened = await sessions.open(SOURCE, 'proj-1');

    expect(host.createProject).not.toHaveBeenCalled();
    expect(opened.createdProject).toBeUndefined();
  });

  it('creates no project for an open that names none while the C# store is off', async () => {
    const { host, sessions } = makeSessions();

    await sessions.open(SOURCE);

    expect(host.createProject).not.toHaveBeenCalled();
  });

  it('reopens the project that a failed open created, replying with it, rather than creating another', async () => {
    // Listed under the id that the host's `createProject` gives, so the source still has it.
    const { host, sessions } = onCSharpStore([makeStubProject('created')]);
    host.openCSharpRepository.mockRejectedValueOnce(new Error('the host is gone'));
    await expect(sessions.open(SOURCE)).rejects.toThrow('the host is gone');

    const opened = await sessions.open(SOURCE);

    expect(host.createProject).toHaveBeenCalledTimes(1);
    expect(host.openCSharpRepository).toHaveBeenLastCalledWith(
      toProjectSummary(makeStubProject('created')),
    );
    expect(opened.createdProject).toStrictEqual(toProjectSummary(makeStubProject('created')));
  });

  it('creates another project when the one that a failed open created is gone', async () => {
    const { host, sessions } = onCSharpStore([]);
    host.openCSharpRepository.mockRejectedValueOnce(new Error('the host is gone'));
    await expect(sessions.open(SOURCE)).rejects.toThrow('the host is gone');

    await sessions.open(SOURCE);

    expect(host.createProject).toHaveBeenCalledTimes(2);
  });

  it('creates another project for each open naming none once an earlier one opened', async () => {
    // Listed under the id that the host's `createProject` gives, so a stale reopen would find it.
    const { host, sessions } = onCSharpStore([makeStubProject('created')]);
    await sessions.open(SOURCE);

    await sessions.open(SOURCE);

    expect(host.createProject).toHaveBeenCalledTimes(2);
  });

  it('replies that projects do not open on the C# store when the host cannot reach it', async () => {
    const { host } = makeSessions([makeStubProject('proj-1')]);
    const sessions = new AnalysisSessions({ ...host, openCSharpRepository: undefined });
    sessions.setCSharpStore(true);

    await expect(sessions.open(SOURCE, 'proj-1')).resolves.toMatchObject({
      onCSharpStore: false,
      projectsOpenOnCSharpStore: false,
    });
  });

  it('opens the named project on its draft until turned on', async () => {
    const { host, sessions } = makeSessions([makeStubProject('proj-1')]);

    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await expect(sessions.run(sessionId, async ({ scope }) => scope)).resolves.toMatchObject({
      kind: 'draft',
    });
    expect(host.openCSharpRepository).not.toHaveBeenCalled();
  });

  it('opens the named project on its draft once turned off again', async () => {
    const { host, sessions } = onCSharpStore();
    sessions.setCSharpStore(false);

    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await expect(sessions.run(sessionId, async ({ scope }) => scope)).resolves.toMatchObject({
      kind: 'draft',
    });
    expect(host.openCSharpRepository).not.toHaveBeenCalled();
  });

  it('refuses to open a project that the C# store holds while the store is off', async () => {
    const { host, sessions } = makeSessions([makeStubProject('proj-1')]);
    host.isStoreProject.mockResolvedValue(true);

    await expect(sessions.open(SOURCE, 'proj-1')).rejects.toThrow(StoreOffError);
    expect(host.openDraftRepository).not.toHaveBeenCalled();
    expect(sessions.sessionIdFor(SOURCE)).toBeUndefined();
  });

  it('opens a project marked as on the C# store there while the store is on', async () => {
    const { host, sessions } = onCSharpStore();
    host.isStoreProject.mockResolvedValue(true);

    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await expect(sessions.run(sessionId, async ({ scope }) => scope)).resolves.toMatchObject({
      kind: 'csharp',
    });
  });

  it('opens the named project on its draft when the host offers no C# store', async () => {
    const { host } = makeSessions([makeStubProject('proj-1')]);
    const sessions = new AnalysisSessions({ ...host, openCSharpRepository: undefined });
    sessions.setCSharpStore(true);

    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await expect(sessions.run(sessionId, async ({ scope }) => scope)).resolves.toStrictEqual({
      kind: 'draft',
      sourceProjectId: SOURCE,
      interlinearProjectId: 'proj-1',
    });
  });

  it('stores each edit in the project on the C# store', async () => {
    const { sessions, store } = onCSharpStore();
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await sessions.edit(sessionId, 'add', async (buffer) => {
      buffer.create('tokenAnalyses', { id: 'ta-1', ...FIXTURE_STAMPS, surfaceText: 'In' });
    });

    await expect(store.getTokenAnalyses(['ta-1'])).resolves.toMatchObject([
      { id: 'ta-1', surfaceText: 'In' },
    ]);
  });

  it('releases no draft when the session closes', async () => {
    const { host, sessions } = onCSharpStore();
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await sessions.close(sessionId);

    expect(host.releaseDraftRepository).not.toHaveBeenCalled();
  });

  it("releases the source on the C# store once the session's queued commands settle", async () => {
    const { host, sessions } = onCSharpStore();
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');
    const command = deferred();
    const queued = sessions.run(sessionId, () => command.promise);

    const closed = sessions.close(sessionId);
    await flushPromises();
    expect(host.releaseCSharpSource).not.toHaveBeenCalled();
    command.resolve();
    await Promise.all([queued, closed]);

    expect(host.releaseCSharpSource).toHaveBeenCalledWith(SOURCE);
  });

  it('releases the source on the C# store when opening the project there fails', async () => {
    const { host, sessions } = onCSharpStore();
    host.openCSharpRepository.mockRejectedValue(new Error('the move failed'));

    await expect(sessions.open(SOURCE, 'proj-1')).rejects.toThrow('the move failed');

    expect(host.releaseCSharpSource).toHaveBeenCalledWith(SOURCE);
  });

  it('reports the failed open when releasing the source fails too', async () => {
    const { host, sessions } = onCSharpStore();
    host.openCSharpRepository.mockRejectedValue(new Error('the move failed'));
    host.releaseCSharpSource.mockRejectedValue(new Error('the host is gone'));

    await expect(sessions.open(SOURCE, 'proj-1')).rejects.toThrow('the move failed');
    expect(host.releaseCSharpSource).toHaveBeenCalledWith(SOURCE);
  });

  it("releases the source on the C# store before opening another of the source's projects", async () => {
    const { host, sessions } = onCSharpStore([
      makeStubProject('proj-1'),
      makeStubProject('proj-2'),
    ]);
    await sessions.open(SOURCE, 'proj-1');
    const order: string[] = [];
    host.releaseCSharpSource.mockImplementation(async () => {
      order.push('release');
    });
    host.openCSharpRepository.mockImplementation(async () => {
      order.push('open');
      return new DraftRepository(memoryStorage().storage, SOURCE, silentLogger());
    });

    await sessions.open(SOURCE, 'proj-2');

    expect(order).toStrictEqual(['release', 'open']);
  });

  it('replies to each edit that the project holds it saved, since the C# store commits it', async () => {
    const { sessions } = onCSharpStore();
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    const reply = await sessions.edit(sessionId, 'add', async (buffer) => {
      buffer.create('tokenAnalyses', { id: 'ta-1', ...FIXTURE_STAMPS, surfaceText: 'In' });
    });

    expect(reply).toMatchObject({ dirty: false });
  });

  it("leaves the saved mark out of an edit's reply on a draft", async () => {
    const { sessions } = makeSessions([makeStubProject('proj-1')]);
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    const reply = await sessions.edit(sessionId, 'add', async (buffer) => {
      buffer.create('tokenAnalyses', { id: 'ta-1', ...FIXTURE_STAMPS, surfaceText: 'In' });
    });

    expect(reply).not.toHaveProperty('dirty');
  });

  it('tells that a session edits the project on the C# store', async () => {
    const { sessions } = onCSharpStore();
    await sessions.open(SOURCE, 'proj-1');

    expect(sessions.editsOnCSharpStore('proj-1')).toBe(true);
  });

  it('tells that no session edits another project on the C# store', async () => {
    const { sessions } = onCSharpStore();
    await sessions.open(SOURCE, 'proj-1');

    expect(sessions.editsOnCSharpStore('proj-2')).toBe(false);
  });

  it('tells that no session edits the project on the C# store while it is open on its draft', async () => {
    const { sessions } = makeSessions([makeStubProject('proj-1')]);
    await sessions.open(SOURCE, 'proj-1');

    expect(sessions.editsOnCSharpStore('proj-1')).toBe(false);
  });

  it('refuses to save to another project, keeping the one it edits', async () => {
    const { sessions } = onCSharpStore();
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await expect(sessions.setSaveTarget(sessionId, 'proj-2')).rejects.toThrow(
      'keeps no draft to save to another project',
    );
    await expect(sessions.run(sessionId, async ({ scope }) => scope)).resolves.toMatchObject({
      kind: 'csharp',
      interlinearProjectId: 'proj-1',
    });
  });

  it('refuses to detach from its project, keeping the one it edits', async () => {
    const { sessions } = onCSharpStore();
    const { sessionId } = await sessions.open(SOURCE, 'proj-1');

    await expect(sessions.detachFromProject(sessionId)).rejects.toThrow(
      'keeps no draft to detach from its project',
    );
    await expect(sessions.run(sessionId, async ({ scope }) => scope)).resolves.toMatchObject({
      kind: 'csharp',
      interlinearProjectId: 'proj-1',
    });
  });
});
