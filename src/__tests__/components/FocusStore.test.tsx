/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

import { logger } from '@papi/frontend';
import type { SerializedVerseRef } from '@sillsdev/scripture';
import { act, render, renderHook, screen } from '@testing-library/react';
import type { Book, Segment, Token } from 'interlinearizer';
import { useEffect, type ReactNode } from 'react';
import {
  createFocusStore,
  FocusProvider,
  FocusStoreProvider,
  useFocus,
  useFocusActions,
  useFocusGetter,
  type Focus,
  type FocusActions,
} from '../../components/FocusStore';
import { InterlinearNavProvider, useInterlinearNav } from '../../components/InterlinearNavContext';
import { isWordToken } from '../../types/type-guards';
import * as perfMarks from '../../utils/perf-marks';
import type { SegmentPages } from '../../types/segment-pages';
import {
  EMPTY_GEN_BOOK,
  makeSegment,
  makeVerseBook,
  makeWordToken,
  segmentPagesOf,
  type ScrollGroupTuple,
} from '../test-helpers';

/**
 * A two-verse GEN book whose first verse holds two word tokens, so a focus can sit on a non-first
 * token of the segment that owns the active verse.
 */
function makeBook(): Book {
  return {
    ...EMPTY_GEN_BOOK,
    textVersion: '1',
    segments: [
      makeSegment('GEN 1:1', 'In beginning', [
        makeWordToken('GEN 1:1:0', 'In'),
        makeWordToken('GEN 1:1:1', 'beginning', 3),
      ]),
      makeSegment('GEN 1:2', 'And', [makeWordToken('GEN 1:2:0', 'And')]),
    ],
  };
}

/**
 * The lookups {@link FocusProvider} resolves a focus against, derived from the first `held` segments
 * of `book`, every one by default.
 */
function buildLookups(book: Book, held = book.segments.length) {
  const segmentById = new Map<string, Segment>();
  const tokenSegmentMap = new Map<string, string>();
  const wordTokenByRef = new Map<string, Token & { type: 'word' }>();
  book.segments.slice(0, held).forEach((seg) => {
    segmentById.set(seg.id, seg);
    seg.tokens.forEach((t) => {
      tokenSegmentMap.set(t.ref, seg.id);
      if (isWordToken(t)) wordTokenByRef.set(t.ref, t);
    });
  });
  return {
    segmentById,
    tokenSegmentMap,
    wordTokenByRef,
    outlineSegmentById: new Map(book.segments.map((seg) => [seg.id, seg])),
  };
}

/** `book`'s pages, holding its first `held` segments, every one by default. */
function pagesOf(book: Book, held = book.segments.length): SegmentPages {
  const pages = segmentPagesOf(book);
  return { ...pages, segmentAt: (index) => (index < held ? book.segments[index] : undefined) };
}

/**
 * Mounts a {@link FocusProvider} over a scroll-group stub, exposing the focus and navigation
 * surfaces plus a `setBook` / `setScrRef` pair for restaging the inputs the resolution rules
 * classify on.
 */
