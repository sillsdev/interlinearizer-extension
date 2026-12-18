/// <reference types="jest" />

import papi from '@papi/frontend';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import type { TextAnalysis } from 'interlinearizer';
import type { ComponentProps, ReactNode } from 'react';
import { PageClient } from '../../cache/pageClient';
import type { ChangeBuffer } from '../../services/commands/changeBuffer';
import * as perfMarks from '../../utils/perf-marks';
import {
  SessionAnalysisProvider,
  useBreakdownPreview,
  useAnalysisLanguage,
  useAnalysisReadOnly,
  useAnalysisSessionId,
  useFreeTranslationsBySegment,
  useMorphemes,
  usePhraseGloss,
  usePhraseLinkByIdMap,
  usePhraseLinkForToken,
  usePhraseLinkMap,
  usePhraseSenseRef,
  usePlacedStaleFreeTranslations,
  useReportGlossEditing,
  useSegmentFreeTranslation,
  useSegmentHasApprovedTranslation,
  useSegmentsWithApprovedTranslation,
  useStaleMorphemesAnalysisId,
  useUnapprovedTokenAnalysis,
  useGlossClearReclaims,
  useStaleLocationReclaims,
  useApproveAnalysisDispatch,
  useConfirmMorphemesDispatch,
  useGloss,
  useGlossDispatch,
  useGlossSenseRef,
  useMorphemeBreakdownDispatch,
  useAllSuggestions,
  useResolvedTokenAnalysis,
  useSuggestionAfterClearing,
  useMorphemeDeleteDispatch,
  useMorphemeGlossDispatch,
  usePhraseDispatch,
  usePhraseGlossDispatch,
  useSegmentFreeTranslationDispatch,
  useStaleFreeTranslationDispatch,
  useStaleLocationDispatch,
} from '../../components/AnalysisStore';
import * as tokenCommands from '../../services/commands/tokenCommands';
import { sessionEditHandlers } from '../../services/sessionEditHandlers';
import {
  FIXTURE_STAMPS,
  makePhraseLink,
  makeTokenLink,
  rankedPool,
  tokenRefOf,
} from '../test-helpers';
import { BOOK, NOW, ref, sessionOver } from '../cache/session-source';

const SENSE = { authority: 'fwlite', senseId: 's-jacob' };

const GLOSSED_NOTHING: Partial<TextAnalysis> = {};

const JACOB_WITH_SENSE: Partial<TextAnalysis> = {
  tokenAnalyses: [
    {
      id: 'ta-jacob',
      ...FIXTURE_STAMPS,
      surfaceText: 'Jacob',
      gloss: { en: 'Jacob' },
      glossSenseRef: SENSE,
    },
  ],
  tokenAnalysisLinks: [
    makeTokenLink('ta-jacob', ref('Jacob'), { surfaceText: 'Jacob', id: 'tl-jacob' }),
  ],
};

/** Whether `args` carry the fields that the WebView sends with `interlinearizer.writeGloss`. */
function isGlossArgs(
  args: unknown,
): args is { changeId: string; tokenRef: string; surfaceText: string; value: string } {
  if (typeof args !== 'object' || !args) return false;
  return ['changeId', 'tokenRef', 'surfaceText', 'value'].every(
    (key) => typeof Reflect.get(args, key) === 'string',
  );
}

/** Whether `args` carry the fields that the WebView sends with `previewBreakdownEdit`. */
function isPreviewArgs(args: unknown): args is { sessionId: string; tokenRef: string } {
  if (typeof args !== 'object' || !args) return false;
  return ['sessionId', 'tokenRef'].every((key) => typeof Reflect.get(args, key) === 'string');
}

/** The provider props that a test may set; the session's own are filled in. */
type ProviderProps = Partial<
  Pick<
    ComponentProps<typeof SessionAnalysisProvider>,
    'analysisLanguage' | 'onPendingEditsChange' | 'readOnly'
  >
>;

/**
 * A session over `analysis` and a provider over it, with the segments in `held` loaded, every one
 * by default. Each pool read waits for `poolsLand` before it lands. The stubbed host runs
 * `interlinearizer.writeGloss` against the session and throws on any other command.
 */
