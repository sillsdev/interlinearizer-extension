/// <reference types="jest" />

import type { SenseRef } from 'interlinearizer';
import type { LexiconProvider, LexiconResolver, ResolvedSense } from 'interlinearizer/lexicon';
import { createHostLexicons, type HostLexicons } from '../../services/hostLexicons';
import { FW_LITE_AUTHORITY } from '../../utils/lexicon-authorities';
import { nullLexiconResolver } from '../test-helpers';

const MANGO: SenseRef = { authority: FW_LITE_AUTHORITY, projectId: 'lex-1', senseId: 'mango' };
const MANGO_SENSE: ResolvedSense = { gloss: { en: 'mango' } };
/** The `mango` sense of `lex-2`, which the fake lexicons answer only through `lex-2`. */
const MANGO_2: SenseRef = { ...MANGO, projectId: 'lex-2' };

/** A provider whose watches a test drives, and whose lexicons answer through `resolveSense`. */
function fakeProvider() {
  const availability: ((available: boolean) => void)[] = [];
  const links = new Map<string, (lexiconId: string | undefined) => void>();
  const stopAvailability = jest.fn(async () => true);
  const stopLink = jest.fn(async () => true);
  // Closing an edit watch leaves its listener in place, so a test can report through a closed one.
  const edits = new Set<{ lexiconCode: string; report: (refs: SenseRef[]) => void }>();
  const stopEdits = jest.fn(async () => true);
  const resolveSense = jest.fn<Promise<ResolvedSense | undefined>, [SenseRef, string | undefined]>(
    async (ref, lexiconCode) =>
      lexiconCode === ref.projectId && ref.senseId === 'mango' ? MANGO_SENSE : undefined,
  );
  const provider: LexiconProvider = {
    authority: FW_LITE_AUTHORITY,
    subscribeToAvailability: jest.fn(async (callback: (available: boolean) => void) => {
      availability.push(callback);
      return stopAvailability;
    }),
    subscribeToLink: jest.fn(
      async (projectId: string, callback: (lexiconId: string | undefined) => void) => {
        links.set(projectId, callback);
        return stopLink;
      },
    ),
    connect: (lexiconCode?: string): LexiconResolver => ({
      ...nullLexiconResolver,
      authorities: [FW_LITE_AUTHORITY],
      resolveSense: (ref) => resolveSense(ref, lexiconCode),
      subscribeToEdits: async (report) => {
        if (lexiconCode) edits.add({ lexiconCode, report });
        return stopEdits;
      },
    }),
  };
  return {
    provider,
    resolveSense,
    stopAvailability,
    stopLink,
    stopEdits,
    /** Reports an edit to `refs` through every edit watch ever opened on `lexiconCode`. */
    edit: (lexiconCode: string, refs: SenseRef[]) =>
      edits.forEach((watch) => {
        if (watch.lexiconCode === lexiconCode) watch.report(refs);
      }),
    setAvailable: (available: boolean) => availability.forEach((report) => report(available)),
    link: (projectId: string, lexiconId: string | undefined) => links.get(projectId)?.(lexiconId),
  };
}

