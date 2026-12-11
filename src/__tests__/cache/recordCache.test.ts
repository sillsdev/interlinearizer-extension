/// <reference types="jest" />

import * as discardCommands from '../../services/commands/discardCommands';
import * as freeTranslationCommands from '../../services/commands/freeTranslationCommands';
import { RecordCache } from '../../cache/recordCache';
import type { CommandReply } from '../../types/command-reply';
import { asDraftRepository, FIXTURE_STAMPS, makePhraseLink, makeVerseBook } from '../test-helpers';
import { BOOK, comparable, GLOSSED, glossing, NOW, ref, sessionOver } from './session-source';

describe('RecordCache', () => {
  it('serves the pages it took in as they were fetched', async () => {
    const { fetchPage, outline } = await sessionOver();
    const cache = new RecordCache(outline);
    const page = await fetchPage(0, 3);

    cache.absorb(page, cache.beginFetch());

    expect(comparable(cache.pageAt(0, 3))).toStrictEqual(comparable(page));
  });

  it('serves nothing for a range it holds only part of', async () => {
    const { fetchPage, outline } = await sessionOver();
    const cache = new RecordCache(outline);

    cache.absorb(await fetchPage(0, 1), cache.beginFetch());

    expect(cache.pageAt(0, 2)).toBeUndefined();
  });

  it('gives the pages and pool buckets a refetch gives once a reply applies', async () => {
    const { fetchPage, outline, edit } = await sessionOver();
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    expect(cache.apply(await edit('writeGloss', glossing('well', 'spring')))).toBe('none');
    expect(cache.apply(await edit('writeGloss', glossing('Jacob', '')))).toBe('none');

    expect(comparable(cache.pageAt(0, 3))).toStrictEqual(comparable(await fetchPage(0, 3)));
  });

  it('keeps the records a reply wrote when a refetch sent before it lands', async () => {
    const { fetchPage, outline, edit } = await sessionOver();
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());
    const request = cache.beginFetch();
    const stale = await fetchPage(0, 3);

    cache.apply(await edit('writeGloss', glossing('well', 'spring')));
    cache.apply(await edit('writeGloss', glossing('Jacob', '')));
    cache.absorb(stale, request);

    expect(comparable(cache.pageAt(0, 3))).toStrictEqual(comparable(await fetchPage(0, 3)));
  });

  it('asks for the outline again once a reply moves boundaries', async () => {
    const { fetchPage, outline, edit } = await sessionOver();
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    const reply = await edit('split', async (buffer) => {
      buffer.putScope({
        ...(await buffer.getScope()),
        segmentation: {
          removedVerseStarts: [],
          addedStarts: [{ tokenRef: ref('journey'), surfaceText: 'journey' }],
        },
      });
    });

    expect(cache.apply(reply)).toBe('outline');
  });

  it('asks for its pages and counts again once a reply reaches a stale free translation', async () => {
    const { fetchPage, outline, edit } = await sessionOver({
      segmentAnalyses: [
        { id: 'sa-1', ...FIXTURE_STAMPS, surfaceText: 'x', freeTranslation: { en: 'old' } },
      ],
      segmentAnalysisLinks: [
        {
          id: 'sl-1',
          analysisId: 'sa-1',
          segmentId: 'GEN 29:9',
          status: 'stale',
          ...FIXTURE_STAMPS,
        },
      ],
    });
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    const reply = await edit('keep', (buffer) =>
      freeTranslationCommands.writeSegmentFreeTranslation(buffer, {
        segmentId: 'GEN 29:2',
        surfaceText: 'And he looked, and behold a well',
        value: 'new',
        analysisLanguage: 'en',
        adoptStaleAnalysisId: 'sa-1',
        analysisId: 'sa-new',
        linkId: 'sl-new',
        now: NOW,
      }),
    );

    expect(cache.apply(reply)).toBe('placement');
  });

  it('asks for nothing when the first reply naming boundaries leaves them as they were', async () => {
    const { fetchPage, outline, edit } = await sessionOver();
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    const reply = await edit('rescope', async (buffer) => {
      buffer.putScope({ ...(await buffer.getScope()), analysisLanguages: ['fr'] });
    });

    expect(cache.apply(reply)).toBe('none');
  });
});