async function sessionProviderOver(
  analysis: Partial<TextAnalysis>,
  held: { start: number; end: number } = { start: 0, end: 3 },
  poolsLand: Promise<void> = Promise.resolve(),
) {
  const made = await sessionOver(analysis);
  const client = new PageClient(
    {
      getOutline: () => made.fetchOutline(),
      getSegments: made.fetchPage,
      getPool: async (forms) => {
        const read = await made.fetchPool(forms);
        await poolsLand;
        return read;
      },
    },
    { pageSize: 1, retryDelaysMs: [0], wait: async () => {} },
  );
  made.onChange((change) => client.hear(change));
  await client.open();
  client.load(held.start, held.end, 'list');
  await client.settled();
  jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call: unknown[]) => {
    const [command, args] = call;
    if (command !== 'interlinearizer.writeGloss' || !isGlossArgs(args))
      throw new Error(`unexpected ${String(command)}`);
    return JSON.stringify(
      await made.edit(
        'writeGloss',
        (buffer) =>
          tokenCommands.writeGloss(buffer, {
            ...args,
            analysisLanguage: 'en',
            analysisId: 'ta-new',
            linkId: 'tl-new',
            now: NOW,
          }),
        args.changeId,
      ),
    );
  });
  function Provider({
    children,
    analysisLanguage = 'en',
    ...props
  }: ProviderProps & { children: ReactNode }) {
    return (
      <SessionAnalysisProvider
        client={client}
        sessionId={made.sessionId}
        analysisLanguage={analysisLanguage}
        {...props}
      >
        {children}
      </SessionAnalysisProvider>
    );
  }
  const wrapper = ({ children }: { children: ReactNode }) => <Provider>{children}</Provider>;
  return { ...made, client, Provider, wrapper };
}

describe('AnalysisStore', () => {
  it("reads a held token's gloss from the session's pages", async () => {
    const { wrapper } = await sessionProviderOver(JACOB_WITH_SENSE);

    const { result } = renderHook(() => useGloss(ref('Jacob')), { wrapper });

    expect(result.current).toBe('Jacob');
  });

  it("reads the sense ref on a held token's approved payload", async () => {
    const { wrapper } = await sessionProviderOver(JACOB_WITH_SENSE);

    const { result } = renderHook(() => useGlossSenseRef(ref('Jacob')), { wrapper });

    expect(result.current).toStrictEqual(SENSE);
  });

  it('marks a gloss commit, timing it to the commit rendering its reply', async () => {
    const { wrapper, client } = await sessionProviderOver(JACOB_WITH_SENSE);
    jest.spyOn(perfMarks, 'perfMarksEnabled').mockReturnValue(true);
    const perfMark = jest.spyOn(perfMarks, 'perfMark').mockImplementation(() => {});
    const perfMeasureFromFirst = jest
      .spyOn(perfMarks, 'perfMeasureFromFirst')
      .mockImplementation(() => {});
    const { result } = renderHook(() => useGlossDispatch(), { wrapper });

    act(() => result.current(ref('well'), 'well', 'spring'));
    expect(perfMark).toHaveBeenCalledWith('gloss-commit');
    expect(perfMeasureFromFirst).not.toHaveBeenCalled();
    await act(async () => {
      await client.settled();
    });

    await waitFor(() =>
      expect(perfMeasureFromFirst).toHaveBeenCalledWith('gloss-render', 'gloss-commit'),
    );
  });

  it('writes a gloss through the session, reading it back from the reply', async () => {
    const { wrapper, client, sessionId } = await sessionProviderOver(JACOB_WITH_SENSE);
    const { result } = renderHook(
      () => ({ gloss: useGloss(ref('well')), write: useGlossDispatch() }),
      { wrapper },
    );

    await act(async () => {
      result.current.write(ref('well'), 'well', 'spring');
      await client.settled();
    });

    expect(papi.commands.sendCommand).toHaveBeenCalledWith('interlinearizer.writeGloss', {
      sessionId,
      changeId: expect.any(String),
      tokenRef: ref('well'),
      surfaceText: 'well',
      value: 'spring',
    });
    expect(result.current.gloss).toBe('spring');
  });
});

