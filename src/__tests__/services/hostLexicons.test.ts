/// <reference types="jest" />

import type { SenseRef } from 'interlinearizer';
import type { LexiconProvider, LexiconResolver, ResolvedSense } from 'interlinearizer/lexicon';
import { createHostLexicons } from '../../services/hostLexicons';
import { FW_LITE_AUTHORITY } from '../../utils/lexicon-authorities';

const MANGO: SenseRef = { authority: FW_LITE_AUTHORITY, projectId: 'lex-1', senseId: 'mango' };
const MANGO_SENSE: ResolvedSense = { gloss: { en: 'mango' } };

/** A provider whose watches a test drives, and whose lexicons answer through `resolveSense`. */
function fakeProvider() {
  const availability: ((available: boolean) => void)[] = [];
  const links = new Map<string, (lexiconId: string | undefined) => void>();
  const stopAvailability = jest.fn(async () => true);
  const stopLink = jest.fn(async () => true);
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
      authorities: [FW_LITE_AUTHORITY],
      capabilities: { search: false, create: false, allomorphs: false, msas: false },
      resolveSense: (ref) => resolveSense(ref, lexiconCode),
      listEntrySenses: async () => undefined,
      searchSenses: async () => [],
      createEntry: async () => {
        throw new Error('not offered');
      },
    }),
  };
  return {
    provider,
    resolveSense,
    stopAvailability,
    stopLink,
    setAvailable: (available: boolean) => availability.forEach((report) => report(available)),
    link: (projectId: string, lexiconId: string | undefined) => links.get(projectId)?.(lexiconId),
  };
}

/** Lets pending watches open. */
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

/** Host lexicons whose provider is reachable and links `src` to `lex-1`. */
async function linkedHost() {
  const host = hostOver();
  await host.lexicons.readSenses('src', []);
  await flush();
  host.fake.setAvailable(true);
  await flush();
  host.fake.link('src', 'lex-1');
  host.onChange.mockClear();
  return host;
}