describe('RecordCache with phrases and stale translations', () => {
  const phrased = {
    ...GLOSSED,
    phraseAnalyses: [{ id: 'pa', ...FIXTURE_STAMPS, surfaceText: 'a well' }],
    phraseAnalysisLinks: [makePhraseLink('pl', [ref('his'), ref('journey'), 'GEN 29:9:0'])],
    segmentAnalyses: ['sa-2', 'sa-9'].map((id) => ({ id, ...FIXTURE_STAMPS, surfaceText: id })),
    segmentAnalysisLinks: [
      {
        id: 'sl-2',
        analysisId: 'sa-2',
        segmentId: 'GEN 29:2',
        status: 'stale' as const,
        ...FIXTURE_STAMPS,
      },
      {
        id: 'sl-9',
        analysisId: 'sa-9',
        segmentId: 'GEN 29:9',
        status: 'stale' as const,
        ...FIXTURE_STAMPS,
      },
    ],
  };
  const phrase = (tokens: string[]) => ({ ...makePhraseLink('pl', tokens), analysisId: 'pa' });

  it('serves phrases, their spans and stale translations as fetched', async () => {
    const { fetchPage, outline } = await sessionOver(phrased);
    const cache = new RecordCache(outline);

    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    expect(comparable(cache.pageAt(0, 3))).toStrictEqual(comparable(await fetchPage(0, 3)));
    expect(comparable(cache.pageAt(1, 3))).toStrictEqual(comparable(await fetchPage(1, 3)));
  });

  it('applies a phrase over tokens it holds without fetching again', async () => {
    const { fetchPage, outline, edit } = await sessionOver(phrased);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    const reshaped = await edit('reshape', async (buffer) => {
      buffer.update(
        'phraseAnalysisLinks',
        phrased.phraseAnalysisLinks[0],
        phrase([ref('well'), ref('said')]),
      );
    });
    const removed = await edit('remove', async (buffer) => {
      buffer.delete('phraseAnalysisLinks', phrase([ref('well'), ref('said')]));
    });

    expect(cache.apply(reshaped)).toBe('none');
    expect(cache.apply(removed)).toBe('none');
    expect(comparable(cache.pageAt(0, 3))).toStrictEqual(comparable(await fetchPage(0, 3)));
  });

  it('asks for its pages again for a phrase over a token it does not hold', async () => {
    const { fetchPage, outline, edit } = await sessionOver(phrased);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 1), cache.beginFetch());

    const reply = await edit('reshape', async (buffer) => {
      buffer.update(
        'phraseAnalysisLinks',
        phrased.phraseAnalysisLinks[0],
        phrase([ref('Then'), ref('said')]),
      );
    });

    expect(cache.apply(reply)).toBe('pages');
  });

  it('asks for its pages and counts again once a reply removes a stale translation it holds', async () => {
    const { fetchPage, outline, edit } = await sessionOver(phrased);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    const reply = await edit('discard', async (buffer) => {
      const [link] = await buffer.findLinksBySegment(['GEN 29:2']);
      buffer.delete('segmentAnalysisLinks', link);
    });

    expect(cache.apply(reply)).toBe('placement');
  });

  it('keeps its pages shown while a new outline is staged', async () => {
    const { fetchPage, fetchOutline, outline } = await sessionOver();
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());
    const fresh = await fetchOutline();

    cache.stageOutline(fresh);

    expect(cache.isStaging).toBe(true);
    expect(cache.outline).toBe(outline);
    expect(cache.fillingOutline).toBe(fresh);
    expect(cache.holds(0)).toBe(true);
    expect(cache.fills(0)).toBe(false);
  });

  it('shows the pages taken under a staged outline only once it shows that outline', async () => {
    const { fetchPage, fetchOutline, outline } = await sessionOver();
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());
    const fresh = await fetchOutline();
    cache.stageOutline(fresh);

    cache.absorb(await fetchPage(1, 2), cache.beginFetch());

    expect(cache.fills(1)).toBe(true);
    expect(cache.fills(0)).toBe(false);
    expect(cache.holds(0)).toBe(true);
    cache.showStaged();
    expect(cache.isStaging).toBe(false);
    expect(cache.outline).toBe(fresh);
    expect(cache.holds(0)).toBe(false);
    expect(cache.holds(1)).toBe(true);
  });

  it('spans a phrase over only the words the text still holds once it shows a new outline', async () => {
    const shortened = makeVerseBook([
      { sid: 'GEN 29:1', text: 'Then Jacob went on his' },
      { sid: 'GEN 29:2', text: 'And he looked, and behold a well' },
      { sid: 'GEN 29:4', text: 'And Jacob said' },
    ]);
    const { fetchPage, fetchOutline, outline } = await sessionOver({
      phraseAnalyses: [{ id: 'pa', ...FIXTURE_STAMPS, surfaceText: 'journey Jacob' }],
      phraseAnalysisLinks: [phrase([ref('journey'), ref('Jacob')])],
    });
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 1), cache.beginFetch());

    cache.stageOutline(await fetchOutline(shortened));
    cache.absorb(await fetchPage(0, 1, shortened), cache.beginFetch());
    cache.showStaged();

    expect(comparable(cache.pageAt(0, 1))).toStrictEqual(
      comparable(await fetchPage(0, 1, shortened)),
    );
  });

  it('takes the counts of an outline that cuts the book as the held one does, keeping its pages', async () => {
    const { fetchPage, outline } = await sessionOver(phrased);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());
    const recounted = {
      ...outline,
      segments: outline.segments.map((segment) => ({ ...segment, orphanedCardCount: 2 })),
    };

    expect(cache.takeCounts(recounted)).toBe(true);
    expect(cache.outline).toBe(recounted);
    expect(cache.holds(0)).toBe(true);
  });

  it('takes the stale flags of an outline that cuts the book as the held one does, keeping its pages', async () => {
    const { fetchPage, outline } = await sessionOver(phrased);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());
    const reflagged = {
      ...outline,
      segments: outline.segments.map((segment) => ({
        ...segment,
        hasStaleGloss: !segment.hasStaleGloss,
        hasStaleFreeTranslation: !segment.hasStaleFreeTranslation,
      })),
    };

    expect(cache.takeCounts(reflagged)).toBe(true);
    expect(cache.outline).toBe(reflagged);
    expect(cache.holds(0)).toBe(true);
  });

  it('takes nothing from an outline that cuts the book otherwise', async () => {
    const { fetchPage, outline } = await sessionOver(phrased);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    expect(cache.takeCounts({ ...outline, textVersion: 'other' })).toBe(false);
    expect(cache.outline).toBe(outline);
  });

  it('names the held segments whose pages read an analysis', async () => {
    const { fetchPage, outline } = await sessionOver(phrased);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    expect(cache.heldIndexesReading(['ta-jacob'], [])).toStrictEqual([0]);
    expect(cache.heldIndexesReading([phrased.phraseAnalysisLinks[0].analysisId], [])).toStrictEqual(
      [0],
    );
    expect(cache.heldIndexesReading(['sa-2'], [])).toStrictEqual([1]);
    expect(cache.heldIndexesReading(['sa-9'], [])).toStrictEqual([2]);
    expect(cache.heldIndexesReading(['ta-elsewhere'], [])).toStrictEqual([]);
  });

  it('names the held segments whose pages read the pool bucket of a form', async () => {
    const { fetchPage, outline } = await sessionOver(phrased);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    expect(cache.heldIndexesReading([], ['jacob'])).toStrictEqual([0, 2]);
  });
});