/** Each dispatch hook, an edit it makes, and the command that the edit sends. */
const DISPATCHES: [string, () => () => void, string][] = [
  [
    'useApproveAnalysisDispatch',
    () => {
      const approve = useApproveAnalysisDispatch();
      return () => approve(ref('Jacob'), 'Jacob', 'ta-jacob');
    },
    'interlinearizer.approveAnalysisForToken',
  ],
  [
    'useConfirmMorphemesDispatch',
    () => {
      const confirm = useConfirmMorphemesDispatch();
      return () => confirm('ta-jacob');
    },
    'interlinearizer.confirmAnalysisMorphemes',
  ],
  [
    'useMorphemeBreakdownDispatch',
    () => {
      const write = useMorphemeBreakdownDispatch();
      return () => write(ref('Jacob'), 'Jacob', ['Ja', 'cob'], 'en');
    },
    'interlinearizer.writeMorphemes',
  ],
  [
    'useMorphemeDeleteDispatch',
    () => {
      const remove = useMorphemeDeleteDispatch();
      return () => remove(ref('Jacob'));
    },
    'interlinearizer.deleteMorphemes',
  ],
  [
    'useMorphemeGlossDispatch',
    () => {
      const write = useMorphemeGlossDispatch();
      return () => write(ref('Jacob'), 'm-1', 'jacob');
    },
    'interlinearizer.writeMorphemeGloss',
  ],
  [
    'usePhraseGlossDispatch',
    () => {
      const write = usePhraseGlossDispatch();
      return () => write('pl-1', 'in the');
    },
    'interlinearizer.writePhraseGloss',
  ],
  [
    'usePhraseDispatch',
    () => {
      const { deletePhrase } = usePhraseDispatch();
      return () => deletePhrase('pl-1');
    },
    'interlinearizer.deletePhrase',
  ],
  [
    'usePhraseDispatch splitting',
    () => {
      const { splitPhrase } = usePhraseDispatch();
      return () => splitPhrase(makePhraseLink('pl-1', [ref('Then'), ref('his')]), ref('Then'));
    },
    'interlinearizer.splitPhrase',
  ],
  [
    'useSegmentFreeTranslationDispatch',
    () => {
      const write = useSegmentFreeTranslationDispatch();
      return () => write('GEN 29:1', 'Then Jacob went on his journey', 'Jacob set out');
    },
    'interlinearizer.writeSegmentFreeTranslation',
  ],
  [
    'useStaleFreeTranslationDispatch',
    () => {
      const { discard } = useStaleFreeTranslationDispatch();
      return () => discard('sa-old');
    },
    'interlinearizer.discardStaleFreeTranslation',
  ],
  [
    'useStaleLocationDispatch',
    () => {
      const { discard } = useStaleLocationDispatch();
      return () => discard('ta-jacob', ref('Jacob'));
    },
    'interlinearizer.discardStaleAnalysis',
  ],
  [
    'usePhraseDispatch creating',
    () => {
      const { createPhrase } = usePhraseDispatch();
      return () => createPhrase([{ tokenRef: ref('Then'), surfaceText: 'Then' }]);
    },
    'interlinearizer.createPhrase',
  ],
  [
    'usePhraseDispatch updating',
    () => {
      const { updatePhrase } = usePhraseDispatch();
      return () => updatePhrase('pl-1', [{ tokenRef: ref('Then'), surfaceText: 'Then' }]);
    },
    'interlinearizer.updatePhrase',
  ],
  [
    'usePhraseDispatch merging',
    () => {
      const { mergePhrases } = usePhraseDispatch();
      return () =>
        mergePhrases('pl-1', [{ tokenRef: ref('Then'), surfaceText: 'Then' }], undefined);
    },
    'interlinearizer.mergePhrases',
  ],
  [
    'useStaleFreeTranslationDispatch keeping',
    () => {
      const { keep } = useStaleFreeTranslationDispatch();
      return () => keep('sa-old', 'GEN 29:1', 'Then Jacob went on his journey');
    },
    'interlinearizer.keepStaleFreeTranslation',
  ],
  [
    'useStaleLocationDispatch reapplying',
    () => {
      const { reapply } = useStaleLocationDispatch();
      return () => reapply('ta-jacob', ref('Jacob'), ref('well'), 'well');
    },
    'interlinearizer.reapplyStaleAnalysis',
  ],
];

