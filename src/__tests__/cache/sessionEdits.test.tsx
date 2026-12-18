/// <reference types="jest" />

import papi, { logger } from '@papi/frontend';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { PageClient } from '../../cache/pageClient';
import { PageClientProvider } from '../../cache/pageHooks';
import {
  useAnalysisRowDispatch,
  useApproveAnalysisDispatch,
  useConfirmMorphemesDispatch,
  useGlossCommand,
  useMorphemeBreakdownDispatch,
  useMorphemeDeleteDispatch,
  useMorphemeGlossDispatch,
  usePhraseDispatch,
  usePhraseGlossDispatch,
  useSegmentFreeTranslationDispatch,
  useStaleFreeTranslationDispatch,
  useRemovalPreviews,
  useBreakdownPreview,
  useStaleLocationDispatch,
} from '../../cache/sessionEdits';
import { RemovedSegmentError } from '../../types/removed-segment-error';
import { makePhraseLink } from '../test-helpers';
import { sessionOver } from './session-source';

const SNAPSHOTS = [{ tokenRef: 'GEN 29:1:0', surfaceText: 'Then' }];

/** A provider over a session whose commands the tests send to a stubbed `sendCommand`. */
async function sessionWrapper() {
  const made = await sessionOver();
  const client = new PageClient({
    getOutline: () => made.fetchOutline(),
    getSegments: made.fetchPage,
    getPool: made.fetchPool,
  });
  await client.open();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PageClientProvider client={client} sessionId="s-1" analysisLanguage="en">
      {children}
    </PageClientProvider>
  );
  return { client, wrapper };
}