describe('RecordCache and free translations', () => {
  const translated = {
    segmentAnalyses: [
      {
        id: 'sa-3',
        ...FIXTURE_STAMPS,
        surfaceText: 'And Jacob said',
        freeTranslation: { en: 'x' },
      },
    ],
    segmentAnalysisLinks: [
      {
        id: 'sl-3',
        analysisId: 'sa-3',
        segmentId: 'GEN 29:4',
        status: 'approved' as const,
        ...FIXTURE_STAMPS,
      },
    ],
  };

  it('applies a new free translation without fetching again', async () => {
    const { fetchPage, outline, edit } = await sessionOver(translated);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 2), cache.beginFetch());

    const written = await edit('write', (buffer) =>
      freeTranslationCommands.writeSegmentFreeTranslation(buffer, {
        segmentId: 'GEN 29:1',
        surfaceText: 'Then Jacob went on his journey',
        value: 'first',
        analysisLanguage: 'en',
        analysisId: 'sa-1',
        linkId: 'sl-1',
        now: NOW,
      }),
    );

    expect(cache.apply(written)).toBe('none');
    expect(comparable(cache.pageAt(0, 2))).toStrictEqual(comparable(await fetchPage(0, 2)));
  });

  it('applies the removal of a free translation it never held without fetching again', async () => {
    const { fetchPage, outline, edit } = await sessionOver(translated);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 2), cache.beginFetch());

    const removed = await edit('remove', async (buffer) => {
      const [link] = await buffer.findLinksBySegment(['GEN 29:4']);
      buffer.delete('segmentAnalysisLinks', link);
    });

    expect(cache.apply(removed)).toBe('none');
    expect(comparable(cache.pageAt(0, 2))).toStrictEqual(comparable(await fetchPage(0, 2)));
  });

  it('asks for its pages and counts again once a reply removes a stale free translation it never held', async () => {
    const { fetchPage, outline, edit } = await sessionOver({
      ...translated,
      segmentAnalysisLinks: [{ ...translated.segmentAnalysisLinks[0], status: 'stale' as const }],
    });
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 2), cache.beginFetch());

    const removed = await edit('remove', async (buffer) => {
      const [link] = await buffer.findLinksBySegment(['GEN 29:4']);
      buffer.delete('segmentAnalysisLinks', link);
    });

    expect(cache.apply(removed)).toBe('placement');
  });

  it('lets go of a record a page fetched later no longer holds', async () => {
    const { fetchPage, outline, edit } = await sessionOver();
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());
    await edit('writeGloss', glossing('Jacob', ''));

    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    expect(comparable(cache.pageAt(0, 3))).toStrictEqual(comparable(await fetchPage(0, 3)));
  });
});