/** The ref of the second "Jacob", in GEN 29:4. */
const secondJacob = () => tokenRefOf({ ...BOOK, segments: [BOOK.segments[2]] }, 'Jacob');

describe('AnalysisStore suggestions', () => {
  it('suggests from the pool buckets of the pages held, though the approval is elsewhere', async () => {
    const { wrapper } = await sessionProviderOver(JACOB_WITH_SENSE, { start: 2, end: 3 });

    const { result } = renderHook(() => useResolvedTokenAnalysis(secondJacob(), 'Jacob'), {
      wrapper,
    });

    expect(result.current).toMatchObject({ status: 'suggested', suggested: { id: 'ta-jacob' } });
  });

  it('previews what a cleared approval would leave, counting approvals on pages not held', async () => {
    const bothApproved: Partial<TextAnalysis> = {
      ...JACOB_WITH_SENSE,
      tokenAnalysisLinks: [
        ...(JACOB_WITH_SENSE.tokenAnalysisLinks ?? []),
        makeTokenLink('ta-jacob', secondJacob(), { surfaceText: 'Jacob', id: 'tl-jacob-2' }),
      ],
    };
    const { wrapper } = await sessionProviderOver(bothApproved, { start: 0, end: 1 });

    const { result } = renderHook(() => useSuggestionAfterClearing(ref('Jacob'), 'Jacob', true), {
      wrapper,
    });

    expect(result.current).toMatchObject({ status: 'suggested', suggested: { id: 'ta-jacob' } });
  });
});

describe('AnalysisStore whole suggestion buckets', () => {
  const LOOKED = rankedPool('looked', { a: 'en', b: 'en', c: 'en' });

  /** The ids that a token offers as candidates beside its suggested pick. */
  const candidateIds = (resolved: ReturnType<typeof useResolvedTokenAnalysis>) =>
    resolved?.status === 'suggested' ? resolved.candidates.map(({ id }) => id) : undefined;

  /** The gloss of the candidate `id` that a token offers beside its suggested pick. */
  const candidateGloss = (resolved: ReturnType<typeof useResolvedTokenAnalysis>, id: string) =>
    resolved?.status === 'suggested'
      ? resolved.candidates.find((candidate) => candidate.id === id)?.gloss
      : undefined;

  const glossC = async (buffer: ChangeBuffer) => {
    const [before] = await buffer.getTokenAnalyses(['c']);
    buffer.update('tokenAnalyses', before, { ...before, gloss: { en: 'seen' } });
  };

  it("offers every suggestion of a token's form once asked to", async () => {
    const { wrapper } = await sessionProviderOver(LOOKED);

    const { result } = renderHook(
      () => {
        useAllSuggestions('looked', true);
        return useResolvedTokenAnalysis(ref('looked'), 'looked');
      },
      { wrapper },
    );

    await waitFor(() => expect(candidateIds(result.current)).toStrictEqual(['b', 'c']));
  });

  it('reads a suggestion again once it is reported changed while asked to', async () => {
    const made = await sessionProviderOver(LOOKED);
    const { result } = renderHook(
      () => {
        useAllSuggestions('looked', true);
        return useResolvedTokenAnalysis(ref('looked'), 'looked');
      },
      { wrapper: made.wrapper },
    );
    await waitFor(() => expect(candidateIds(result.current)).toStrictEqual(['b', 'c']));

    await act(async () => {
      await made.edit('editPayload', glossC);
      await made.client.settled();
    });

    expect(candidateGloss(result.current, 'c')).toStrictEqual({ en: 'seen' });
  });

  it('reads a suggestion again once it is reported changed during the read', async () => {
    let land = () => {};
    const poolsLand = new Promise<void>((resolve) => {
      land = resolve;
    });
    // Holds only the first segment, so that only a bucket read brings `c`.
    const made = await sessionProviderOver(LOOKED, { start: 0, end: 1 }, poolsLand);
    const { result } = renderHook(
      () => {
        useAllSuggestions('looked', true);
        return useResolvedTokenAnalysis(ref('looked'), 'looked');
      },
      { wrapper: made.wrapper },
    );

    await act(async () => {
      await made.edit('editPayload', glossC);
      land();
      await made.client.settled();
    });

    expect(candidateGloss(result.current, 'c')).toStrictEqual({ en: 'seen' });
  });

  it('reads no more suggestions while not asked to', async () => {
    const { wrapper, client } = await sessionProviderOver(LOOKED);

    const { result } = renderHook(
      () => {
        useAllSuggestions('looked', false);
        return useResolvedTokenAnalysis(ref('looked'), 'looked');
      },
      { wrapper },
    );
    await act(() => client.settled());

    expect(candidateIds(result.current)).toStrictEqual(['b']);
  });
});