function renderFocus(
  initialBook: Book,
  initialScrRef: SerializedVerseRef,
  initialHeld = initialBook.segments.length,
) {
  let book = initialBook;
  let held = initialHeld;
  let pages = pagesOf(book, held);
  let hostScrRef = initialScrRef;
  const setScrRefSpy = jest.fn((next: SerializedVerseRef) => {
    hostScrRef = next;
  });
  const scrollGroupHook = (): ScrollGroupTuple => [
    hostScrRef,
    setScrRefSpy,
    undefined,
    () => {},
    undefined,
  ];

  let focus: Focus | undefined;
  let actions: FocusActions | undefined;
  let nav: ReturnType<typeof useInterlinearNav> | undefined;

  function Probe() {
    focus = useFocus();
    actions = useFocusActions();
    return <div data-testid="probe" data-focus={focus.tokenRef ?? ''} />;
  }

  function Tree() {
    nav = useInterlinearNav();
    return (
      <FocusProvider pages={pages} scrRef={hostScrRef} indexes={buildLookups(book, held)}>
        <Probe />
      </FocusProvider>
    );
  }

  const view = render(
    <InterlinearNavProvider useWebViewScrollGroupScrRef={scrollGroupHook}>
      <Tree />
    </InterlinearNavProvider>,
  );

  return {
    /** The focus, its origin, and the surfaces a test drives it through. */
    read: () => {
      if (!focus || !actions || !nav) throw new Error('The focus harness has not rendered');
      return { ...focus, actions, nav };
    },
    setScrRefSpy,
    unmount: view.unmount,
    setBook: (next: Book) => {
      book = next;
      held = next.segments.length;
      pages = pagesOf(book, held);
      view.rerender(
        <InterlinearNavProvider useWebViewScrollGroupScrRef={scrollGroupHook}>
          <Tree />
        </InterlinearNavProvider>,
      );
    },
    /** Loads every segment of the book, as a page landing does, keeping the same pages. */
    holdAll: () => {
      held = book.segments.length;
      const loaded = pagesOf(book, held);
      pages = { ...pages, segmentAt: loaded.segmentAt };
      view.rerender(
        <InterlinearNavProvider useWebViewScrollGroupScrRef={scrollGroupHook}>
          <Tree />
        </InterlinearNavProvider>,
      );
    },
    setScrRef: (next: SerializedVerseRef) => {
      hostScrRef = next;
      view.rerender(
        <InterlinearNavProvider useWebViewScrollGroupScrRef={scrollGroupHook}>
          <Tree />
        </InterlinearNavProvider>,
      );
    },
  };
}

const GEN_1_1: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 1 };
const GEN_1_2: SerializedVerseRef = { book: 'GEN', chapterNum: 1, verseNum: 2 };

beforeEach(() => {
  jest.mocked(logger.warn).mockClear();
});