/** Each hook, the edit it makes, and the command and fields that the edit sends. */
const EDITS: [string, () => () => void, string, Record<string, unknown>][] = [
  [
    'useGlossCommand',
    () => {
      const write = useGlossCommand();
      return () => write('GEN 29:1:0', 'Then', 'puis');
    },
    'interlinearizer.writeGloss',
    { tokenRef: 'GEN 29:1:0', surfaceText: 'Then', value: 'puis' },
  ],
  [
    'useApproveAnalysisDispatch',
    () => {
      const approve = useApproveAnalysisDispatch();
      return () => approve('GEN 29:1:0', 'Then', 'ta-then');
    },
    'interlinearizer.approveAnalysisForToken',
    { tokenRef: 'GEN 29:1:0', surfaceText: 'Then', analysisId: 'ta-then' },
  ],
  [
    'useConfirmMorphemesDispatch at a token',
    () => {
      const confirm = useConfirmMorphemesDispatch();
      return () => confirm('ta-then', 'GEN 29:1:0');
    },
    'interlinearizer.confirmAnalysisMorphemes',
    { analysisId: 'ta-then', tokenRef: 'GEN 29:1:0' },
  ],
  [
    'useConfirmMorphemesDispatch at no token',
    () => {
      const confirm = useConfirmMorphemesDispatch();
      return () => confirm('ta-then');
    },
    'interlinearizer.confirmAnalysisMorphemes',
    { analysisId: 'ta-then' },
  ],
  [
    'useMorphemeBreakdownDispatch',
    () => {
      const write = useMorphemeBreakdownDispatch();
      return () => write('GEN 29:1:0', 'Then', ['Th', 'en'], 'en');
    },
    'interlinearizer.writeMorphemes',
    { tokenRef: 'GEN 29:1:0', surfaceText: 'Then', forms: ['Th', 'en'], writingSystem: 'en' },
  ],
  [
    'useMorphemeDeleteDispatch',
    () => {
      const remove = useMorphemeDeleteDispatch();
      return () => remove('GEN 29:1:0');
    },
    'interlinearizer.deleteMorphemes',
    { tokenRef: 'GEN 29:1:0' },
  ],
  [
    'useMorphemeGlossDispatch',
    () => {
      const write = useMorphemeGlossDispatch();
      return () => write('GEN 29:1:0', 'm-1', 'then');
    },
    'interlinearizer.writeMorphemeGloss',
    { tokenRef: 'GEN 29:1:0', morphemeId: 'm-1', value: 'then' },
  ],
  [
    'usePhraseGlossDispatch',
    () => {
      const write = usePhraseGlossDispatch();
      return () => write('pl-1', 'then Jacob');
    },
    'interlinearizer.writePhraseGloss',
    { phraseId: 'pl-1', value: 'then Jacob' },
  ],
  [
    'usePhraseDispatch.createPhrase',
    () => {
      const { createPhrase } = usePhraseDispatch();
      return () => createPhrase(SNAPSHOTS);
    },
    'interlinearizer.createPhrase',
    { tokens: SNAPSHOTS },
  ],
  [
    'usePhraseDispatch.updatePhrase',
    () => {
      const { updatePhrase } = usePhraseDispatch();
      return () => updatePhrase('pl-1', SNAPSHOTS);
    },
    'interlinearizer.updatePhrase',
    { phraseId: 'pl-1', tokens: SNAPSHOTS },
  ],
  [
    'usePhraseDispatch.deletePhrase',
    () => {
      const { deletePhrase } = usePhraseDispatch();
      return () => deletePhrase('pl-1');
    },
    'interlinearizer.deletePhrase',
    { phraseId: 'pl-1' },
  ],
  [
    'usePhraseDispatch.mergePhrases absorbing a phrase',
    () => {
      const { mergePhrases } = usePhraseDispatch();
      return () => mergePhrases('pl-1', SNAPSHOTS, 'pl-2');
    },
    'interlinearizer.mergePhrases',
    { targetPhraseId: 'pl-1', tokens: SNAPSHOTS, absorbedPhraseId: 'pl-2' },
  ],
  [
    'usePhraseDispatch.mergePhrases absorbing a free token',
    () => {
      const { mergePhrases } = usePhraseDispatch();
      return () => mergePhrases('pl-1', SNAPSHOTS, undefined);
    },
    'interlinearizer.mergePhrases',
    { targetPhraseId: 'pl-1', tokens: SNAPSHOTS },
  ],
  [
    'usePhraseDispatch.splitPhrase',
    () => {
      const { splitPhrase } = usePhraseDispatch();
      return () => splitPhrase(makePhraseLink('pl-1', ['GEN 29:1:0', 'GEN 29:1:2']), 'GEN 29:1:0');
    },
    'interlinearizer.splitPhrase',
    { phraseId: 'pl-1', splitAfterTokenRef: 'GEN 29:1:0' },
  ],
  [
    'useSegmentFreeTranslationDispatch adopting a stale one',
    () => {
      const write = useSegmentFreeTranslationDispatch();
      return () => write('GEN 29:1', 'Then his', 'Jacob set out', 'sa-old');
    },
    'interlinearizer.writeSegmentFreeTranslation',
    {
      segmentId: 'GEN 29:1',
      surfaceText: 'Then his',
      value: 'Jacob set out',
      adoptStaleAnalysisId: 'sa-old',
    },
  ],
  [
    'useSegmentFreeTranslationDispatch adopting none',
    () => {
      const write = useSegmentFreeTranslationDispatch();
      return () => write('GEN 29:1', 'Then his', 'Jacob set out');
    },
    'interlinearizer.writeSegmentFreeTranslation',
    { segmentId: 'GEN 29:1', surfaceText: 'Then his', value: 'Jacob set out' },
  ],
  [
    'useStaleFreeTranslationDispatch.keep',
    () => {
      const { keep } = useStaleFreeTranslationDispatch();
      return () => keep('sa-old', 'GEN 29:1', 'Then his');
    },
    'interlinearizer.keepStaleFreeTranslation',
    { analysisId: 'sa-old', segmentId: 'GEN 29:1', surfaceText: 'Then his' },
  ],
  [
    'useStaleFreeTranslationDispatch.discard',
    () => {
      const { discard } = useStaleFreeTranslationDispatch();
      return () => discard('sa-old');
    },
    'interlinearizer.discardStaleFreeTranslation',
    { analysisId: 'sa-old' },
  ],
  [
    'useStaleLocationDispatch.discard',
    () => {
      const { discard } = useStaleLocationDispatch();
      return () => discard('ta-then', 'GEN 29:1:0');
    },
    'interlinearizer.discardStaleAnalysis',
    { analysisId: 'ta-then', tokenRef: 'GEN 29:1:0' },
  ],
  [
    'useStaleLocationDispatch.reapply',
    () => {
      const { reapply } = useStaleLocationDispatch();
      return () => reapply('ta-then', 'GEN 29:1:0', 'GEN 29:2:0', 'And');
    },
    'interlinearizer.reapplyStaleAnalysis',
    {
      analysisId: 'ta-then',
      staleTokenRef: 'GEN 29:1:0',
      tokenRef: 'GEN 29:2:0',
      surfaceText: 'And',
    },
  ],
];