describe('AnalysisStore suggestions not asked for', () => {
  it('resolves nothing for a token not showing suggestions', async () => {
    const { wrapper } = await sessionProviderOver(JACOB_WITH_SENSE);

    const { result } = renderHook(() => useResolvedTokenAnalysis(ref('Jacob'), 'Jacob', false), {
      wrapper,
    });

    expect(result.current).toBeUndefined();
  });

  it('previews nothing for a token whose gloss is not being cleared', async () => {
    const { wrapper } = await sessionProviderOver(JACOB_WITH_SENSE);

    const { result } = renderHook(() => useSuggestionAfterClearing(ref('Jacob'), 'Jacob', false), {
      wrapper,
    });

    expect(result.current).toBeUndefined();
  });
});

describe('AnalysisStore payload sharing', () => {
  /** "Jacob" approved twice with one payload, whose breakdown carries a gloss. */
  const sharedBreakdown: Partial<TextAnalysis> = {
    tokenAnalyses: [
      {
        id: 'ta-jacob',
        ...FIXTURE_STAMPS,
        surfaceText: 'Jacob',
        morphemes: [{ id: 'm-jacob', form: 'Jacob', writingSystem: 'en', gloss: { en: 'jacob' } }],
      },
    ],
    tokenAnalysisLinks: [
      makeTokenLink('ta-jacob', ref('Jacob'), { surfaceText: 'Jacob', id: 'tl-jacob' }),
      makeTokenLink('ta-jacob', secondJacob(), { surfaceText: 'Jacob', id: 'tl-jacob-2' }),
    ],
  };

  /** Serves `interlinearizer.previewBreakdownEdit` from the session that `made` opened. */
  function servePreviews(made: Awaited<ReturnType<typeof sessionProviderOver>>) {
    const edits = sessionEditHandlers({
      sessions: made.sessions,
      logger: { error: jest.fn() },
      getSegmentedBook: async () => BOOK,
      getVerseBook: async () => BOOK,
      getProject: async () => undefined,
    });
    jest.mocked(papi.commands.sendCommand).mockImplementation(async (...call: unknown[]) => {
      const [command, args] = call;
      if (command !== 'interlinearizer.previewBreakdownEdit' || !isPreviewArgs(args))
        throw new Error(`unexpected ${String(command)}`);
      return edits['interlinearizer.previewBreakdownEdit'](args);
    });
  }

  it('counts a token on a page not held as sharing the payload', async () => {
    const made = await sessionProviderOver(sharedBreakdown, { start: 0, end: 1 });
    servePreviews(made);

    const { result } = renderHook(() => useBreakdownPreview(ref('Jacob'), true), {
      wrapper: made.wrapper,
    });

    await waitFor(() =>
      expect(result.current).toStrictEqual({ solelyOwned: false, resetLosesAnnotation: false }),
    );
  });

  it('asks nothing while the breakdown editor is closed', async () => {
    const made = await sessionProviderOver(sharedBreakdown);
    servePreviews(made);

    const { result } = renderHook(() => useBreakdownPreview(ref('Jacob'), false), {
      wrapper: made.wrapper,
    });

    expect(result.current).toBeUndefined();
    expect(papi.commands.sendCommand).not.toHaveBeenCalled();
  });
});