describe('createFocusStore', () => {
  it('seeds the focus it is given as a seed origin', () => {
    expect(createFocusStore('GEN 1:1:1').getFocus()).toEqual({
      tokenRef: 'GEN 1:1:1',
      origin: 'seed',
    });
  });

  it('applies a write and notifies every subscriber', () => {
    const store = createFocusStore(undefined);
    const first = jest.fn();
    const second = jest.fn();
    store.subscribe(first);
    store.subscribe(second);

    store.write('GEN 1:2:0', 'list');

    expect(store.getFocus()).toEqual({ tokenRef: 'GEN 1:2:0', origin: 'list' });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('drops a write naming the token already focused, so a reseed onto it wakes nobody', () => {
    const store = createFocusStore('GEN 1:1:1');
    const listener = jest.fn();
    store.subscribe(listener);

    store.write('GEN 1:1:1', 'reseed');

    expect(store.getFocus().origin).toBe('seed');
    expect(listener).not.toHaveBeenCalled();
  });

  it('stops notifying once unsubscribed', () => {
    const store = createFocusStore(undefined);
    const listener = jest.fn();
    const unsubscribe = store.subscribe(listener);

    unsubscribe();
    store.write('GEN 1:1:0', 'strip');

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('focus hooks', () => {
  /** Wraps children in a provider over `store`, with inert actions. */
  function withStore(store = createFocusStore('GEN 1:1:0')) {
    const actions: FocusActions = { focusToken: () => {}, selectSegment: () => {} };
    return {
      store,
      wrapper: ({ children }: { children: ReactNode }) => (
        <FocusStoreProvider store={store} actions={actions}>
          {children}
        </FocusStoreProvider>
      ),
    };
  }

  it('re-renders a subscriber on a focus move', () => {
    const { store, wrapper } = withStore();
    const renders = jest.fn();
    const { result } = renderHook(
      () => {
        renders();
        return useFocus();
      },
      { wrapper },
    );

    act(() => store.write('GEN 1:2:0', 'list'));

    expect(result.current).toEqual({ tokenRef: 'GEN 1:2:0', origin: 'list' });
    expect(renders).toHaveBeenCalledTimes(2);
  });

  it('leaves a getter-only reader unrendered by a focus move', () => {
    const { store, wrapper } = withStore();
    const renders = jest.fn();
    const { result } = renderHook(
      () => {
        renders();
        return useFocusGetter();
      },
      { wrapper },
    );

    act(() => store.write('GEN 1:2:0', 'list'));

    expect(result.current().tokenRef).toBe('GEN 1:2:0');
    expect(renders).toHaveBeenCalledTimes(1);
  });

  it('hands back the provider actions', () => {
    const { wrapper } = withStore();
    const { result } = renderHook(() => useFocusActions(), { wrapper });

    expect(result.current.focusToken).toBeInstanceOf(Function);
    expect(result.current.selectSegment).toBeInstanceOf(Function);
  });

  it.each([
    ['useFocus', useFocus],
    ['useFocusGetter', useFocusGetter],
    ['useFocusActions', useFocusActions],
  ])('%s throws outside a provider', (name, hook) => {
    expect(() => renderHook(() => hook())).toThrow(`${name} must be used within a FocusProvider`);
  });
});

describe('FocusProvider seeding', () => {
  it('seeds the first word token of the segment that owns the active verse', () => {
    const harness = renderFocus(makeBook(), GEN_1_2);

    expect(harness.read().tokenRef).toBe('GEN 1:2:0');
    expect(harness.read().origin).toBe('seed');
  });

  it('seeds nothing when no segment owns the active verse', () => {
    const harness = renderFocus(makeBook(), { book: 'GEN', chapterNum: 9, verseNum: 9 });

    expect(harness.read().tokenRef).toBeUndefined();
    expect(screen.getByTestId('probe')).toHaveAttribute('data-focus', '');
  });

  it('seeds nothing when the active segment has no word token', () => {
    const punctuationOnly: Book = {
      ...EMPTY_GEN_BOOK,
      textVersion: '1',
      segments: [makeSegment('GEN 1:1', '', [])],
    };

    expect(renderFocus(punctuationOnly, GEN_1_1).read().tokenRef).toBeUndefined();
  });
});

describe('FocusProvider seeding from a child', () => {
  /** Names its own focus on mount when nothing resolved one, as the continuous strip does. */
  function SeedingChild() {
    const { tokenRef } = useFocus();
    const { focusToken } = useFocusActions();
    useEffect(() => {
      if (tokenRef === undefined) focusToken('GEN 1:2:0', 'seed');
      // Intentionally runs only on mount; do not add deps.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid="child" data-focus={tokenRef ?? ''} />;
  }

  it('leaves a focus a child named on mount standing', () => {
    // Child effects run before the provider's, so the resolution rules see the child's write and
    // must leave it alone — neither the book nor the verse has moved since the mount.
    const noWordToken: Book = {
      ...EMPTY_GEN_BOOK,
      textVersion: '1',
      segments: [makeSegment('GEN 1:1', '', []), ...makeBook().segments.slice(1)],
    };

    render(
      <InterlinearNavProvider
        useWebViewScrollGroupScrRef={() => [GEN_1_1, () => {}, undefined, () => {}, undefined]}
      >
        <FocusProvider
          pages={pagesOf(noWordToken)}
          scrRef={GEN_1_1}
          indexes={buildLookups(noWordToken)}
        >
          <SeedingChild />
        </FocusProvider>
      </InterlinearNavProvider>,
    );

    expect(screen.getByTestId('child')).toHaveAttribute('data-focus', 'GEN 1:2:0');
  });
});

describe('FocusProvider focusToken', () => {
  it('navigates to the target segment when it does not hold the active verse', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().actions.focusToken('GEN 1:2:0', 'strip'));

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:2:0', origin: 'strip' });
    expect(harness.setScrRefSpy).toHaveBeenCalledWith(GEN_1_2);
  });

  it('focuses without navigating within the segment that already holds the active verse', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().actions.focusToken('GEN 1:1:1', 'strip'));

    expect(harness.read().tokenRef).toBe('GEN 1:1:1');
    expect(harness.setScrRefSpy).not.toHaveBeenCalled();
  });

  it('does not echo a verse from a book the reference has already left', () => {
    // The state a cross-book navigation passes through, where echoing this token's verse would
    // overwrite the reference that named the new book.
    const harness = renderFocus(makeBook(), { book: 'MAT', chapterNum: 1, verseNum: 1 });

    act(() => harness.read().actions.focusToken('GEN 1:2:0', 'strip'));

    expect(harness.read().tokenRef).toBe('GEN 1:2:0');
    expect(harness.setScrRefSpy).not.toHaveBeenCalled();
  });
});

describe('FocusProvider publishing', () => {
  it('withholds the focus it seeds', () => {
    const harness = renderFocus(makeBook(), GEN_1_2);

    expect(harness.read().nav.publishedFocus.get()).toBeUndefined();
  });

  it('withholds a focus a view seeds', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().actions.focusToken('GEN 1:1:1', 'seed'));

    expect(harness.read().nav.publishedFocus.get()).toBeUndefined();
  });

  it('publishes a focus move', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().actions.focusToken('GEN 1:1:1', 'strip'));

    expect(harness.read().nav.publishedFocus.get()).toBe('GEN 1:1:1');
  });

  it('publishes a clicked token', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() =>
      harness.read().actions.selectSegment({ book: 'GEN', chapter: 1, verse: 1 }, 'GEN 1:1:1'),
    );

    expect(harness.read().nav.publishedFocus.get()).toBe('GEN 1:1:1');
  });

  it('publishes a seeded focus that an anchor keeps', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);
    act(() => harness.read().actions.focusToken('GEN 1:1:1', 'seed'));

    act(() =>
      harness.read().actions.selectSegment({ book: 'GEN', chapter: 1, verse: 1 }, 'GEN 1:1:0', {
        anchor: true,
      }),
    );

    expect(harness.read().nav.publishedFocus.get()).toBe('GEN 1:1:1');
  });

  it('publishes a claimed request', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().nav.requestFocusToken('GEN 1:1:1'));

    expect(harness.read().nav.publishedFocus.get()).toBe('GEN 1:1:1');
  });

  it('publishes a claimed request for the seeded token', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().nav.requestFocusToken('GEN 1:1:0'));

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:1:0', origin: 'seed' });
    expect(harness.read().nav.publishedFocus.get()).toBe('GEN 1:1:0');
  });

  it('withdraws a published focus a navigation reseeds', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);
    act(() => harness.read().actions.focusToken('GEN 1:1:1', 'strip'));

    act(() => harness.setScrRef(GEN_1_2));

    expect(harness.read().tokenRef).toBe('GEN 1:2:0');
    expect(harness.read().nav.publishedFocus.get()).toBeUndefined();
  });

  it('publishes a seeded focus once its token is clicked', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() =>
      harness.read().actions.selectSegment({ book: 'GEN', chapter: 1, verse: 1 }, 'GEN 1:1:0'),
    );

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:1:0', origin: 'seed' });
    expect(harness.read().nav.publishedFocus.get()).toBe('GEN 1:1:0');
  });

  it('withdraws the published focus as the view unmounts', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);
    act(() => harness.read().actions.focusToken('GEN 1:1:1', 'strip'));
    const { publishedFocus } = harness.read().nav;

    harness.unmount();

    expect(publishedFocus.get()).toBeUndefined();
  });
});