describe('RecordCache and discards', () => {
  const analyzed = {
    ...GLOSSED,
    phraseAnalyses: [{ id: 'pa', ...FIXTURE_STAMPS, surfaceText: 'a well' }],
    phraseAnalysisLinks: [
      { ...makePhraseLink('pl', [ref('his'), ref('journey')]), analysisId: 'pa' },
    ],
    segmentAnalyses: [
      {
        id: 'sa-2',
        ...FIXTURE_STAMPS,
        surfaceText: 'And he looked, and behold a well',
        freeTranslation: { en: 'x' },
      },
    ],
    segmentAnalysisLinks: [
      {
        id: 'sl-2',
        analysisId: 'sa-2',
        segmentId: 'GEN 29:2',
        status: 'approved' as const,
        ...FIXTURE_STAMPS,
      },
    ],
  };

  it('gives the pages a refetch gives once a reply discards the book', async () => {
    const { fetchPage, outline, edit } = await sessionOver(analyzed);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    const reply = await edit('discardBook', async (buffer, session) => {
      await discardCommands.discardBook(
        buffer,
        asDraftRepository(session.repository),
        'GEN',
        undefined,
      );
      return { reanchorTo: [BOOK] };
    });

    expect(cache.apply(reply)).toBe('none');
    expect(comparable(cache.pageAt(0, 3))).toStrictEqual(comparable(await fetchPage(0, 3)));
  });

  it('gives the pages a refetch gives once a reply discards every change', async () => {
    const { fetchPage, outline, edit } = await sessionOver(analyzed);
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    const reply = await edit('discardAll', async (buffer, session) => {
      await discardCommands.discardAll(buffer, asDraftRepository(session.repository), undefined);
      return { reanchorTo: [BOOK] };
    });

    expect(cache.apply(reply)).toBe('none');
    expect(comparable(cache.pageAt(0, 3))).toStrictEqual(comparable(await fetchPage(0, 3)));
  });

  it('asks for the outline again once a discard restores the boundaries', async () => {
    const { fetchPage, outline, edit } = await sessionOver(analyzed, {
      removedVerseStarts: [],
      addedStarts: [{ tokenRef: ref('journey'), surfaceText: 'journey' }],
    });
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    const reply = await edit('discardBook', async (buffer, session) => {
      await discardCommands.discardBook(
        buffer,
        asDraftRepository(session.repository),
        'GEN',
        undefined,
      );
      return { reanchorTo: [BOOK] };
    });

    expect(cache.apply(reply)).toBe('outline');
  });
});