describe('AnalysisStore dispatches', () => {
  it.each(DISPATCHES)('%s sends its edit to the session', async (_name, useEdit, command) => {
    const { wrapper, client } = await sessionProviderOver(JACOB_WITH_SENSE);
    jest.mocked(papi.commands.sendCommand).mockResolvedValue(undefined);
    const { result } = renderHook(useEdit, { wrapper });

    await act(async () => {
      result.current();
      await client.settled();
    });

    expect(papi.commands.sendCommand).toHaveBeenCalledWith(command, expect.anything());
  });
});

describe('AnalysisStore removal previews', () => {
  /** A provider whose host answers each removal preview with `ta-jacob`. */
  async function previewing() {
    const made = await sessionProviderOver(JACOB_WITH_SENSE);
    jest.mocked(papi.commands.sendCommand).mockResolvedValue('["ta-jacob"]');
    return made;
  }

  it('asks the session what a gloss clear would reclaim', async () => {
    const { wrapper } = await previewing();
    const { result } = renderHook(() => useGlossClearReclaims(), { wrapper });

    await expect(result.current(['ta-jacob'])).resolves.toStrictEqual(['ta-jacob']);
  });

  it('asks the session what a stale discard and a reapply would reclaim', async () => {
    const { wrapper } = await previewing();
    const { result } = renderHook(() => useStaleLocationReclaims(), { wrapper });

    await expect(result.current.discard('ta-jacob', ref('Jacob'))).resolves.toStrictEqual([
      'ta-jacob',
    ]);
    await expect(
      result.current.reapply('ta-jacob', ref('Jacob'), ref('well'), 'well'),
    ).resolves.toStrictEqual(['ta-jacob']);
  });
});

const PHRASE_SENSE = { authority: 'fwlite', senseId: 's-in-the' };

/** A draft holding one record of each kind that the read hooks answer from. */
const READ_FIXTURE: Partial<TextAnalysis> = {
  tokenAnalyses: [
    {
      id: 'ta-jacob',
      ...FIXTURE_STAMPS,
      surfaceText: 'Jacob',
      gloss: { en: 'Jacob' },
      morphemes: [{ id: 'm-1', form: 'Jacob', writingSystem: 'en' }],
    },
    { id: 'ta-well', ...FIXTURE_STAMPS, surfaceText: 'well', gloss: { en: 'spring' } },
    {
      id: 'ta-said',
      ...FIXTURE_STAMPS,
      surfaceText: 'said',
      morphemes: [{ id: 'm-2', form: 'sed', writingSystem: 'en' }],
      morphemesStale: true,
    },
  ],
  tokenAnalysisLinks: [
    makeTokenLink('ta-jacob', ref('Jacob'), { surfaceText: 'Jacob', id: 'tl-jacob' }),
    makeTokenLink('ta-well', ref('well'), {
      surfaceText: 'well',
      status: 'suggested',
      id: 'tl-well',
    }),
    makeTokenLink('ta-said', ref('said'), { surfaceText: 'said', id: 'tl-said' }),
    makeTokenLink('ta-jacob', ref('well'), {
      surfaceText: 'Jacob',
      status: 'stale',
      id: 'tl-stale',
    }),
  ],
  phraseAnalyses: [
    {
      id: 'pa-1',
      ...FIXTURE_STAMPS,
      surfaceText: 'Then his',
      gloss: { en: 'in the' },
      senseRef: PHRASE_SENSE,
    },
  ],
  phraseAnalysisLinks: [
    { ...makePhraseLink('pl-1', [ref('Then'), ref('his')]), analysisId: 'pa-1' },
  ],
  segmentAnalyses: [
    {
      id: 'sa-1',
      ...FIXTURE_STAMPS,
      surfaceText: 'Then Jacob went on his journey',
      freeTranslation: { en: 'Jacob set out' },
    },
    {
      id: 'sa-old',
      ...FIXTURE_STAMPS,
      surfaceText: 'And the spring',
      freeTranslation: { en: 'old' },
    },
  ],
  segmentAnalysisLinks: [
    {
      id: 'sl-1',
      ...FIXTURE_STAMPS,
      analysisId: 'sa-1',
      status: 'approved',
      segmentId: 'GEN 29:1',
    },
    {
      id: 'sl-old',
      ...FIXTURE_STAMPS,
      analysisId: 'sa-old',
      status: 'stale',
      segmentId: 'GEN 29:2',
    },
  ],
};