describe('session edit hooks', () => {
  it.each(EDITS)('%s sends its command to the session', async (_name, useEdit, command, fields) => {
    jest.mocked(papi.commands.sendCommand).mockResolvedValue(undefined);
    const { wrapper, client } = await sessionWrapper();
    const { result } = renderHook(useEdit, { wrapper });

    await act(async () => {
      result.current();
      await client.settled();
    });

    expect(papi.commands.sendCommand).toHaveBeenCalledWith(command, {
      sessionId: 's-1',
      changeId: expect.any(String),
      ...fields,
    });
  });

  it('logs an edit the session refuses', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error('read-only'));
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useMorphemeDeleteDispatch(), { wrapper });

    await act(async () => {
      result.current('GEN 29:1:0');
    });

    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: failed to remove the breakdown of GEN 29:1:0',
      expect.any(Error),
    );
  });
});

describe('useSegmentFreeTranslationDispatch', () => {
  it('hands a write refused for a removed segment to its callback, logging nothing', async () => {
    jest
      .mocked(papi.commands.sendCommand)
      .mockRejectedValue(new Error(new RemovedSegmentError('GEN 29:1').message));
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useSegmentFreeTranslationDispatch(), { wrapper });
    const onRemovedSegment = jest.fn();

    await act(async () => {
      result.current('GEN 29:1', 'Then his', 'Jacob set out', undefined, onRemovedSegment);
    });

    expect(onRemovedSegment).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs a write refused for another reason, leaving its callback uncalled', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error('read-only'));
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useSegmentFreeTranslationDispatch(), { wrapper });
    const onRemovedSegment = jest.fn();

    await act(async () => {
      result.current('GEN 29:1', 'Then his', 'Jacob set out', undefined, onRemovedSegment);
    });

    expect(onRemovedSegment).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: failed to write the free translation of GEN 29:1',
      expect.any(Error),
    );
  });

  it('logs a write refused for a removed segment when no callback is given', async () => {
    jest
      .mocked(papi.commands.sendCommand)
      .mockRejectedValue(new Error(new RemovedSegmentError('GEN 29:1').message));
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useSegmentFreeTranslationDispatch(), { wrapper });

    await act(async () => {
      result.current('GEN 29:1', 'Then his', 'Jacob set out');
    });

    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: failed to write the free translation of GEN 29:1',
      expect.any(Error),
    );
  });
});

/** A catalog edit's reply, carrying `extra`. */
function catalogReply(extra: object = {}): string {
  return JSON.stringify({
    changeId: 'c',
    changes: { intent: 'x' },
    poolBuckets: {},
    poolAnalyses: [],
    resegmentedBooks: [],
    staleTranslationBooks: [],
    staleGlossBooks: [],
    canUndo: false,
    canRedo: false,
    ...extra,
  });
}

const MERGED = {
  kind: 'merged',
  survivingAnalysisId: 'ta-other',
  survivingGloss: 'next',
  survivingUsageCount: 1,
} as const;