/** Lets pending watches open and reads settle. */
async function flush() {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** Host lexicons over one fake provider, with what they report to. */
function hostOver(fake = fakeProvider()) {
  const onChange = jest.fn();
  const logger = { debug: () => {} };
  const lexicons = createHostLexicons({ providers: [fake.provider], onChange, logger });
  return { fake, onChange, lexicons };
}

/** A promise a test settles itself. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((_resolve) => {
    resolve = _resolve;
  });
  return { promise, resolve };
}

/** Host lexicons whose provider is reachable and links `src` to `lex-1`. */
async function linkedHost() {
  const host = hostOver();
  await host.lexicons.readSenses('src', []);
  await flush();
  host.fake.setAvailable(true);
  await flush();
  host.fake.link('src', 'lex-1');
  await flush();
  host.onChange.mockClear();
  host.fake.stopEdits.mockClear();
  return host;
}

/** Reads `refs` for `projectId`, `src` by default, then looks them up among the senses held for it. */
async function readThrough(lexicons: HostLexicons, refs: SenseRef[], projectId = 'src') {
  await lexicons.readSenses(projectId, refs);
  return lexicons.heldSenses(projectId, refs).senseOf;
}

describe('createHostLexicons', () => {
  it('reads a sense through the lexicon the project is linked to', async () => {
    const { lexicons } = await linkedHost();

    const senseOf = await readThrough(lexicons, [MANGO]);

    expect(senseOf(MANGO)).toEqual(MANGO_SENSE);
  });

  it('reads every sense as unknown before any lexicon software is reachable', async () => {
    const { lexicons } = hostOver();

    const senseOf = await readThrough(lexicons, [MANGO]);

    expect(senseOf(MANGO)).toBeUndefined();
  });

  it('watches nothing before the first read', () => {
    const { fake } = hostOver();

    expect(fake.provider.subscribeToAvailability).not.toHaveBeenCalled();
  });

  it('asks the lexicon once for a sense named twice in one read', async () => {
    const { fake, lexicons } = await linkedHost();

    await lexicons.readSenses('src', [MANGO, MANGO]);

    expect(fake.resolveSense).toHaveBeenCalledTimes(1);
  });

  it('asks the lexicon nothing for a sense already read', async () => {
    const { fake, lexicons } = await linkedHost();
    await lexicons.readSenses('src', [MANGO]);
    fake.resolveSense.mockClear();

    await lexicons.readSenses('src', [MANGO]);

    expect(fake.resolveSense).not.toHaveBeenCalled();
  });

  it('asks the lexicon once for a sense that two overlapping reads name', async () => {
    const { fake, lexicons } = await linkedHost();

    await Promise.all([lexicons.readSenses('src', [MANGO]), lexicons.readSenses('src', [MANGO])]);

    expect(fake.resolveSense).toHaveBeenCalledTimes(1);
  });

  it('reports the project when its link changes', async () => {
    const { fake, onChange } = await linkedHost();

    fake.link('src', 'lex-2');

    expect(onChange).toHaveBeenCalledWith('src');
  });

  it('reads senses through the newly linked lexicon', async () => {
    const { fake, lexicons } = await linkedHost();
    await lexicons.readSenses('src', [MANGO]);

    fake.link('src', 'lex-2');
    const senseOf = await readThrough(lexicons, [MANGO, MANGO_2]);

    expect(senseOf(MANGO)).toBeUndefined();
    expect(senseOf(MANGO_2)).toEqual(MANGO_SENSE);
  });

  it('reports nothing when a link is reported unchanged', async () => {
    const { fake, onChange } = await linkedHost();

    fake.link('src', 'lex-1');

    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports the project when its link is dropped', async () => {
    const { fake, onChange } = await linkedHost();

    fake.link('src', undefined);

    expect(onChange).toHaveBeenCalledWith('src');
  });

  it('reads senses as unknown once its link is dropped', async () => {
    const { fake, lexicons } = await linkedHost();

    fake.link('src', undefined);
    const senseOf = await readThrough(lexicons, [MANGO]);

    expect(senseOf(MANGO)).toBeUndefined();
  });

  it('reports the project when its lexicon software arrives', async () => {
    const { fake, onChange, lexicons } = hostOver();
    await lexicons.readSenses('src', []);
    await flush();

    fake.setAvailable(true);

    expect(onChange).toHaveBeenCalledWith('src');
  });

  it('reports nothing when the software is reported unreachable as before', async () => {
    const { fake, onChange, lexicons } = hostOver();
    await lexicons.readSenses('src', []);
    await flush();

    fake.setAvailable(false);

    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports the project when its lexicon software leaves', async () => {
    const { fake, onChange } = await linkedHost();

    fake.setAvailable(false);

    expect(onChange).toHaveBeenCalledWith('src');
  });

  it('reads senses as unknown once its lexicon software leaves', async () => {
    const { fake, lexicons } = await linkedHost();

    fake.setAvailable(false);
    const senseOf = await readThrough(lexicons, [MANGO]);

    expect(senseOf(MANGO)).toBeUndefined();
  });

  it("closes a project's link watch when its lexicon software leaves", async () => {
    const { fake } = await linkedHost();

    fake.setAvailable(false);
    await flush();

    expect(fake.stopLink).toHaveBeenCalled();
  });

  it('ignores a link reported through a watch closed when its software left', async () => {
    const { fake, onChange } = await linkedHost();
    fake.setAvailable(false);
    onChange.mockClear();

    fake.link('src', 'lex-2');

    expect(onChange).not.toHaveBeenCalled();
  });

  // The software leaves and returns before the first watch closes, and that watch reports late.
  it('ignores a link reported through a watch that a later one replaced', async () => {
    const { fake, onChange, lexicons } = await linkedHost();
    const [[, reportThroughFirst]] = jest.mocked(fake.provider.subscribeToLink).mock.calls;
    fake.setAvailable(false);
    fake.setAvailable(true);
    await flush();
    fake.link('src', 'lex-2');
    onChange.mockClear();

    reportThroughFirst('lex-1');
    const senseOf = await readThrough(lexicons, [MANGO_2]);

    expect(onChange).not.toHaveBeenCalled();
    expect(senseOf(MANGO_2)).toEqual(MANGO_SENSE);
  });

  it('reads through a link reported while its watch is opening', async () => {
    const { fake, lexicons } = hostOver();
    jest.mocked(fake.provider.subscribeToLink).mockImplementation(async (_projectId, callback) => {
      callback('lex-1');
      return fake.stopLink;
    });
    await lexicons.readSenses('src', []);
    await flush();
    fake.setAvailable(true);
    await flush();

    const senseOf = await readThrough(lexicons, [MANGO]);

    expect(senseOf(MANGO)).toEqual(MANGO_SENSE);
  });

  it("watches a later project's link at once while its software is reachable", async () => {
    const { fake, lexicons } = await linkedHost();
    await lexicons.readSenses('other', []);

    fake.link('other', 'lex-1');
    const senseOf = await readThrough(lexicons, [MANGO], 'other');

    expect(senseOf(MANGO)).toEqual(MANGO_SENSE);
  });

  it('reads a sense that failed as unknown', async () => {
    const { fake, lexicons } = await linkedHost();
    fake.resolveSense.mockRejectedValueOnce(new Error('connection lost'));

    const senseOf = await readThrough(lexicons, [MANGO]);

    expect(senseOf(MANGO)).toBeUndefined();
  });

  it('asks again on the next read for a sense that failed', async () => {
    const { fake, lexicons } = await linkedHost();
    fake.resolveSense.mockRejectedValueOnce(new Error('connection lost'));
    await lexicons.readSenses('src', [MANGO]);

    const senseOf = await readThrough(lexicons, [MANGO]);

    expect(senseOf(MANGO)).toEqual(MANGO_SENSE);
  });

  it('drops a sense read through a lexicon that was replaced during the read', async () => {
    const { fake, lexicons } = await linkedHost();
    fake.resolveSense.mockImplementationOnce(async () => {
      fake.link('src', 'lex-2');
      return MANGO_SENSE;
    });

    const senseOf = await readThrough(lexicons, [MANGO]);

    expect(senseOf(MANGO)).toBeUndefined();
  });

  describe('heldSenses', () => {
    it('lists the senses not read yet, asking the lexicon for none', async () => {
      const { fake, lexicons } = await linkedHost();
      await lexicons.readSenses('src', [MANGO]);
      fake.resolveSense.mockClear();

      const { unread } = lexicons.heldSenses('src', [MANGO, MANGO_2]);

      expect(unread).toEqual([MANGO_2]);
      expect(fake.resolveSense).not.toHaveBeenCalled();
    });

    it('lists a sense whose read failed as not read', async () => {
      const { fake, lexicons } = await linkedHost();
      fake.resolveSense.mockRejectedValueOnce(new Error('connection lost'));
      await lexicons.readSenses('src', [MANGO]);

      expect(lexicons.heldSenses('src', [MANGO]).unread).toEqual([MANGO]);
    });

    it('holds nothing for a project whose senses were never read', () => {
      const { lexicons } = hostOver();

      const { senseOf, unread } = lexicons.heldSenses('src', [MANGO]);

      expect(senseOf(MANGO)).toBeUndefined();
      expect(unread).toEqual([MANGO]);
    });

    it('watches nothing when asked for the senses held', () => {
      const { fake, lexicons } = hostOver();

      lexicons.heldSenses('src', [MANGO]);

      expect(fake.provider.subscribeToAvailability).not.toHaveBeenCalled();
    });
  });

  describe('on a reported edit', () => {
    const RENAMED: ResolvedSense = { gloss: { en: 'ripe mango' } };
    const RETITLED: ResolvedSense = { gloss: { en: 'green mango' } };

    it('reports the project when an edited sense now reads differently', async () => {
      const { fake, onChange, lexicons } = await linkedHost();
      const senseOf = await readThrough(lexicons, [MANGO]);
      fake.resolveSense.mockResolvedValueOnce(RENAMED);

      fake.edit('lex-1', [MANGO]);
      await flush();

      expect(onChange).toHaveBeenCalledWith('src');
      expect(senseOf(MANGO)).toEqual(RENAMED);
    });

    it('reports nothing when every edited sense reads as before', async () => {
      const { fake, onChange, lexicons } = await linkedHost();
      await lexicons.readSenses('src', [MANGO]);

      fake.edit('lex-1', [MANGO]);
      await flush();

      expect(onChange).not.toHaveBeenCalled();
    });

    it('asks the lexicon nothing for an edited sense the project has not read', async () => {
      const { fake, lexicons } = await linkedHost();
      await lexicons.readSenses('src', []);

      fake.edit('lex-1', [MANGO]);
      await flush();

      expect(fake.resolveSense).not.toHaveBeenCalled();
    });

    it('reports the project when a sense edited during its first read now reads differently', async () => {
      const { fake, onChange, lexicons } = await linkedHost();
      const first = deferred<ResolvedSense | undefined>();
      fake.resolveSense.mockImplementationOnce(() => first.promise).mockResolvedValueOnce(RENAMED);
      const reading = lexicons.readSenses('src', [MANGO]);

      fake.edit('lex-1', [MANGO]);
      await flush();
      first.resolve(MANGO_SENSE);
      await reading;

      expect(onChange).toHaveBeenCalledWith('src');
      expect(lexicons.heldSenses('src', [MANGO]).senseOf(MANGO)).toEqual(RENAMED);
    });

    it('asks the lexicon nothing for an edited sense whose first read has finished and failed', async () => {
      const { fake, lexicons } = await linkedHost();
      fake.resolveSense.mockRejectedValueOnce(new Error('connection lost'));
      await lexicons.readSenses('src', [MANGO]);
      fake.resolveSense.mockClear();

      fake.edit('lex-1', [MANGO]);
      await flush();

      expect(fake.resolveSense).not.toHaveBeenCalled();
    });

    it('asks the lexicon once for a sense reported twice in one edit', async () => {
      const { fake, lexicons } = await linkedHost();
      await lexicons.readSenses('src', [MANGO]);
      fake.resolveSense.mockClear();

      fake.edit('lex-1', [MANGO, MANGO]);
      await flush();

      expect(fake.resolveSense).toHaveBeenCalledTimes(1);
    });

    it('keeps what a sense read before when it cannot be read again', async () => {
      const { fake, onChange, lexicons } = await linkedHost();
      const senseOf = await readThrough(lexicons, [MANGO]);
      fake.resolveSense.mockRejectedValueOnce(new Error('connection lost'));

      fake.edit('lex-1', [MANGO]);
      await flush();

      expect(onChange).not.toHaveBeenCalled();
      expect(senseOf(MANGO)).toEqual(MANGO_SENSE);
    });

    it.each([
      ['reads differently', RETITLED],
      ['reads as before', MANGO_SENSE],
    ])(
      "ignores a reply that arrives after a later edit's reply that %s",
      async (_case, laterReply) => {
        const { fake, lexicons } = await linkedHost();
        const senseOf = await readThrough(lexicons, [MANGO]);
        const earlier = deferred<ResolvedSense | undefined>();
        const later = deferred<ResolvedSense | undefined>();
        fake.resolveSense
          .mockImplementationOnce(() => earlier.promise)
          .mockImplementationOnce(() => later.promise);
        fake.edit('lex-1', [MANGO]);
        fake.edit('lex-1', [MANGO]);

        later.resolve(laterReply);
        await flush();
        earlier.resolve(RENAMED);
        await flush();

        expect(senseOf(MANGO)).toEqual(laterReply);
      },
    );

    it('reports nothing for a project released during the read', async () => {
      const { fake, onChange, lexicons } = await linkedHost();
      await lexicons.readSenses('src', [MANGO]);
      const reply = deferred<ResolvedSense | undefined>();
      fake.resolveSense.mockImplementationOnce(() => reply.promise);
      fake.edit('lex-1', [MANGO]);

      await lexicons.release('src');
      reply.resolve(RENAMED);
      await flush();

      expect(onChange).not.toHaveBeenCalled();
    });

    it('reports nothing for a read that finishes after disposal', async () => {
      const { fake, onChange, lexicons } = await linkedHost();
      await lexicons.readSenses('src', [MANGO]);
      const reply = deferred<ResolvedSense | undefined>();
      fake.resolveSense.mockImplementationOnce(() => reply.promise);
      fake.edit('lex-1', [MANGO]);

      await lexicons.dispose();
      reply.resolve(RENAMED);
      await flush();

      expect(onChange).not.toHaveBeenCalled();
    });

    it('closes the watch of the lexicon a relink leaves', async () => {
      const { fake } = await linkedHost();

      fake.link('src', 'lex-2');
      await flush();

      expect(fake.stopEdits).toHaveBeenCalledTimes(1);
    });

    it('ignores an edit reported through the watch of the lexicon a relink left', async () => {
      const { fake, lexicons } = await linkedHost();
      await lexicons.readSenses('src', [MANGO]);
      fake.link('src', 'lex-2');
      await lexicons.readSenses('src', [MANGO_2]);
      fake.resolveSense.mockClear();

      fake.edit('lex-1', [MANGO_2]);
      await flush();

      expect(fake.resolveSense).not.toHaveBeenCalled();
    });

    it('reads an edited sense through the lexicon a relink reached', async () => {
      const { fake, onChange, lexicons } = await linkedHost();
      fake.link('src', 'lex-2');
      const senseOf = await readThrough(lexicons, [MANGO_2]);
      onChange.mockClear();
      fake.resolveSense.mockResolvedValueOnce(RENAMED);

      fake.edit('lex-2', [MANGO_2]);
      await flush();

      expect(onChange).toHaveBeenCalledWith('src');
      expect(senseOf(MANGO_2)).toEqual(RENAMED);
    });

    it('ignores an edit reported through the watch of a released project', async () => {
      const { fake, lexicons } = await linkedHost();
      await lexicons.readSenses('src', [MANGO]);
      await lexicons.release('src');
      fake.resolveSense.mockClear();

      fake.edit('lex-1', [MANGO]);
      await flush();

      expect(fake.resolveSense).not.toHaveBeenCalled();
    });

    it('ignores an edit reported after disposal', async () => {
      const { fake, lexicons } = await linkedHost();
      await lexicons.readSenses('src', [MANGO]);
      await lexicons.dispose();
      fake.resolveSense.mockClear();

      fake.edit('lex-1', [MANGO]);
      await flush();

      expect(fake.resolveSense).not.toHaveBeenCalled();
    });
  });

  describe('release', () => {
    it('asks the lexicon again for a sense read before the release', async () => {
      const { fake, lexicons } = await linkedHost();
      await lexicons.readSenses('src', [MANGO]);
      fake.resolveSense.mockClear();

      await lexicons.release('src');
      await lexicons.readSenses('src', []);
      await flush();
      fake.link('src', 'lex-1');
      await lexicons.readSenses('src', [MANGO]);

      expect(fake.resolveSense).toHaveBeenCalledTimes(1);
    });

    it("closes the project's watches", async () => {
      const { fake, lexicons } = await linkedHost();

      await lexicons.release('src');

      expect(fake.stopLink).toHaveBeenCalled();
      expect(fake.stopEdits).toHaveBeenCalled();
    });

    it('ignores a link reported through a watch that the release closed', async () => {
      const { fake, onChange, lexicons } = await linkedHost();

      await lexicons.release('src');
      fake.link('src', 'lex-2');

      expect(onChange).not.toHaveBeenCalled();
    });

    it('closes the link watch of a release prompted while subscribing, and reconnects nothing', async () => {
      const fake = fakeProvider();
      jest.mocked(fake.provider.subscribeToLink).mockImplementation(async (_projectId, report) => {
        report('lex-1');
        return fake.stopLink;
      });
      const { onChange, lexicons } = hostOver(fake);
      onChange.mockImplementation((projectId: string) => lexicons.release(projectId));
      await lexicons.readSenses('src', []);
      await flush();

      fake.setAvailable(true);
      await flush();

      expect(fake.stopLink).toHaveBeenCalled();
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    it('opens no further link watch for a project released by a link reported while subscribing', async () => {
      const first = fakeProvider();
      const second = fakeProvider();
      jest.mocked(first.provider.subscribeToLink).mockImplementation(async (_projectId, report) => {
        report('lex-1');
        return first.stopLink;
      });
      const onChange = jest.fn();
      const lexicons = createHostLexicons({
        providers: [first.provider, second.provider],
        onChange,
        logger: { debug: () => {} },
      });
      await lexicons.readSenses('other', []);
      await flush();
      first.setAvailable(true);
      second.setAvailable(true);
      await flush();
      onChange.mockImplementation((projectId: string) => lexicons.release(projectId));

      await lexicons.readSenses('src', []);
      await flush();

      expect(second.provider.subscribeToLink).not.toHaveBeenCalledWith('src', expect.anything());
    });

    it('closes nothing for a project whose senses were never read', async () => {
      const { fake, lexicons } = await linkedHost();

      await lexicons.release('other');

      expect(fake.stopLink).not.toHaveBeenCalled();
    });
  });

  it('closes every watch on disposal', async () => {
    const { fake, lexicons } = await linkedHost();

    await expect(lexicons.dispose()).resolves.toBe(true);

    expect(fake.stopAvailability).toHaveBeenCalled();
    expect(fake.stopLink).toHaveBeenCalled();
    expect(fake.stopEdits).toHaveBeenCalled();
  });

  it('disposes having watched nothing', async () => {
    const { lexicons } = hostOver();

    await expect(lexicons.dispose()).resolves.toBe(true);
  });

  it('closes a watch that finishes opening after disposal', async () => {
    const fake = fakeProvider();
    const opened = deferred<void>();
    jest.mocked(fake.provider.subscribeToAvailability).mockImplementation(async () => {
      await opened.promise;
      return fake.stopAvailability;
    });
    const { lexicons } = hostOver(fake);
    await lexicons.readSenses('src', []);

    const disposing = lexicons.dispose();
    opened.resolve();
    await disposing;

    expect(fake.stopAvailability).toHaveBeenCalled();
  });

  it('ignores software reported reachable after disposal', async () => {
    const { fake, onChange, lexicons } = hostOver();
    await lexicons.readSenses('src', []);
    await flush();
    await lexicons.dispose();

    fake.setAvailable(true);

    expect(onChange).not.toHaveBeenCalled();
  });

  it('disposes after a watch that could not open', async () => {
    const fake = fakeProvider();
    jest.mocked(fake.provider.subscribeToAvailability).mockRejectedValue(new Error('refused'));
    const { lexicons } = hostOver(fake);
    await lexicons.readSenses('src', []);
    await flush();

    await expect(lexicons.dispose()).resolves.toBe(true);
  });

  it('reports a failed disposal when a watch fails to close', async () => {
    const { fake, lexicons } = await linkedHost();
    fake.stopLink.mockRejectedValue(new Error('gone'));

    await expect(lexicons.dispose()).resolves.toBe(false);
    expect(fake.stopAvailability).toHaveBeenCalled();
  });

  it('reports a failed disposal when a watch that opens after disposal fails to close', async () => {
    const fake = fakeProvider();
    const opened = deferred<void>();
    jest.mocked(fake.provider.subscribeToAvailability).mockImplementation(async () => {
      await opened.promise;
      return fake.stopAvailability;
    });
    fake.stopAvailability.mockResolvedValue(false);
    const { lexicons } = hostOver(fake);
    await lexicons.readSenses('src', []);

    const disposing = lexicons.dispose();
    opened.resolve();

    await expect(disposing).resolves.toBe(false);
  });

  it('reports a failed disposal when a link watch fails to close after its software leaves', async () => {
    const { fake, lexicons } = await linkedHost();
    fake.stopLink.mockResolvedValue(false);
    fake.setAvailable(false);
    await flush();

    await expect(lexicons.dispose()).resolves.toBe(false);
  });

  it('waits on disposal until a link watch finishes closing after its software leaves', async () => {
    const { fake, lexicons } = await linkedHost();
    const closed = deferred<boolean>();
    fake.stopLink.mockImplementation(() => closed.promise);
    fake.setAvailable(false);
    let disposed = false;

    const disposing = (async () => {
      await lexicons.dispose();
      disposed = true;
    })();
    await flush();
    const disposedBeforeClose = disposed;
    closed.resolve(true);
    await disposing;

    expect(disposedBeforeClose).toBe(false);
  });

  it('subscribes to availability once when a report made while subscribing prompts a read of another project', async () => {
    const fake = fakeProvider();
    jest.mocked(fake.provider.subscribeToAvailability).mockImplementation(async (report) => {
      report(true);
      return fake.stopAvailability;
    });
    const { onChange, lexicons } = hostOver(fake);
    onChange.mockImplementation((projectId: string) => {
      if (projectId === 'src') lexicons.readSenses('other', []);
    });

    await lexicons.readSenses('src', []);
    await flush();

    expect(fake.provider.subscribeToAvailability).toHaveBeenCalledTimes(1);
  });

  it('watches the link of a project read during an availability report once, and closes that watch on disposal', async () => {
    const fake = fakeProvider();
    jest.mocked(fake.provider.subscribeToAvailability).mockImplementation(async (report) => {
      report(true);
      return fake.stopAvailability;
    });
    const { onChange, lexicons } = hostOver(fake);
    onChange.mockImplementation((projectId: string) => {
      if (projectId === 'src') lexicons.readSenses('other', []);
    });

    await lexicons.readSenses('src', []);
    await flush();
    await lexicons.dispose();

    expect(
      jest.mocked(fake.provider.subscribeToLink).mock.calls.map(([projectId]) => projectId),
    ).toEqual(['src', 'other']);
    expect(fake.stopLink).toHaveBeenCalledTimes(2);
  });

  it('reports a failed disposal when an availability report made while subscribing prompts the disposal and that watch fails to close', async () => {
    const fake = fakeProvider();
    jest.mocked(fake.provider.subscribeToAvailability).mockImplementation(async (report) => {
      report(true);
      return fake.stopAvailability;
    });
    fake.stopAvailability.mockResolvedValue(false);
    const { onChange, lexicons } = hostOver(fake);
    let disposing: Promise<boolean> | undefined;
    onChange.mockImplementation(() => {
      disposing = lexicons.dispose();
    });

    await lexicons.readSenses('src', []);

    await expect(disposing).resolves.toBe(false);
  });
});