/** Each read hook, a read of {@link READ_FIXTURE} through it, and what that read answers. */
const READS: [string, () => unknown, unknown][] = [
  ['useMorphemes', () => useMorphemes(ref('Jacob')).map((m) => m.form), ['Jacob']],
  [
    'useUnapprovedTokenAnalysis',
    () => useUnapprovedTokenAnalysis(ref('well'), true)?.id,
    'ta-well',
  ],
  ['useStaleMorphemesAnalysisId', () => useStaleMorphemesAnalysisId(ref('said')), 'ta-said'],
  ['usePhraseLinkMap', () => [...usePhraseLinkMap().keys()], [ref('Then'), ref('his')]],
  ['usePhraseLinkByIdMap', () => [...usePhraseLinkByIdMap().keys()], ['pl-1']],
  ['usePhraseLinkForToken', () => usePhraseLinkForToken(ref('his'))?.id, 'pl-1'],
  ['usePhraseGloss', () => usePhraseGloss('pl-1'), 'in the'],
  ['usePhraseSenseRef', () => usePhraseSenseRef('pl-1'), PHRASE_SENSE],
  ['useSegmentFreeTranslation', () => useSegmentFreeTranslation('GEN 29:1'), 'Jacob set out'],
  [
    'useFreeTranslationsBySegment',
    () => useFreeTranslationsBySegment(),
    new Map([['GEN 29:1', 'Jacob set out']]),
  ],
  ['useSegmentHasApprovedTranslation', () => useSegmentHasApprovedTranslation('GEN 29:1'), true],
  [
    'useSegmentsWithApprovedTranslation',
    () => useSegmentsWithApprovedTranslation(),
    new Set(['GEN 29:1']),
  ],
  [
    'usePlacedStaleFreeTranslations',
    () => usePlacedStaleFreeTranslations().bySegment,
    new Map([
      [
        'GEN 29:2',
        [{ linkId: 'sl-old', analysisId: 'sa-old', segmentId: 'GEN 29:2', text: 'old' }],
      ],
    ]),
  ],
  ['useAnalysisLanguage', () => useAnalysisLanguage(), 'en'],
  ['useAnalysisReadOnly', () => useAnalysisReadOnly(), false],
];

describe('AnalysisStore reads', () => {
  it('useAnalysisSessionId answers with the id of the session', async () => {
    const { sessionId, wrapper } = await sessionProviderOver(READ_FIXTURE);

    const { result } = renderHook(() => useAnalysisSessionId(), { wrapper });

    expect(result.current).toBe(sessionId);
  });

  it.each(READS)('%s answers from the session', async (_name, useRead, expected) => {
    const { wrapper } = await sessionProviderOver(READ_FIXTURE);

    const { result } = renderHook(useRead, { wrapper });

    expect(result.current).toStrictEqual(expected);
  });

  it('reads the analysis as read-only when the provider is', async () => {
    const { Provider } = await sessionProviderOver(READ_FIXTURE);

    const { result } = renderHook(() => useAnalysisReadOnly(), {
      wrapper: ({ children }) => <Provider readOnly>{children}</Provider>,
    });

    expect(result.current).toBe(true);
  });

  it('reads glosses in the language the provider switches to', async () => {
    const { Provider } = await sessionProviderOver({
      tokenAnalyses: [
        {
          id: 'ta-jacob',
          ...FIXTURE_STAMPS,
          surfaceText: 'Jacob',
          gloss: { en: 'Jacob', de: 'Jakob' },
        },
      ],
      tokenAnalysisLinks: [makeTokenLink('ta-jacob', ref('Jacob'), { surfaceText: 'Jacob' })],
    });
    let language = 'en';
    const { result, rerender } = renderHook(
      () => ({ language: useAnalysisLanguage(), gloss: useGloss(ref('Jacob')) }),
      {
        wrapper: ({ children }) => <Provider analysisLanguage={language}>{children}</Provider>,
      },
    );

    language = 'de';
    rerender();

    expect(result.current).toStrictEqual({ language: 'de', gloss: 'Jakob' });
  });
});