describe('FocusProvider selectSegment', () => {
  it('navigates and focuses the clicked token', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() =>
      harness.read().actions.selectSegment({ book: 'GEN', chapter: 1, verse: 2 }, 'GEN 1:2:0'),
    );

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:2:0', origin: 'list' });
    expect(harness.setScrRefSpy).toHaveBeenCalledWith(GEN_1_2);
  });

  it('skips the navigation when the selected verse is already active', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() =>
      harness.read().actions.selectSegment({ book: 'GEN', chapter: 1, verse: 1 }, 'GEN 1:1:1'),
    );

    expect(harness.read().tokenRef).toBe('GEN 1:1:1');
    expect(harness.setScrRefSpy).not.toHaveBeenCalled();
  });

  it('keeps a focus already in the segment that an anchor names', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);
    act(() => harness.read().actions.focusToken('GEN 1:1:1', 'strip'));

    act(() =>
      harness.read().actions.selectSegment({ book: 'GEN', chapter: 1, verse: 1 }, 'GEN 1:1:0', {
        anchor: true,
      }),
    );

    expect(harness.read().tokenRef).toBe('GEN 1:1:1');
  });

  it('focuses an anchor whose segment does not hold the focus', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() =>
      harness.read().actions.selectSegment({ book: 'GEN', chapter: 1, verse: 2 }, 'GEN 1:2:0', {
        anchor: true,
      }),
    );

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:2:0', origin: 'list' });
    expect(harness.setScrRefSpy).toHaveBeenCalledWith(GEN_1_2);
  });

  it('leaves the focus alone when the whole segment was selected', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().actions.selectSegment({ book: 'GEN', chapter: 1, verse: 2 }));

    expect(harness.read().tokenRef).toBe('GEN 1:1:0');
    expect(harness.setScrRefSpy).toHaveBeenCalledWith(GEN_1_2);
  });
});

