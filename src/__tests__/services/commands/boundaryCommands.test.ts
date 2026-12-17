/// <reference types="jest" />

import type { DraftProject, PhraseAnalysisLink, TokenSnapshot } from 'interlinearizer';
import { AnalysisSessions } from '../../../services/analysisSessions';
import { splitSegment } from '../../../services/commands/boundaryCommands';
import { DraftRepository } from '../../../services/draftRepository';
import { emptyAnalysis, emptyDraft } from '../../../types/empty-factories';
import {
  FIXTURE_STAMPS,
  makeVerseBook,
  memoryStorage,
  seedRepository,
  silentLogger,
} from '../../test-helpers';

const NOW = '2026-06-01T00:00:00.000Z';
const SOURCE = 'src-project';

const VERSE_BOOK = makeVerseBook([
  { sid: 'GEN 29:4', text: 'And Jacob said unto them.' },
  { sid: 'GEN 29:5', text: 'And he said unto them.' },
]);

const AND_1: TokenSnapshot = { tokenRef: 'GEN 29:4:0', surfaceText: 'And' };
const JACOB: TokenSnapshot = { tokenRef: 'GEN 29:4:4', surfaceText: 'Jacob' };
const UNTO: TokenSnapshot = { tokenRef: 'GEN 29:4:15', surfaceText: 'unto' };
const AND_2: TokenSnapshot = { tokenRef: 'GEN 29:5:0', surfaceText: 'And' };

function phraseLink(id: string, analysisId: string, tokens: TokenSnapshot[]): PhraseAnalysisLink {
  return { id, analysisId, ...FIXTURE_STAMPS, status: 'approved', tokens };
}

/** A draft whose verses 4 and 5 are merged, holding `phraseAnalysisLinks` over payload `pa-1`. */
function draftWith(...phraseAnalysisLinks: PhraseAnalysisLink[]): DraftProject {
  return {
    ...emptyDraft(SOURCE),
    analysisLanguages: ['en'],
    segmentation: { removedVerseStarts: [AND_2.tokenRef], addedStarts: [] },
    analysis: {
      ...emptyAnalysis(),
      phraseAnalyses: [{ id: 'pa-1', ...FIXTURE_STAMPS, surfaceText: 'And Jacob unto' }],
      phraseAnalysisLinks,
    },
  };
}

/** Makes ids in a fixed sequence. */
function idSequence(): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `id-${next}`;
  };
}

describe('splitSegment', () => {
  it('reverts the boundaries and the phrases it broke as one undo step, and redoes both', async () => {
    const { storage } = memoryStorage();
    const logger = silentLogger();
    const seeded = draftWith(phraseLink('pl-1', 'pa-1', [AND_1, JACOB, UNTO]));
    await seedRepository(new DraftRepository(storage, SOURCE, logger), seeded);
    const sessions = new AnalysisSessions({
      findProject: async () => undefined,
      createProject: async () => {
        throw new Error('no projects created here');
      },
      openDraftRepository: (sourceProjectId) =>
        new DraftRepository(storage, sourceProjectId, logger),
      releaseDraftRepository: async () => {},
      isStoreProject: async () => false,
      openPt9ImportRepository: () => {
        throw new Error('no import in this test');
      },
      getInterfaceLanguages: async () => [],
      startTextRead: async () => {},
      stopTextRead: async () => {},
      holdTextRead: () => {},
      heldBook: () => undefined,
      getOpenVerseBook: async () => undefined,
      reportChange: () => {},
    });
    const stored = async () => {
      const { draft } = await new DraftRepository(storage, SOURCE, logger).exportAll();
      return { segmentation: draft.segmentation, analysis: draft.analysis };
    };
    const { sessionId } = await sessions.open(SOURCE);

    await sessions.edit(sessionId, 'splitSegment', (buffer) =>
      splitSegment(buffer, {
        verseBook: VERSE_BOOK,
        tokenRef: UNTO.tokenRef,
        now: NOW,
        newId: idSequence(),
      }),
    );
    const split = await stored();

    expect(split.segmentation).toStrictEqual({
      removedVerseStarts: [AND_2.tokenRef],
      addedStarts: [UNTO],
    });
    expect(split.analysis.phraseAnalysisLinks.map(({ tokens }) => tokens)).toStrictEqual([
      [AND_1, JACOB],
    ]);
    await sessions.undo(sessionId);
    await expect(stored()).resolves.toStrictEqual({
      segmentation: seeded.segmentation,
      analysis: seeded.analysis,
    });
    await sessions.redo(sessionId);
    await expect(stored()).resolves.toStrictEqual(split);
  });
});