/** Every hook that must run inside a provider, and a call of it. */
const PROVIDER_HOOKS: [string, () => unknown][] = [
  ['useGloss', () => useGloss('t')],
  ['useGlossDispatch', () => useGlossDispatch()],
  ['useMorphemes', () => useMorphemes('t')],
  ['useAnalysisReadOnly', () => useAnalysisReadOnly()],
  ['useReportGlossEditing', () => useReportGlossEditing(false, () => {})],
  ['useAllSuggestions', () => useAllSuggestions('t', false)],
];

describe('AnalysisStore hooks outside a provider', () => {
  it.each(PROVIDER_HOOKS)('%s throws', (name, useHook) => {
    jest.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => renderHook(useHook)).toThrow(`${name} must be used inside`);
  });
});

/** Reports `isEditing` through {@link useReportGlossEditing}, rendering nothing. */
function EditingReporter({
  isEditing,
  commit = () => {},
}: Readonly<{ isEditing: boolean; commit?: () => void }>) {
  useReportGlossEditing(isEditing, commit);
  return undefined;
}

describe('useReportGlossEditing', () => {
  it('reports true when the first input starts editing and false when it stops', async () => {
    const { Provider } = await sessionProviderOver(GLOSSED_NOTHING);
    const onPendingEditsChange = jest.fn();
    const renderWith = (isEditing: boolean) => (
      <Provider onPendingEditsChange={onPendingEditsChange}>
        <EditingReporter isEditing={isEditing} />
      </Provider>
    );
    const { rerender } = render(renderWith(false));
    expect(onPendingEditsChange).not.toHaveBeenCalled();

    rerender(renderWith(true));
    expect(onPendingEditsChange).toHaveBeenLastCalledWith(true);

    rerender(renderWith(false));
    expect(onPendingEditsChange).toHaveBeenLastCalledWith(false);
  });

  it('reports only the crossings to and from no input editing', async () => {
    const { Provider } = await sessionProviderOver(GLOSSED_NOTHING);
    const onPendingEditsChange = jest.fn();
    const renderWith = (a: boolean, b: boolean) => (
      <Provider onPendingEditsChange={onPendingEditsChange}>
        <EditingReporter isEditing={a} />
        <EditingReporter isEditing={b} />
      </Provider>
    );
    const { rerender } = render(renderWith(true, false));
    rerender(renderWith(true, true));
    rerender(renderWith(false, true));
    rerender(renderWith(false, false));

    expect(onPendingEditsChange.mock.calls).toStrictEqual([[true], [false]]);
  });

  it('reports false when an editing input unmounts', async () => {
    const { Provider } = await sessionProviderOver(GLOSSED_NOTHING);
    const onPendingEditsChange = jest.fn();
    const { rerender } = render(
      <Provider onPendingEditsChange={onPendingEditsChange}>
        <EditingReporter isEditing />
      </Provider>,
    );

    rerender(
      <Provider onPendingEditsChange={onPendingEditsChange}>
        <span />
      </Provider>,
    );

    expect(onPendingEditsChange).toHaveBeenLastCalledWith(false);
  });

  it('commits the draft when an editing input unmounts', async () => {
    const { Provider } = await sessionProviderOver(GLOSSED_NOTHING);
    const commit = jest.fn();
    const { rerender } = render(
      <Provider>
        <EditingReporter isEditing commit={commit} />
      </Provider>,
    );

    rerender(
      <Provider>
        <span />
      </Provider>,
    );

    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('commits nothing when the input stops editing without unmounting', async () => {
    const { Provider } = await sessionProviderOver(GLOSSED_NOTHING);
    const commit = jest.fn();
    const { rerender } = render(
      <Provider>
        <EditingReporter isEditing commit={commit} />
      </Provider>,
    );

    rerender(
      <Provider>
        <EditingReporter isEditing={false} commit={commit} />
      </Provider>,
    );

    expect(commit).not.toHaveBeenCalled();
  });
});