describe('FocusProvider resolution rules', () => {
  it('keeps a focus the re-segmented book still resolves', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);
    act(() => harness.read().actions.focusToken('GEN 1:1:1', 'strip'));

    // A boundary edit produces a fresh book carrying the same token refs.
    const merged: Book = { ...makeBook(), segments: [...makeBook().segments] };
    harness.setBook(merged);

    expect(harness.read().tokenRef).toBe('GEN 1:1:1');
  });

  it('reseeds to the active verse when the new book cannot resolve the focus', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);
    act(() => harness.read().actions.focusToken('GEN 1:1:1', 'strip'));

    const retokenized: Book = {
      ...EMPTY_GEN_BOOK,
      textVersion: '2',
      segments: [makeSegment('GEN 1:1', 'Anew', [makeWordToken('GEN 1:1:9', 'Anew')])],
    };
    harness.setBook(retokenized);

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:1:9', origin: 'reseed' });
  });

  it('keeps the focus when its own segment contains the new verse', () => {
    const spanning: Book = {
      ...EMPTY_GEN_BOOK,
      textVersion: '1',
      segments: [
        {
          ...makeSegment('GEN 1:1', 'In beginning', [
            makeWordToken('GEN 1:1:0', 'In'),
            makeWordToken('GEN 1:1:1', 'beginning', 3),
          ]),
          verseStarts: [
            { charStart: 0, number: '1', chapter: 1 },
            { charStart: 3, number: '2', chapter: 1 },
          ],
        },
      ],
    };
    const harness = renderFocus(spanning, GEN_1_1);
    act(() => harness.read().actions.focusToken('GEN 1:1:1', 'strip'));

    harness.setScrRef(GEN_1_2);

    expect(harness.read().tokenRef).toBe('GEN 1:1:1');
  });

  it('keeps a focus on a heading once the verse it falls within becomes active', () => {
    const withHeading = makeVerseBook([
      { sid: 'GEN 1:1', text: 'In beginning' },
      { heading: 's1', verseId: 'GEN 1:1', text: 'The Heading' },
      { sid: 'GEN 1:2', text: 'And' },
    ]);
    const harness = renderFocus(withHeading, GEN_1_2);
    act(() => harness.read().actions.focusToken('GEN 1:1/s1:4', 'list'));
    expect(harness.setScrRefSpy).toHaveBeenCalledWith(GEN_1_1);

    harness.setScrRef(GEN_1_1);

    expect(harness.read().tokenRef).toBe('GEN 1:1/s1:4');
  });

  it('reseeds to the new verse when nothing is focused yet', () => {
    // The active verse resolves no word token, so the seed leaves focus unset and the verse change
    // has no focused segment to test against.
    const noWordToken: Book = {
      ...EMPTY_GEN_BOOK,
      textVersion: '1',
      segments: [makeSegment('GEN 1:1', '', []), ...makeBook().segments.slice(1)],
    };
    const harness = renderFocus(noWordToken, GEN_1_1);
    expect(harness.read().tokenRef).toBeUndefined();

    harness.setScrRef(GEN_1_2);

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:2:0', origin: 'reseed' });
  });

  it('reseeds to the new verse when the focused segment does not contain it', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    harness.setScrRef(GEN_1_2);

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:2:0', origin: 'reseed' });
  });

  it('claims a focus request over the verse reseed landing in the same commit', () => {
    // A request moves focus and nothing else, so its caller navigates too. Both land in one commit,
    // which is where the two rules would otherwise race.
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => {
      harness.read().nav.requestFocusToken('GEN 1:1:1');
      harness.read().nav.navigate(GEN_1_2, 'internal');
    });

    // The verse change alone would have reseeded to the new verse's first word.
    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:1:1', origin: 'request' });
  });

  it('warns and falls through to the reseed when the book cannot resolve the request', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => {
      harness.read().nav.requestFocusToken('GEN 1:1:99');
      harness.read().nav.navigate(GEN_1_2, 'internal');
    });

    expect(jest.mocked(logger.warn)).toHaveBeenCalledWith(
      'Interlinearizer: focus request "GEN 1:1:99" matched no word token',
    );
    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:2:0', origin: 'reseed' });
  });

  it('waits for the page of a requested token to load, then claims the request', () => {
    const harness = renderFocus(makeBook(), GEN_1_1, 1);

    act(() => {
      harness.read().nav.requestFocusToken('GEN 1:2:0');
      harness.read().nav.navigate(GEN_1_2, 'internal');
    });
    harness.holdAll();

    expect(jest.mocked(logger.warn)).not.toHaveBeenCalled();
    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:2:0', origin: 'request' });
  });

  it('reseeds to a verse whose page loads after the navigation to it', () => {
    const harness = renderFocus(makeBook(), GEN_1_1, 1);

    harness.setScrRef(GEN_1_2);
    harness.holdAll();

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:2:0', origin: 'reseed' });
  });

  it('warns and drops a request naming a verse the outline does not hold', () => {
    const harness = renderFocus(makeBook(), GEN_1_1, 1);

    act(() => harness.read().nav.requestFocusToken('GEN 1:7:0'));

    expect(jest.mocked(logger.warn)).toHaveBeenCalledWith(
      'Interlinearizer: focus request "GEN 1:7:0" matched no word token',
    );
  });

  it('claims a request naming the verse already on screen', () => {
    // The request count is the only signal such a request gives, since nothing else about
    // navigation changes.
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().nav.requestFocusToken('GEN 1:1:1'));

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:1:1', origin: 'request' });
  });

  it('claims a request under the origin that it was made with', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().nav.requestFocusToken('GEN 1:1:1', 'history'));

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:1:1', origin: 'history' });
  });

  it("claims a request naming a segment on the segment's first word token", () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().nav.requestFocusToken('GEN 1:2'));

    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:2:0', origin: 'request' });
  });

  it('leaves a request naming another book pending', () => {
    const harness = renderFocus(makeBook(), GEN_1_1);

    act(() => harness.read().nav.requestFocusToken('MAT 1:1:0'));

    expect(harness.read().tokenRef).toBe('GEN 1:1:0');
    expect(jest.mocked(logger.warn)).not.toHaveBeenCalled();
  });

  /**
   * Mounts a {@link FocusProvider} over `makeBook()` while a request for `tokenRef` is pending,
   * returning every focus its views rendered, first render first.
   */
  function mountWithPendingRequest(tokenRef: string): (string | undefined)[] {
    const book = makeBook();
    const scrollGroupHook = (): ScrollGroupTuple => [
      GEN_1_1,
      () => {},
      undefined,
      () => {},
      undefined,
    ];
    const renderedFocus: (string | undefined)[] = [];
    let requestFocusToken: ((ref: string) => void) | undefined;

    function Probe() {
      renderedFocus.push(useFocus().tokenRef);
      return undefined;
    }

    function Tree({ mounted }: Readonly<{ mounted: boolean }>) {
      ({ requestFocusToken } = useInterlinearNav());
      return mounted ? (
        <FocusProvider pages={pagesOf(book)} scrRef={GEN_1_1} indexes={buildLookups(book)}>
          <Probe />
        </FocusProvider>
      ) : undefined;
    }

    const view = render(
      <InterlinearNavProvider useWebViewScrollGroupScrRef={scrollGroupHook}>
        <Tree mounted={false} />
      </InterlinearNavProvider>,
    );
    act(() => requestFocusToken?.(tokenRef));
    view.rerender(
      <InterlinearNavProvider useWebViewScrollGroupScrRef={scrollGroupHook}>
        <Tree mounted />
      </InterlinearNavProvider>,
    );
    return renderedFocus;
  }

  it('mounts on a request pending for its book rather than moving to it after', () => {
    expect(mountWithPendingRequest('GEN 1:1:1')[0]).toBe('GEN 1:1:1');
  });

  it('mounts on the first word token of a segment a pending request names', () => {
    expect(mountWithPendingRequest('GEN 1:2')[0]).toBe('GEN 1:2:0');
  });

  it('mounts on the active verse when a pending request matches no word token', () => {
    expect(mountWithPendingRequest('GEN 1:1:99').at(-1)).toBe('GEN 1:1:0');
  });

  it('keeps a request for another book claimable across a navigation in this one', () => {
    // Every run attempts the claim, so a navigation that moves only the verse attempts one too. A
    // request naming a book that has yet to mount has to survive that attempt, or it would be lost
    // to whatever navigation happened to precede the load it is waiting for.
    const matBook: Book = {
      ...EMPTY_GEN_BOOK,
      id: 'MAT',
      bookRef: 'MAT',
      textVersion: '1',
      segments: [makeSegment('MAT 1:1', 'Alpha', [makeWordToken('MAT 1:1:0', 'Alpha')])],
    };
    const harness = renderFocus(makeBook(), GEN_1_1);
    act(() => harness.read().nav.requestFocusToken('MAT 1:1:0'));

    harness.setScrRef(GEN_1_2);
    expect(harness.read()).toMatchObject({ tokenRef: 'GEN 1:2:0', origin: 'reseed' });

    // The book the request named arrives; the claim it has been waiting for is still there to make.
    harness.setBook(matBook);

    expect(harness.read()).toMatchObject({ tokenRef: 'MAT 1:1:0', origin: 'request' });
    expect(jest.mocked(logger.warn)).not.toHaveBeenCalled();
  });
});