describe('useAnalysisRowDispatch', () => {
  it('hands back where the reply says a gloss edit left its record', async () => {
    jest.mocked(papi.commands.sendCommand).mockResolvedValue(catalogReply({ outcome: MERGED }));
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useAnalysisRowDispatch(), { wrapper });

    await expect(result.current.writeGloss('ta-then', 'next')).resolves.toStrictEqual(MERGED);
    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.writeAnalysisGloss', {
      sessionId: 's-1',
      changeId: expect.any(String),
      analysisId: 'ta-then',
      value: 'next',
    });
  });

  it('reads an edit the session applied nothing for as made in place', async () => {
    jest.mocked(papi.commands.sendCommand).mockResolvedValue(undefined);
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useAnalysisRowDispatch(), { wrapper });

    await expect(
      result.current.writeMorphemes('ta-then', ['Th', 'en'], 'en'),
    ).resolves.toStrictEqual({
      kind: 'edited',
    });
    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.writeAnalysisMorphemes',
      expect.objectContaining({ analysisId: 'ta-then', forms: ['Th', 'en'], writingSystem: 'en' }),
    );
  });

  it('hands back where the reply says a morpheme gloss edit left its record', async () => {
    jest.mocked(papi.commands.sendCommand).mockResolvedValue(catalogReply({ outcome: MERGED }));
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useAnalysisRowDispatch(), { wrapper });

    await expect(
      result.current.writeMorphemeGloss('ta-then', 'm-1', 'next'),
    ).resolves.toStrictEqual(MERGED);
    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.writeAnalysisMorphemeGloss',
      expect.objectContaining({ analysisId: 'ta-then', morphemeId: 'm-1', value: 'next' }),
    );
  });

  const SENSE = { authority: 'x-test', senseId: 'sense-then' };
  const ENTRY = { authority: 'x-test', entryId: 'entry-then' };
  const senseCommands: [
    string,
    (dispatch: ReturnType<typeof useAnalysisRowDispatch>) => Promise<unknown>,
    object,
  ][] = [
    [
      'linkAnalysisSense',
      (dispatch) => dispatch.linkSense('ta-then', SENSE),
      { analysisId: 'ta-then', senseRef: SENSE },
    ],
    [
      'unlinkAnalysisSense',
      (dispatch) => dispatch.unlinkSense('ta-then', 'next'),
      { analysisId: 'ta-then', keepGloss: 'next' },
    ],
    [
      'linkAnalysisMorphemeSense',
      (dispatch) => dispatch.linkMorphemeSense('ta-then', 'm-1', ENTRY, SENSE),
      { analysisId: 'ta-then', morphemeId: 'm-1', entryRef: ENTRY, senseRef: SENSE },
    ],
    [
      'unlinkAnalysisMorphemeSense',
      (dispatch) => dispatch.unlinkMorphemeSense('ta-then', 'm-1', 'next'),
      { analysisId: 'ta-then', morphemeId: 'm-1', keepGloss: 'next' },
    ],
    [
      'adoptAnalysisSenseGloss',
      (dispatch) => dispatch.adoptSenseGloss('ta-then', 'next'),
      { analysisId: 'ta-then', value: 'next' },
    ],
    [
      'adoptAnalysisMorphemeSenseGloss',
      (dispatch) => dispatch.adoptMorphemeSenseGloss('ta-then', 'm-1', 'next'),
      { analysisId: 'ta-then', morphemeId: 'm-1', value: 'next' },
    ],
  ];

  it.each(senseCommands)(
    'sends %s and hands back where the reply says it left its record',
    async (command, run, args) => {
      jest.mocked(papi.commands.sendCommand).mockResolvedValue(catalogReply({ outcome: MERGED }));
      const { wrapper } = await sessionWrapper();
      const { result } = renderHook(() => useAnalysisRowDispatch(), { wrapper });

      await expect(run(result.current)).resolves.toStrictEqual(MERGED);
      expect(papi.commands.sendCommand).toHaveBeenCalledWith(
        `interlinearizer.${command}`,
        expect.objectContaining(args),
      );
    },
  );

  it('hands back where the reply says a merge left its survivor', async () => {
    jest
      .mocked(papi.commands.sendCommand)
      .mockResolvedValue(catalogReply({ outcome: { kind: 'edited' } }));
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useAnalysisRowDispatch(), { wrapper });
    const content = { gloss: 'next', morphemes: [] };

    await expect(result.current.mergeAll('ta-then', ['ta-2'], content)).resolves.toStrictEqual({
      kind: 'edited',
    });
    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.mergeAnalysesInto',
      expect.objectContaining({
        survivorAnalysisId: 'ta-then',
        mergedAnalysisIds: ['ta-2'],
        content,
      }),
    );
  });

  it('names the records a gloss clear left empty', async () => {
    jest
      .mocked(papi.commands.sendCommand)
      .mockResolvedValue(catalogReply({ emptiedAnalysisIds: ['ta-then'] }));
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useAnalysisRowDispatch(), { wrapper });

    await expect(result.current.clearGlosses(['ta-then', 'ta-2'])).resolves.toStrictEqual([
      'ta-then',
    ]);
    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.clearAnalysisGlosses',
      expect.objectContaining({ analysisIds: ['ta-then', 'ta-2'] }),
    );
  });

  it('names no records for a gloss clear the session applied nothing for', async () => {
    jest.mocked(papi.commands.sendCommand).mockResolvedValue(undefined);
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useAnalysisRowDispatch(), { wrapper });

    await expect(result.current.clearGlosses(['ta-then'])).resolves.toStrictEqual([]);
  });

  it('deletes records through the session', async () => {
    jest.mocked(papi.commands.sendCommand).mockResolvedValue(undefined);
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useAnalysisRowDispatch(), { wrapper });

    await result.current.deleteAnalyses(['ta-then']);

    expect(papi.commands.sendCommand).toHaveBeenCalledWith(
      'interlinearizer.deleteAnalyses',
      expect.objectContaining({ analysisIds: ['ta-then'] }),
    );
  });

  it('logs and rejects an edit the session refuses', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error('refused'));
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useAnalysisRowDispatch(), { wrapper });

    await expect(result.current.deleteAnalyses(['ta-then'])).rejects.toThrow('refused');
    expect(logger.error).toHaveBeenCalledWith(
      'Interlinearizer: failed to deleteAnalyses',
      expect.any(Error),
    );
  });
});