describe('createHostLexicons', () => {
  it('reads a sense through the lexicon the project is linked to', async () => {
    const { lexicons } = await linkedHost();

    const senseOf = await lexicons.readSenses('src', [MANGO]);

    expect(senseOf(MANGO)).toEqual(MANGO_SENSE);
  });

  it('reads every sense as unknown before any lexicon software is reachable', async () => {
    const { lexicons } = hostOver();

    const senseOf = await lexicons.readSenses('src', [MANGO]);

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

  it('reports the project when its link changes', async () => {
    const { fake, onChange } = await linkedHost();

    fake.link('src', 'lex-2');

    expect(onChange).toHaveBeenCalledWith('src');
  });

  // lex-2 lacks the sense that lex-1 answered with.
  it('reads senses through the newly linked lexicon', async () => {
    const { fake, lexicons } = await linkedHost();
    await lexicons.readSenses('src', [MANGO]);

    fake.link('src', 'lex-2');
    const senseOf = await lexicons.readSenses('src', [MANGO]);

    expect(senseOf(MANGO)).toBeUndefined();
  });

  it('reports nothing when a link is reported unchanged', async () => {
    const { fake, onChange } = await linkedHost();

    fake.link('src', 'lex-1');

    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports the project when its link is dropped, its senses then unknown', async () => {
    const { fake, onChange, lexicons } = await linkedHost();

    fake.link('src', undefined);
    const senseOf = await lexicons.readSenses('src', [MANGO]);

    expect(onChange).toHaveBeenCalledWith('src');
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

  it('reports the project when its lexicon software leaves, its senses then unknown', async () => {
    const { fake, onChange, lexicons } = await linkedHost();

    fake.setAvailable(false);
    const senseOf = await lexicons.readSenses('src', [MANGO]);

    expect(onChange).toHaveBeenCalledWith('src');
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

  it("watches a later project's link at once while its software is reachable", async () => {
    const { fake, lexicons } = await linkedHost();
    await lexicons.readSenses('other', []);

    fake.link('other', 'lex-1');
    const senseOf = await lexicons.readSenses('other', [MANGO]);

    expect(senseOf(MANGO)).toEqual(MANGO_SENSE);
  });

  it('reads a sense that failed as unknown', async () => {
    const { fake, lexicons } = await linkedHost();
    fake.resolveSense.mockRejectedValueOnce(new Error('connection lost'));

    const senseOf = await lexicons.readSenses('src', [MANGO]);

    expect(senseOf(MANGO)).toBeUndefined();
  });

  it('asks again on the next read for a sense that failed', async () => {
    const { fake, lexicons } = await linkedHost();
    fake.resolveSense.mockRejectedValueOnce(new Error('connection lost'));
    await lexicons.readSenses('src', [MANGO]);

    const senseOf = await lexicons.readSenses('src', [MANGO]);

    expect(senseOf(MANGO)).toEqual(MANGO_SENSE);
  });

  it('drops a sense read through a lexicon that was replaced during the read', async () => {
    const { fake, lexicons } = await linkedHost();
    fake.resolveSense.mockImplementationOnce(async () => {
      fake.link('src', 'lex-2');
      return MANGO_SENSE;
    });

    const senseOf = await lexicons.readSenses('src', [MANGO]);

    expect(senseOf(MANGO)).toBeUndefined();
  });

  describe('refreshSenses', () => {
    const RENAMED: ResolvedSense = { gloss: { en: 'ripe mango' } };

    it('reports the project when a sense it read now reads differently', async () => {
      const { fake, onChange, lexicons } = await linkedHost();
      const senseOf = await lexicons.readSenses('src', [MANGO]);
      fake.resolveSense.mockResolvedValueOnce(RENAMED);

      await lexicons.refreshSenses('src');

      expect(onChange).toHaveBeenCalledWith('src');
      expect(senseOf(MANGO)).toEqual(RENAMED);
    });

    it('reports nothing when every sense reads as before', async () => {
      const { onChange, lexicons } = await linkedHost();
      await lexicons.readSenses('src', [MANGO]);

      await lexicons.refreshSenses('src');

      expect(onChange).not.toHaveBeenCalled();
    });

    it('keeps what a sense read before when it cannot be read again', async () => {
      const { fake, onChange, lexicons } = await linkedHost();
      const senseOf = await lexicons.readSenses('src', [MANGO]);
      fake.resolveSense.mockRejectedValueOnce(new Error('connection lost'));

      await lexicons.refreshSenses('src');

      expect(onChange).not.toHaveBeenCalled();
      expect(senseOf(MANGO)).toEqual(MANGO_SENSE);
    });

    it('reads nothing for a project whose senses were never read', async () => {
      const { fake, lexicons } = await linkedHost();

      await lexicons.refreshSenses('other');

      expect(fake.resolveSense).not.toHaveBeenCalled();
    });
  });

  it('closes every watch on disposal', async () => {
    const { fake, lexicons } = await linkedHost();

    await expect(lexicons.dispose()).resolves.toBe(true);

    expect(fake.stopAvailability).toHaveBeenCalled();
    expect(fake.stopLink).toHaveBeenCalled();
  });

  it('disposes having watched nothing', async () => {
    const { lexicons } = hostOver();

    await expect(lexicons.dispose()).resolves.toBe(true);
  });

  it('closes a watch that finishes opening after disposal', async () => {
    const fake = fakeProvider();
    jest.mocked(fake.provider.subscribeToAvailability).mockImplementation(async () => {
      await flush();
      return fake.stopAvailability;
    });
    const { lexicons } = hostOver(fake);
    await lexicons.readSenses('src', []);

    await lexicons.dispose();
    await flush();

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

  it('disposes when a watch fails to close', async () => {
    const { fake, lexicons } = await linkedHost();
    fake.stopLink.mockRejectedValue(new Error('gone'));

    await expect(lexicons.dispose()).resolves.toBe(true);
  });
});