describe('RecordCache and outdated payloads', () => {
  const payload = (id: string, surfaceText: string) => ({ id, ...FIXTURE_STAMPS, surfaceText });
  const wellPool = {
    poolBuckets: {
      well: [{ analysisId: 'p', frequency: 1 }],
      journey: [{ analysisId: 'q', frequency: 1 }],
    },
    poolAnalyses: [payload('p', 'well'), payload('q', 'journey')],
  };

  /** A reply that changes nothing, carrying `reply`'s fields over its own. */
  const replyWith = (reply: Partial<CommandReply>): CommandReply => ({
    changeId: 'c',
    changes: { intent: 'x' },
    poolBuckets: {},
    poolAnalyses: [],
    resegmentedBooks: [],
    staleTranslationBooks: [],
    staleGlossBooks: [],
    canUndo: false,
    canRedo: false,
    ...reply,
  });

  async function cacheHoldingWell() {
    const { outline } = await sessionOver();
    const cache = new RecordCache(outline);
    cache.absorbPool(wellPool, cache.beginFetch());
    return cache;
  }

  it('misses a bucket once a payload it names is outdated', async () => {
    const cache = await cacheHoldingWell();

    cache.outdate(['p'], false);

    expect(cache.holdsPool('well')).toBe(false);
  });

  it('holds a bucket once a payload held in another bucket is outdated', async () => {
    const cache = await cacheHoldingWell();

    cache.outdate(['q'], false);

    expect(cache.holdsPool('well')).toBe(true);
  });

  it('reports that it marked a held payload', async () => {
    const cache = await cacheHoldingWell();

    expect(cache.outdate(['p'], false)).toBe(true);
  });

  it('marks nothing when no payload it names is held and no pool read is under way', async () => {
    const cache = await cacheHoldingWell();

    expect(cache.outdate(['unheld'], false)).toBe(false);
  });

  it('misses a bucket when a read under way at the mark brings a payload not held before', async () => {
    const { outline } = await sessionOver();
    const cache = new RecordCache(outline);
    const request = cache.beginFetch();
    cache.outdate(['p'], true);

    cache.absorbPool(wellPool, request);

    expect(cache.holdsPool('well')).toBe(false);
  });

  it('holds a bucket again once a read sent after the mark brings the payload', async () => {
    const cache = await cacheHoldingWell();
    cache.outdate(['p'], false);

    cache.absorbPool(wellPool, cache.beginFetch());

    expect(cache.holdsPool('well')).toBe(true);
  });

  it('misses a bucket when a read sent before the mark brings the payload', async () => {
    const cache = await cacheHoldingWell();
    const request = cache.beginFetch();
    cache.outdate(['p'], false);

    cache.absorbPool(wellPool, request);

    expect(cache.holdsPool('well')).toBe(false);
  });

  it('holds a bucket again once a page sent after the mark brings the payload', async () => {
    const { fetchPage, outline } = await sessionOver();
    const cache = new RecordCache(outline);
    cache.absorb(await fetchPage(0, 3), cache.beginFetch());
    cache.outdate(['ta-jacob'], false);

    cache.absorb(await fetchPage(0, 3), cache.beginFetch());

    expect(cache.holdsPool('jacob')).toBe(true);
  });

  it("holds a bucket again once a reply's pool payloads bring the payload", async () => {
    const cache = await cacheHoldingWell();
    cache.outdate(['p'], false);

    cache.apply(replyWith({ poolAnalyses: [payload('p', 'well')] }));

    expect(cache.holdsPool('well')).toBe(true);
  });

  it("holds a bucket again once a reply's changes write the payload", async () => {
    const cache = await cacheHoldingWell();
    cache.outdate(['p'], false);

    cache.apply(
      replyWith({
        changes: { intent: 'x', tokenAnalyses: { puts: [payload('p', 'well')], deletes: [] } },
      }),
    );

    expect(cache.holdsPool('well')).toBe(true);
  });
});