describe('FocusStoreProvider focus timing', () => {
  /** Mounts a provider over a fresh store with timing on, returning the store and the mark spy. */
  function mountTimed() {
    jest.spyOn(perfMarks, 'perfMarksEnabled').mockReturnValue(true);
    const perfMark = jest.spyOn(perfMarks, 'perfMark').mockImplementation(() => {});
    const store = createFocusStore('GEN 1:1:0');
    const actions: FocusActions = { focusToken: () => {}, selectSegment: () => {} };
    render(
      <FocusStoreProvider store={store} actions={actions}>
        <span />
      </FocusStoreProvider>,
    );
    return { store, perfMark };
  }

  it('marks nothing for the focus it mounts with', () => {
    const { perfMark } = mountTimed();

    expect(perfMark).not.toHaveBeenCalled();
  });

  it('marks the commit that renders a focus move', () => {
    const { store, perfMark } = mountTimed();

    act(() => store.write('GEN 1:2:0', 'list'));

    expect(perfMark).toHaveBeenCalledWith('focus-render');
  });

  it('marks a write that moves the focus as moved', () => {
    const perfMark = jest.spyOn(perfMarks, 'perfMark').mockImplementation(() => {});
    const store = createFocusStore('GEN 1:1:0');

    store.write('GEN 1:2:0', 'list');

    expect(perfMark).toHaveBeenCalledWith('focus-write', { moved: true });
  });

  it('marks a write to the focused token as not moved', () => {
    const perfMark = jest.spyOn(perfMarks, 'perfMark').mockImplementation(() => {});
    const store = createFocusStore('GEN 1:1:0');

    store.write('GEN 1:1:0', 'strip');

    expect(perfMark).toHaveBeenCalledWith('focus-write', { moved: false });
  });
});