describe('useBreakdownPreview', () => {
  it('logs a preview the session cannot answer, and takes the edit to lose annotation', async () => {
    jest.mocked(papi.commands.sendCommand).mockRejectedValue(new Error('closed'));
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const { wrapper } = await sessionWrapper();

    const { result } = renderHook(() => useBreakdownPreview('GEN 29:1:0', true), { wrapper });

    await waitFor(() =>
      expect(result.current).toStrictEqual({ solelyOwned: true, resetLosesAnnotation: true }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'Interlinearizer: could not preview a breakdown edit at GEN 29:1:0',
      expect.any(Error),
    );
  });
});

describe('useRemovalPreviews', () => {
  it.each([
    [
      'a gloss clear',
      (previews: ReturnType<typeof useRemovalPreviews>) => previews.clearGlosses(['ta-then']),
      { intent: 'clearAnalysisGlosses', analysisIds: ['ta-then'] },
    ],
    [
      'a stale discard',
      (previews: ReturnType<typeof useRemovalPreviews>) =>
        previews.discardStale('ta-then', 'GEN 29:1:0'),
      { intent: 'discardStaleAnalysis', analysisId: 'ta-then', tokenRef: 'GEN 29:1:0' },
    ],
    [
      'a stale reapply',
      (previews: ReturnType<typeof useRemovalPreviews>) =>
        previews.reapplyStale('ta-then', 'GEN 29:1:0', 'GEN 29:2:0', 'And'),
      {
        intent: 'reapplyStaleAnalysis',
        analysisId: 'ta-then',
        staleTokenRef: 'GEN 29:1:0',
        tokenRef: 'GEN 29:2:0',
        surfaceText: 'And',
      },
    ],
  ])('asks the session what %s would remove', async (_name, preview, request) => {
    jest.mocked(papi.commands.sendCommand).mockResolvedValue('["ta-then"]');
    const { wrapper } = await sessionWrapper();
    const { result } = renderHook(() => useRemovalPreviews(), { wrapper });

    await expect(preview(result.current)).resolves.toStrictEqual(['ta-then']);
    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.previewRemovals', {
      sessionId: 's-1',
      request,
    });
  });
});
