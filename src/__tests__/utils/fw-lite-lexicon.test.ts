/// <reference types="jest" />

import papi, { logger } from '@papi/frontend';
import type { EntryRef, SenseRef } from 'interlinearizer';
import type { LexiconProvider, SenseQuery } from 'interlinearizer/lexicon';
import type { LexiconEntry, LexiconSense } from '../../types/lexicon-extension';
import { createFwLiteLexiconProvider } from '../../utils/fw-lite-lexicon';
import { FW_LITE_AUTHORITY } from '../../utils/lexicon-authorities';
import {
  getMockedNetworkObjectGet,
  getMockedOnDidCreateNetworkObject,
  getMockedPdpGet,
  getMockedSendCommand,
  getMockedWaitForNetworkObject,
} from '../test-helpers';

const LEXICON = 'my-lexicon';

const mockNetworkObjectGet = getMockedNetworkObjectGet(papi);
const mockOnDidCreateNetworkObject = getMockedOnDidCreateNetworkObject(papi);
const mockWaitForNetworkObject = getMockedWaitForNetworkObject(papi);
const mockPdpGet = getMockedPdpGet(papi);
const mockSendCommand = getMockedSendCommand(papi);

/**
 * The subset of the entry service a test drives, with every call observable. `dispose()` fires the
 * handler the provider registers, as the platform does when the Lexicon extension disposes the
 * object.
 */
function stubService(
  overrides: Partial<
    Record<'getSense' | 'getEntry' | 'getEntries' | 'addEntry' | 'getWritingSystems', jest.Mock>
  >,
) {
  const handlers: (() => void)[] = [];
  return {
    getSense: jest.fn(async () => undefined),
    getEntry: jest.fn(async () => undefined),
    getEntries: jest.fn(async () => undefined),
    addEntry: jest.fn(async () => undefined),
    getWritingSystems: jest.fn(async () => undefined),
    onDidDispose: jest.fn((handler: () => void) => {
      handlers.push(handler);
      return () => true;
    }),
    dispose: () => handlers.forEach((handler) => handler()),
    ...overrides,
  };
}

/** Registers `service` as the lexicon entry service the provider will find. */
function serve(service: object) {
  mockWaitForNetworkObject.mockResolvedValue({ id: 'lexicon.entryService' });
  mockNetworkObjectGet.mockResolvedValue(service);
}

/** Leaves nothing registered, as when the Lexicon extension is not installed. */
function serveNothing() {
  mockWaitForNetworkObject.mockRejectedValue(new Error('timed out'));
}

/** Sense `s-1` of entry `e-1`. */
const WATER_SENSE: LexiconSense = { id: 's-1', entryId: 'e-1', gloss: { en: 'water' } };

function entry(overrides?: Partial<LexiconEntry>): LexiconEntry {
  return {
    id: 'e-1',
    lexemeForm: { hbo: 'mayim' },
    senses: [WATER_SENSE],
    ...overrides,
  };
}

/**
 * A search for entries whose form contains `text` in any writing system, with `overrides` replacing
 * any of those defaults.
 */
function formQuery(text: string, overrides: Partial<SenseQuery> = {}): SenseQuery {
  return { text, field: 'form', exact: false, ...overrides };
}

/**
 * A search for senses whose gloss contains `text` in any writing system, with `overrides` replacing
 * any of those defaults.
 */
function glossQuery(text: string, overrides: Partial<SenseQuery> = {}): SenseQuery {
  return { text, field: 'gloss', exact: false, ...overrides };
}

/**
 * The query that a form search for `text` sends the lexicon, matching whole or in part as `match`
 * says.
 */
function formFilter(text: string, match: 'contains' | 'exact' = 'contains') {
  return { fieldFilter: { text, fields: ['lexemeForm', 'citationForm'], match } };
}

function entryRef(projectId?: string): EntryRef {
  return { authority: FW_LITE_AUTHORITY, projectId, entryId: 'e-1' };
}

function senseRef(projectId?: string): SenseRef {
  return { authority: FW_LITE_AUTHORITY, projectId, senseId: 's-1' };
}

/**
 * A provider fresh for each test, so that no test finds the entry service that an earlier one
 * cached.
 */
let fwLiteLexiconProvider: LexiconProvider;

/** The handlers the provider registered for network-object creation, in registration order. */
let creationHandlers: ((details: { id: string }) => void)[];

/** Announces a network object registering, as the platform does for every one created. */
function announce(id: string) {
  creationHandlers.forEach((handler) => handler({ id }));
}

/**
 * Watches availability, collecting every report.
 *
 * @returns The reports so far, and what closes the watch.
 */
async function watchAvailability() {
  const reports: boolean[] = [];
  const unsubscribe = await fwLiteLexiconProvider.subscribeToAvailability((available) => {
    reports.push(available);
  });
  return { reports, unsubscribe };
}

/** The first availability report, from a watch closed straight after. */
async function firstReport(): Promise<boolean | undefined> {
  const { reports, unsubscribe } = await watchAvailability();
  await unsubscribe();
  return reports[0];
}

/** Lets pending look-ups settle. */
async function flush() {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

beforeEach(() => {
  fwLiteLexiconProvider = createFwLiteLexiconProvider(papi, logger);
  creationHandlers = [];
  mockOnDidCreateNetworkObject.mockImplementation((handler: (details: { id: string }) => void) => {
    creationHandlers.push(handler);
    return () => {
      creationHandlers = creationHandlers.filter((h) => h !== handler);
      return true;
    };
  });
});

describe('fwLiteLexiconProvider', () => {
  it('declares the FieldWorks Lite id space', () => {
    expect(fwLiteLexiconProvider.authority).toBe(FW_LITE_AUTHORITY);
  });

  describe('subscribeToAvailability', () => {
    it('reports available once the lexicon service is registered', async () => {
      serve(stubService({}));

      await expect(firstReport()).resolves.toBe(true);
    });

    it('reports unavailable when nothing registers the service in time', async () => {
      serveNothing();

      await expect(firstReport()).resolves.toBe(false);
    });

    it('reports unavailable when the service is announced but cannot be fetched', async () => {
      mockWaitForNetworkObject.mockResolvedValue({ id: 'x' });
      mockNetworkObjectGet.mockResolvedValue(undefined);

      await expect(firstReport()).resolves.toBe(false);
    });

    it('reports a service found before the watch began', async () => {
      serve(stubService({}));
      await firstReport();

      await expect(firstReport()).resolves.toBe(true);
    });

    it('waits for the service once, so a second lexicon action does not pay the wait again', async () => {
      serve(stubService({}));

      await firstReport();
      await firstReport();

      expect(mockWaitForNetworkObject).toHaveBeenCalledTimes(1);
    });

    it('shares one wait between lexicon actions that start together', async () => {
      serve(stubService({}));

      await Promise.all([firstReport(), firstReport()]);

      expect(mockWaitForNetworkObject).toHaveBeenCalledTimes(1);
      expect(mockNetworkObjectGet).toHaveBeenCalledTimes(1);
    });

    it('starts over after a look-up that found nothing, rather than holding the miss', async () => {
      serveNothing();
      await firstReport();

      serve(stubService({}));

      await expect(firstReport()).resolves.toBe(true);
      expect(mockWaitForNetworkObject).toHaveBeenCalledTimes(2);
    });

    it('reports the service once it registers after the first look-up gave up', async () => {
      serveNothing();
      const { reports } = await watchAvailability();

      serve(stubService({}));
      announce('lexicon.entryService');
      await flush();

      expect(reports).toEqual([false, true]);
    });

    it('ignores other network objects registering', async () => {
      serveNothing();
      const { reports } = await watchAvailability();

      announce('someone.elsesService');
      await flush();

      expect(reports).toEqual([false]);
      expect(mockWaitForNetworkObject).toHaveBeenCalledTimes(1);
    });

    it('reports unavailable once the service it held is disposed', async () => {
      const service = stubService({});
      serve(service);
      const { reports } = await watchAvailability();

      service.dispose();

      expect(reports).toEqual([true, false]);
    });

    it('reports the service again once the Lexicon extension registers it anew', async () => {
      const first = stubService({});
      serve(first);
      const { reports } = await watchAvailability();
      first.dispose();

      serve(stubService({}));
      announce('lexicon.entryService');
      await flush();

      expect(reports).toEqual([true, false, true]);
    });

    it('keeps the live service when a disposed one fires its handler again', async () => {
      const first = stubService({});
      serve(first);
      const { reports } = await watchAvailability();
      first.dispose();
      serve(stubService({}));
      announce('lexicon.entryService');
      await flush();

      first.dispose();

      expect(reports).toEqual([true, false, true]);
      await expect(firstReport()).resolves.toBe(true);
      expect(mockWaitForNetworkObject).toHaveBeenCalledTimes(2);
    });

    it('reports nothing once closed', async () => {
      const service = stubService({});
      serve(service);
      const { reports, unsubscribe } = await watchAvailability();

      await unsubscribe();
      service.dispose();
      announce('lexicon.entryService');
      await flush();

      expect(reports).toEqual([true]);
      expect(creationHandlers).toEqual([]);
    });
  });

  describe('connected to no lexicon', () => {
    it('still declares the authority, so a ref FieldWorks Lite minted is not foreign', () => {
      expect(fwLiteLexiconProvider.connect().authorities).toEqual([FW_LITE_AUTHORITY]);
    });

    it('offers no capability, so nothing invites use of a lexicon that is not linked', () => {
      expect(fwLiteLexiconProvider.connect().capabilities).toEqual({
        search: false,
        create: false,
        allomorphs: false,
        msas: false,
      });
    });

    it('resolves no sense', async () => {
      await expect(
        fwLiteLexiconProvider.connect().resolveSense(senseRef()),
      ).resolves.toBeUndefined();
    });

    it('finds nothing to gloss a form with', async () => {
      await expect(
        fwLiteLexiconProvider.connect().searchSenses(formQuery('mayim')),
      ).resolves.toEqual([]);
    });

    it('refuses to create an entry rather than reporting one it did not create', async () => {
      await expect(
        fwLiteLexiconProvider.connect().createEntry({ form: 'mayim', writingSystem: 'hbo' }),
      ).rejects.toThrow('No lexicon is connected');
    });

    it('lists no analysis languages, and asks no lexicon for any', async () => {
      const service = stubService({});
      serve(service);

      await expect(
        fwLiteLexiconProvider.connect().listAnalysisLanguages(),
      ).resolves.toBeUndefined();
      expect(service.getWritingSystems).not.toHaveBeenCalled();
    });
  });

  describe('connected to a lexicon', () => {
    it('can be searched and added to, and holds no allomorphs or analyses', () => {
      expect(fwLiteLexiconProvider.connect(LEXICON).capabilities).toEqual({
        search: true,
        create: true,
        allomorphs: false,
        msas: false,
      });
    });

    describe('resolveSense', () => {
      it('resolves a sense of the connected lexicon to its gloss', async () => {
        const service = stubService({
          getSense: jest.fn(async () => WATER_SENSE),
        });
        serve(service);

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).resolveSense(senseRef(LEXICON)),
        ).resolves.toEqual({ gloss: { en: 'water' } });
        expect(service.getSense).toHaveBeenCalledWith(LEXICON, 's-1');
      });

      it('misses a ref naming another lexicon, and never asks that lexicon for it', async () => {
        const service = stubService({});
        serve(service);

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).resolveSense(senseRef('other-lexicon')),
        ).resolves.toBeUndefined();
        expect(service.getSense).not.toHaveBeenCalled();
      });

      it('misses a ref that names no lexicon, rather than taking the connected one as meant', async () => {
        const service = stubService({});
        serve(service);

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).resolveSense(senseRef()),
        ).resolves.toBeUndefined();
        expect(service.getSense).not.toHaveBeenCalled();
      });

      it('misses a sense the lexicon does not have', async () => {
        serve(stubService({}));

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).resolveSense(senseRef(LEXICON)),
        ).resolves.toBeUndefined();
      });

      it('misses while the lexicon is unreachable', async () => {
        serveNothing();

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).resolveSense(senseRef(LEXICON)),
        ).resolves.toBeUndefined();
      });
    });

    describe('listEntrySenses', () => {
      it('names every sense of the entry the sense belongs to', async () => {
        const service = stubService({
          getSense: jest.fn(async () => WATER_SENSE),
          getEntry: jest.fn(async () =>
            entry({
              senses: [WATER_SENSE, { id: 's-2', entryId: 'e-1', gloss: { en: 'waters' } }],
            }),
          ),
        });
        serve(service);

        const senses = await fwLiteLexiconProvider
          .connect(LEXICON)
          .listEntrySenses(senseRef(LEXICON));

        expect(service.getEntry).toHaveBeenCalledWith(LEXICON, 'e-1');
        expect(senses).toEqual([
          {
            gloss: { en: 'water' },
            headword: { hbo: 'mayim' },
            entryRef: entryRef(LEXICON),
            senseRef: senseRef(LEXICON),
          },
          {
            gloss: { en: 'waters' },
            headword: { hbo: 'mayim' },
            entryRef: entryRef(LEXICON),
            senseRef: { ...senseRef(LEXICON), senseId: 's-2' },
          },
        ]);
      });

      it('misses a ref naming another lexicon, and never asks that lexicon for it', async () => {
        const service = stubService({});
        serve(service);

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).listEntrySenses(senseRef('other-lexicon')),
        ).resolves.toBeUndefined();
        expect(service.getSense).not.toHaveBeenCalled();
      });

      it('misses with no lexicon connected', async () => {
        const service = stubService({});
        serve(service);

        await expect(
          fwLiteLexiconProvider.connect().listEntrySenses(senseRef(LEXICON)),
        ).resolves.toBeUndefined();
        expect(service.getSense).not.toHaveBeenCalled();
      });

      it('misses a sense the lexicon does not have, and asks for no entry', async () => {
        const service = stubService({});
        serve(service);

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).listEntrySenses(senseRef(LEXICON)),
        ).resolves.toBeUndefined();
        expect(service.getEntry).not.toHaveBeenCalled();
      });

      it('misses a sense whose entry the lexicon no longer has', async () => {
        serve(
          stubService({
            getSense: jest.fn(async () => WATER_SENSE),
          }),
        );

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).listEntrySenses(senseRef(LEXICON)),
        ).resolves.toBeUndefined();
      });

      it('misses while the lexicon is unreachable', async () => {
        serveNothing();

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).listEntrySenses(senseRef(LEXICON)),
        ).resolves.toBeUndefined();
      });
    });

    describe('searchSenses', () => {
      it('names every sense of every matching entry, alongside the form it is listed under', async () => {
        const service = stubService({
          getEntries: jest.fn(async () => [
            entry({
              senses: [WATER_SENSE, { id: 's-2', entryId: 'e-1', gloss: { en: 'waters' } }],
            }),
            entry({
              id: 'e-2',
              lexemeForm: { hbo: 'mayim2' },
              senses: [{ id: 's-3', entryId: 'e-2', gloss: { en: 'sea' } }],
            }),
          ]),
        });
        serve(service);

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).searchSenses(formQuery('mayim')),
        ).resolves.toEqual([
          {
            gloss: { en: 'water' },
            headword: { hbo: 'mayim' },
            entryRef: { authority: FW_LITE_AUTHORITY, projectId: LEXICON, entryId: 'e-1' },
            senseRef: { authority: FW_LITE_AUTHORITY, projectId: LEXICON, senseId: 's-1' },
          },
          {
            gloss: { en: 'waters' },
            headword: { hbo: 'mayim' },
            entryRef: { authority: FW_LITE_AUTHORITY, projectId: LEXICON, entryId: 'e-1' },
            senseRef: { authority: FW_LITE_AUTHORITY, projectId: LEXICON, senseId: 's-2' },
          },
          {
            gloss: { en: 'sea' },
            headword: { hbo: 'mayim2' },
            entryRef: { authority: FW_LITE_AUTHORITY, projectId: LEXICON, entryId: 'e-2' },
            senseRef: { authority: FW_LITE_AUTHORITY, projectId: LEXICON, senseId: 's-3' },
          },
        ]);
        expect(service.getEntries).toHaveBeenCalledWith(LEXICON, formFilter('mayim'));
      });

      it('drops an entry holding no form in the writing system asked for', async () => {
        serve(
          stubService({
            getEntries: jest.fn(async () => [
              entry(),
              entry({ id: 'e-2', lexemeForm: { el: 'hydor' } }),
            ]),
          }),
        );

        const candidates = await fwLiteLexiconProvider
          .connect(LEXICON)
          .searchSenses(formQuery('mayim', { writingSystem: 'hbo' }));

        expect(candidates).toHaveLength(1);
        expect(candidates[0].headword).toEqual({ hbo: 'mayim' });
      });

      it('finds nothing when the lexicon cannot be read', async () => {
        serve(stubService({}));

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).searchSenses(formQuery('mayim')),
        ).resolves.toEqual([]);
      });

      it('finds nothing when the Lexicon extension is not installed', async () => {
        serveNothing();

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).searchSenses(formQuery('mayim')),
        ).resolves.toEqual([]);
      });
    });

    describe('listAnalysisLanguages', () => {
      it("lists the lexicon's analysis writing systems in its own order", async () => {
        const service = stubService({
          getWritingSystems: jest.fn(async () => ({
            analysis: [
              { wsId: 'fr', isAudio: false },
              { wsId: 'en', isAudio: false },
            ],
            vernacular: [{ wsId: 'hbo', isAudio: false }],
          })),
        });
        serve(service);

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).listAnalysisLanguages(),
        ).resolves.toEqual(['fr', 'en']);
        expect(service.getWritingSystems).toHaveBeenCalledWith(LEXICON);
      });

      it('leaves out a writing system that records speech, since no gloss is typed in one', async () => {
        serve(
          stubService({
            getWritingSystems: jest.fn(async () => ({
              analysis: [
                { wsId: 'en', isAudio: false },
                { wsId: 'en-Zxxx-x-audio', isAudio: true },
              ],
              vernacular: [],
            })),
          }),
        );

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).listAnalysisLanguages(),
        ).resolves.toEqual(['en']);
      });

      it('lists none for a lexicon that is not there', async () => {
        serve(stubService({}));

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).listAnalysisLanguages(),
        ).resolves.toBeUndefined();
      });

      it('lists none where FieldWorks Lite cannot be reached', async () => {
        serveNothing();

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).listAnalysisLanguages(),
        ).resolves.toBeUndefined();
      });

      it('rejects when asking the lexicon fails', async () => {
        serve(stubService({ getWritingSystems: jest.fn().mockRejectedValue(new Error('lost')) }));

        await expect(
          fwLiteLexiconProvider.connect(LEXICON).listAnalysisLanguages(),
        ).rejects.toThrow('lost');
      });
    });

    describe('createEntry', () => {
      it('creates the entry under one sense, so a gloss has a sense to link to', async () => {
        const service = stubService({
          addEntry: jest.fn(async () => entry()),
        });
        serve(service);

        await expect(
          fwLiteLexiconProvider
            .connect(LEXICON)
            .createEntry({ form: 'mayim', writingSystem: 'hbo', gloss: { en: 'water' } }),
        ).resolves.toEqual({
          entryRef: { authority: FW_LITE_AUTHORITY, projectId: LEXICON, entryId: 'e-1' },
          senseRef: { authority: FW_LITE_AUTHORITY, projectId: LEXICON, senseId: 's-1' },
        });
        expect(service.addEntry).toHaveBeenCalledWith(LEXICON, {
          lexemeForm: { hbo: 'mayim' },
          senses: [{ gloss: { en: 'water' } }],
        });
      });

      it('creates a sense for an entry drafted without a gloss', async () => {
        const service = stubService({ addEntry: jest.fn(async () => entry()) });
        serve(service);

        await fwLiteLexiconProvider
          .connect(LEXICON)
          .createEntry({ form: 'mayim', writingSystem: 'hbo' });

        expect(service.addEntry).toHaveBeenCalledWith(LEXICON, {
          lexemeForm: { hbo: 'mayim' },
          senses: [{ gloss: {} }],
        });
      });

      it('refuses when the lexicon is unreachable', async () => {
        serveNothing();

        await expect(
          fwLiteLexiconProvider
            .connect(LEXICON)
            .createEntry({ form: 'mayim', writingSystem: 'hbo' }),
        ).rejects.toThrow('unreachable');
      });

      it('refuses when the lexicon reports no entry', async () => {
        serve(stubService({}));

        await expect(
          fwLiteLexiconProvider
            .connect(LEXICON)
            .createEntry({ form: 'mayim', writingSystem: 'hbo' }),
        ).rejects.toThrow('no entry and sense');
      });

      it('refuses when the created entry carries no sense a gloss could link to', async () => {
        serve(stubService({ addEntry: jest.fn(async () => entry({ senses: [] })) }));

        await expect(
          fwLiteLexiconProvider
            .connect(LEXICON)
            .createEntry({ form: 'mayim', writingSystem: 'hbo' }),
        ).rejects.toThrow('no entry and sense');
      });
    });
  });
});

describe('fwLiteLexiconProvider on a record missing a field its type requires', () => {
  // Written out with the field simply absent, rather than derived from a well-formed record, so
  // that a fixture cannot quietly regain a field the service declares required.
  const GLOSSLESS_SENSE = { id: 's-1' };
  const SENSELESS_ENTRY = { id: 'e-1', lexemeForm: { hbo: 'mayim' } };
  const FORMLESS_ENTRY = {
    id: 'e-1',
    senses: [{ id: 's-1', entryId: 'e-1', gloss: { en: 'water' } }],
  };

  it('lists no analysis languages for writing systems carrying no analysis list', async () => {
    serve(stubService({ getWritingSystems: jest.fn(async () => ({ vernacular: [] })) }));

    await expect(fwLiteLexiconProvider.connect(LEXICON).listAnalysisLanguages()).resolves.toEqual(
      [],
    );
  });

  it('reads a sense carrying no gloss as unglossed, not as a gloss of nothing', async () => {
    serve(stubService({ getSense: jest.fn(async () => GLOSSLESS_SENSE) }));

    const sense = await fwLiteLexiconProvider.connect(LEXICON).resolveSense(senseRef(LEXICON));

    expect(sense).toEqual({ gloss: {} });
  });

  it('offers no candidate for an entry carrying no senses', async () => {
    serve(stubService({ getEntries: jest.fn(async () => [SENSELESS_ENTRY]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim'));

    expect(candidates).toEqual([]);
  });

  it('matches no writing system for an entry listed under no form', async () => {
    serve(stubService({ getEntries: jest.fn(async () => [FORMLESS_ENTRY]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim', { writingSystem: 'hbo' }));

    expect(candidates).toEqual([]);
  });

  it('offers a candidate naming no form when a gloss matches on an entry listed under none', async () => {
    serve(stubService({ getEntries: jest.fn(async () => [FORMLESS_ENTRY]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery('water'));

    expect(candidates).toEqual([
      { gloss: { en: 'water' }, entryRef: entryRef(LEXICON), senseRef: senseRef(LEXICON) },
    ]);
  });

  it('matches no gloss for a sense carrying none', async () => {
    serve(
      stubService({
        getEntries: jest.fn(async () => [{ ...SENSELESS_ENTRY, senses: [GLOSSLESS_SENSE] }]),
      }),
    );

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery('water'));

    expect(candidates).toEqual([]);
  });

  it('says what went wrong when a created entry carries no senses at all', async () => {
    serve(stubService({ addEntry: jest.fn(async () => SENSELESS_ENTRY) }));

    await expect(
      fwLiteLexiconProvider.connect(LEXICON).createEntry({ form: 'mayim', writingSystem: 'hbo' }),
    ).rejects.toThrow('no entry and sense');
  });
});

describe('fwLiteLexiconProvider searchSenses by form', () => {
  it('keeps an entry whose citation form matches where its lexeme form does not', async () => {
    const cited = entry({ citationForm: { hbo: 'hammayim' } });
    serve(stubService({ getEntries: jest.fn(async () => [cited]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('hammayim', { writingSystem: 'hbo' }));

    expect(candidates.map((c) => c.senseRef.senseId)).toEqual(['s-1']);
  });

  it('keeps an entry whose form in the writing system asked for holds the text within it', async () => {
    serve(
      stubService({
        getEntries: jest.fn(async () => [entry({ lexemeForm: { hbo: 'hammayim' } })]),
      }),
    );

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim', { writingSystem: 'hbo' }));

    expect(candidates.map((c) => c.senseRef.senseId)).toEqual(['s-1']);
  });

  it('asks the lexicon for whole forms when the search is exact', async () => {
    const service = stubService({
      getEntries: jest.fn(async () => [entry({ lexemeForm: { hbo: 'Mayim' } })]),
    });
    serve(service);

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim', { exact: true }));

    expect(service.getEntries).toHaveBeenCalledWith(LEXICON, formFilter('mayim', 'exact'));
    expect(candidates.map((c) => c.entryRef.entryId)).toEqual(['e-1']);
  });

  it('drops an entry the lexicon matched by reading a letter with a stroke as the plain letter, when the search is exact', async () => {
    serve(
      stubService({
        getEntries: jest.fn(async () => [
          entry({ id: 'e-plain', lexemeForm: { pl: 'lodz' } }),
          entry({ id: 'e-stroke', lexemeForm: { pl: 'Łódź' } }),
        ]),
      }),
    );

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('lodz', { exact: true }));

    expect(candidates.map((c) => c.entryRef.entryId)).toEqual(['e-plain']);
  });

  it('keeps only an entry whose whole form, ignoring surrounding spaces, matches when the search is exact', async () => {
    serve(
      stubService({
        getEntries: jest.fn(async () => [
          entry({ id: 'e-long', lexemeForm: { hbo: 'hammayim' } }),
          entry({ id: 'e-whole', lexemeForm: { hbo: ' mayim ' } }),
        ]),
      }),
    );

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim', { exact: true, writingSystem: 'hbo' }));

    expect(candidates.map((c) => c.entryRef.entryId)).toEqual(['e-whole']);
  });

  it('keeps only an entry whose whole form in the writing system asked for matches, ignoring case, when the search is exact', async () => {
    serve(
      stubService({
        getEntries: jest.fn(async () => [
          entry({ id: 'e-long', lexemeForm: { hbo: 'hammayim' } }),
          entry({ id: 'e-whole', lexemeForm: { hbo: 'Mayim' } }),
        ]),
      }),
    );

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim', { exact: true, writingSystem: 'hbo' }));

    expect(candidates.map((c) => c.entryRef.entryId)).toEqual(['e-whole']);
  });

  it('offers every sense of a matching entry, whatever their glosses', async () => {
    const twoSenses = entry({
      senses: [
        { id: 's-1', entryId: 'e-1', gloss: { en: 'water' } },
        { id: 's-2', entryId: 'e-1', gloss: { en: 'sea' } },
      ],
    });
    serve(stubService({ getEntries: jest.fn(async () => [twoSenses]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim'));

    expect(candidates.map((c) => c.senseRef.senseId)).toEqual(['s-1', 's-2']);
  });

  it('asks the lexicon for a form written with affix markers by the bare form', async () => {
    const service = stubService({});
    serve(service);

    await fwLiteLexiconProvider.connect(LEXICON).searchSenses(formQuery(' -un- ', { exact: true }));

    expect(service.getEntries).toHaveBeenCalledWith(LEXICON, formFilter('un', 'exact'));
  });

  it('matches a form written with affix markers to the entry listed under the bare form', async () => {
    serve(
      stubService({
        getEntries: jest.fn(async () => [
          entry({ id: 'e-prefix', lexemeForm: { en: 'un' } }),
          entry({ id: 'e-suffix', lexemeForm: { en: '-ing' } }),
        ]),
      }),
    );
    const resolver = fwLiteLexiconProvider.connect(LEXICON);

    const prefix = await resolver.searchSenses(
      formQuery('un-', { exact: true, writingSystem: 'en' }),
    );
    const suffix = await resolver.searchSenses(
      formQuery('ing', { exact: true, writingSystem: 'en' }),
    );

    expect(prefix.map((c) => c.entryRef.entryId)).toEqual(['e-prefix']);
    expect(suffix.map((c) => c.entryRef.entryId)).toEqual(['e-suffix']);
  });

  it('asks the lexicon for a query of affix markers alone as written', async () => {
    const service = stubService({});
    serve(service);

    await fwLiteLexiconProvider.connect(LEXICON).searchSenses(formQuery(' - '));

    expect(service.getEntries).toHaveBeenCalledWith(LEXICON, formFilter('-'));
  });

  it('matches a query of affix markers alone as written, inside a form or at its edge', async () => {
    serve(
      stubService({
        getEntries: jest.fn(async () => [
          entry({ id: 'e-dash', lexemeForm: { en: 'up-to-date' } }),
          entry({ id: 'e-edge', lexemeForm: { en: 'un-' } }),
          entry({ id: 'e-plain', lexemeForm: { en: 'update' } }),
        ]),
      }),
    );

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('-', { writingSystem: 'en' }));

    expect(candidates.map((c) => c.entryRef.entryId)).toEqual(['e-dash', 'e-edge']);
  });

  it('names a candidate by its citation form where the entry has one, else by its lexeme form', async () => {
    serve(
      stubService({
        getEntries: jest.fn(async () => [
          entry({
            lexemeForm: { hbo: 'mayim', en: 'water' },
            citationForm: { hbo: 'hammayim', en: ' ' },
          }),
        ]),
      }),
    );

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('hammayim'));

    expect(candidates[0]?.headword).toEqual({ hbo: 'hammayim', en: 'water' });
  });
});

describe('fwLiteLexiconProvider searchSenses by gloss', () => {
  const SENSES: LexiconSense[] = [
    { id: 's-water', entryId: 'e-1', gloss: { en: 'water', fr: 'eau' } },
    { id: 's-waters', entryId: 'e-1', gloss: { en: 'Waters' } },
    { id: 's-sea', entryId: 'e-1', gloss: { en: 'sea' } },
  ];

  /** Serves one entry holding {@link SENSES}. */
  function serveSenses() {
    serve(stubService({ getEntries: jest.fn(async () => [entry({ senses: SENSES })]) }));
  }

  it('offers only the senses whose gloss holds the text', async () => {
    serveSenses();

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery('water'));

    expect(candidates.map((c) => c.senseRef.senseId)).toEqual(['s-water', 's-waters']);
  });

  it('offers only the senses whose whole gloss matches, ignoring case, when the search is exact', async () => {
    serveSenses();

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery('WATER', { exact: true }));

    expect(candidates.map((c) => c.senseRef.senseId)).toEqual(['s-water']);
  });

  it('keeps a sense whose whole gloss, stored with surrounding spaces, matches when the search is exact', async () => {
    // The lexicon matched the entry on its other sense's gloss.
    const service = stubService({
      getEntries: jest.fn(async () => [
        entry({
          senses: [
            { id: 's-plain', entryId: 'e-1', gloss: { en: 'water' } },
            { id: 's-padded', entryId: 'e-1', gloss: { en: ' water ' } },
          ],
        }),
      ]),
    });
    serve(service);

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery('water', { exact: true }));

    expect(service.getEntries).toHaveBeenCalledWith(LEXICON, {
      fieldFilter: { text: 'water', fields: ['gloss'], match: 'exact' },
    });
    expect(candidates.map((c) => c.senseRef.senseId)).toEqual(['s-plain', 's-padded']);
  });

  it('misses a whole gloss spaced differently inside when the search is exact', async () => {
    serve(
      stubService({
        getEntries: jest.fn(async () => [
          entry({ senses: [{ id: 's-spaced', entryId: 'e-1', gloss: { en: 'living  water' } }] }),
        ]),
      }),
    );

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery('living water', { exact: true }));

    expect(candidates).toEqual([]);
  });

  it('asks the lexicon once, for glosses holding the text as written', async () => {
    const getEntries = jest.fn(async () => [
      entry({ senses: [{ id: 's-cote', entryId: 'e-1', gloss: { fr: 'cote' } }] }),
    ]);
    serve(stubService({ getEntries }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery(' côte ', { exact: true, writingSystem: 'fr' }));

    expect(getEntries).toHaveBeenCalledTimes(1);
    expect(getEntries).toHaveBeenCalledWith(LEXICON, {
      fieldFilter: { text: 'côte', fields: ['gloss'], match: 'exact' },
    });
    expect(candidates.map((c) => c.senseRef.senseId)).toEqual(['s-cote']);
  });

  it('drops an entry the lexicon matched only by its form', async () => {
    serveSenses();

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery('mayim'));

    expect(candidates).toEqual([]);
  });

  it('misses a gloss held only in another writing system than the one asked for', async () => {
    serveSenses();

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery('eau', { writingSystem: 'en' }));

    expect(candidates).toEqual([]);
  });

  it('matches a gloss in the writing system asked for', async () => {
    serveSenses();

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery('eau', { writingSystem: 'fr' }));

    expect(candidates.map((c) => c.senseRef.senseId)).toEqual(['s-water']);
  });

  it('matches a gloss the lexicon keys under a broader tag of the language asked for', async () => {
    serveSenses();

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(glossQuery('sea', { writingSystem: 'en-US' }));

    expect(candidates.map((c) => c.senseRef.senseId)).toEqual(['s-sea']);
  });

  it('matches a gloss in any writing system when none is asked for', async () => {
    serveSenses();

    const candidates = await fwLiteLexiconProvider.connect(LEXICON).searchSenses(glossQuery('eau'));

    expect(candidates.map((c) => c.senseRef.senseId)).toEqual(['s-water']);
  });
});

describe('fwLiteLexiconProvider searchSenses limits', () => {
  it('caps the candidates left once the search has narrowed them', async () => {
    serve(
      stubService({
        getEntries: jest.fn(async () => [
          entry({ id: 'e-yam', lexemeForm: { hbo: 'yam' } }),
          entry({ id: 'e-2' }),
          entry({ id: 'e-3' }),
        ]),
      }),
    );

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim', { limit: 1, writingSystem: 'hbo' }));

    expect(candidates.map((c) => c.entryRef.entryId)).toEqual(['e-2']);
  });

  it('caps at none for a limit below zero, rather than trimming from the end', async () => {
    serve(stubService({ getEntries: jest.fn(async () => [entry(), entry({ id: 'e-2' })]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim', { limit: -1 }));

    expect(candidates).toEqual([]);
  });

  it('caps at none for a limit of zero', async () => {
    serve(stubService({ getEntries: jest.fn(async () => [entry()]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim', { limit: 0 }));

    expect(candidates).toEqual([]);
  });
});

describe('fwLiteLexiconProvider searchSenses writing systems', () => {
  it('drops an entry whose queried text sits under another writing system', async () => {
    // The backend searches every writing system it holds forms in, so it matched this entry on its
    // English form. Asked for Hebrew, the Hebrew form is the one that has to match.
    const multilingual = entry({ lexemeForm: { en: 'water', hbo: 'mayim' } });
    serve(stubService({ getEntries: jest.fn(async () => [multilingual]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('water', { writingSystem: 'hbo' }));

    expect(candidates).toEqual([]);
  });

  it('keeps an entry whose form in the requested writing system matches', async () => {
    const multilingual = entry({ lexemeForm: { en: 'water', hbo: 'mayim' } });
    serve(stubService({ getEntries: jest.fn(async () => [multilingual]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('mayim', { writingSystem: 'hbo' }));

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.headword).toEqual({ en: 'water', hbo: 'mayim' });
  });

  it('keeps a match the lexicon made on a pointed form, which the fold reaches', async () => {
    const pointed = entry({ lexemeForm: { hbo: '\u05de\u05b7\u05d9\u05b4\u05dd' } });
    serve(stubService({ getEntries: jest.fn(async () => [pointed]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('\u05de\u05d9\u05dd', { writingSystem: 'hbo' }));

    expect(candidates).toHaveLength(1);
  });

  it('searches every writing system when none is asked for', async () => {
    const multilingual = entry({ lexemeForm: { en: 'water', hbo: 'mayim' } });
    serve(stubService({ getEntries: jest.fn(async () => [multilingual]) }));

    const candidates = await fwLiteLexiconProvider
      .connect(LEXICON)
      .searchSenses(formQuery('water'));

    expect(candidates).toHaveLength(1);
  });
});

describe('fwLiteLexiconProvider.subscribeToLink', () => {
  /** A project data provider whose setting watch is observable, holding the watch's callback. */
  function stubPdp(unsubscribe = jest.fn(async () => true)) {
    const watch: { report?: (value: unknown) => void } = {};
    return {
      subscribeSetting: jest.fn(async (_key: string, callback: (value: unknown) => void) => {
        watch.report = callback;
        return unsubscribe;
      }),
      watch,
      unsubscribe,
    };
  }

  it("watches the Lexicon extension's record for the project asked about", async () => {
    const pdp = stubPdp();
    mockPdpGet.mockResolvedValue(pdp);
    const callback = jest.fn();

    await fwLiteLexiconProvider.subscribeToLink('project-1', callback);

    expect(mockPdpGet).toHaveBeenCalledWith('platform.base', 'project-1');
    expect(pdp.subscribeSetting).toHaveBeenCalledWith('lexicon.lexiconCode', expect.any(Function));
  });

  it.each<[string, unknown, string | undefined]>([
    ['a stored lexicon code', LEXICON, LEXICON],
    ['a cleared setting', '', undefined],
  ])('reports %s', async (_case, value, expected) => {
    const pdp = stubPdp();
    mockPdpGet.mockResolvedValue(pdp);
    const callback = jest.fn();
    await fwLiteLexiconProvider.subscribeToLink('project-1', callback);

    pdp.watch.report?.(value);

    expect(callback).toHaveBeenLastCalledWith(expected);
  });

  it('hands back the watch so the caller can close it', async () => {
    const pdp = stubPdp();
    mockPdpGet.mockResolvedValue(pdp);

    const unsubscribe = await fwLiteLexiconProvider.subscribeToLink('project-1', jest.fn());
    await unsubscribe();

    expect(pdp.unsubscribe).toHaveBeenCalled();
  });

  it('reports nothing for a setting the platform could not read, so the last link stands', async () => {
    const pdp = stubPdp();
    mockPdpGet.mockResolvedValue(pdp);
    const callback = jest.fn();
    await fwLiteLexiconProvider.subscribeToLink('project-1', callback);
    pdp.watch.report?.(LEXICON);

    pdp.watch.report?.({ platformErrorVersion: 1, message: 'nope' });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenLastCalledWith(LEXICON);
  });

  it('reports nothing for a project whose setting cannot be reached', async () => {
    mockPdpGet.mockRejectedValue(new Error('no such project'));
    const callback = jest.fn();

    const unsubscribe = await fwLiteLexiconProvider.subscribeToLink('project-1', callback);

    expect(callback).not.toHaveBeenCalled();
    await expect(unsubscribe()).resolves.toBe(true);
  });

  describe('openChooser', () => {
    it("opens the Lexicon extension's selector for the project named", async () => {
      mockSendCommand.mockResolvedValue({ success: true });

      await expect(fwLiteLexiconProvider.openChooser?.('project-1')).resolves.toBe(true);
      expect(mockSendCommand).toHaveBeenCalledWith('lexicon.openSelector', 'project-1');
    });

    it('reports a selector that refused to open', async () => {
      mockSendCommand.mockResolvedValue({ success: false, error: 'no such project' });

      await expect(fwLiteLexiconProvider.openChooser?.('project-1')).resolves.toBe(false);
      expect(jest.mocked(logger).warn).toHaveBeenCalledWith(expect.any(String), 'no such project');
    });

    it('reports a Lexicon extension too old to register the command', async () => {
      mockSendCommand.mockRejectedValue(new Error('unknown command'));

      await expect(fwLiteLexiconProvider.openChooser?.('project-1')).resolves.toBe(false);
      expect(jest.mocked(logger).error).toHaveBeenCalled();
    });
  });
});

describe('fwLiteLexiconProvider subscribeToEdits', () => {
  /** A sense of `LEXICON` with id `senseId`. */
  function ref(senseId: string): SenseRef {
    return { authority: FW_LITE_AUTHORITY, projectId: LEXICON, senseId };
  }

  /**
   * Serves senses `s-1` and `s-2` of entry `e-1` and `s-3` of entry `e-2`, and captures the Lexicon
   * extension's change event.
   */
  function serveLexicon() {
    const senses: Record<string, LexiconSense> = {
      's-1': WATER_SENSE,
      's-2': { id: 's-2', entryId: 'e-1', gloss: { en: 'river' } },
      's-3': { id: 's-3', entryId: 'e-2', gloss: { en: 'stone' } },
    };
    serve(
      stubService({
        getSense: jest.fn(async (_lexiconCode: string, id: string) => senses[id]),
      }),
    );
    let handler: ((change: unknown) => void) | undefined;
    const unsubscribe = jest.fn(() => true);
    jest.mocked(papi.network.getNetworkEvent).mockReturnValue((listener) => {
      handler = listener;
      return unsubscribe;
    });
    const send = (payload: unknown) => handler?.(payload);
    return { send, unsubscribe };
  }

  /** A change event for `LEXICON`, with `overrides` replacing any of its fields. */
  function change(overrides: object = {}) {
    return {
      lexiconCode: LEXICON,
      lexiconType: 'Harmony',
      changedEntryIds: [],
      deletedEntryIds: [],
      ...overrides,
    };
  }

  /** A resolver connected to `LEXICON` that has resolved `senseIds`, and the edits it reports. */
  async function watching(...senseIds: string[]) {
    const event = serveLexicon();
    const resolver = fwLiteLexiconProvider.connect(LEXICON);
    await Promise.all(senseIds.map((senseId) => resolver.resolveSense(ref(senseId))));
    const reports: SenseRef[][] = [];
    const unsubscribe = await resolver.subscribeToEdits?.((refs) => reports.push(refs));
    return { ...event, reports, closeWatch: unsubscribe };
  }

  it('reports the resolved senses of a changed entry', async () => {
    const { send, reports } = await watching('s-1', 's-2', 's-3');

    send(change({ changedEntryIds: ['e-1'] }));

    expect(reports).toEqual([[ref('s-1'), ref('s-2')]]);
  });

  it('reports the resolved senses of a deleted entry', async () => {
    const { send, reports } = await watching('s-1', 's-3');

    send(change({ deletedEntryIds: ['e-2'] }));

    expect(reports).toEqual([[ref('s-3')]]);
  });

  it('reports a sense the lexicon lacked on any change to the lexicon', async () => {
    const { send, reports } = await watching('s-1', 'missing');

    send(change({ changedEntryIds: ['e-9'] }));

    expect(reports).toEqual([[ref('missing')]]);
  });

  it('reports nothing for a change to an entry none of whose senses it resolved', async () => {
    const { send, reports } = await watching('s-1');

    send(change({ changedEntryIds: ['e-2'] }));

    expect(reports).toEqual([]);
  });

  it('reports nothing for a change to another lexicon', async () => {
    const { send, reports } = await watching('s-1');

    send(change({ lexiconCode: 'other-lexicon', changedEntryIds: ['e-1'] }));

    expect(reports).toEqual([]);
  });

  it('reads a change that lists no entries as touching none', async () => {
    const { send, reports } = await watching('s-1');

    send({ lexiconCode: LEXICON });

    expect(reports).toEqual([]);
  });

  it('ignores an event with no payload', async () => {
    const { send, reports } = await watching('s-1');

    send(undefined);

    expect(reports).toEqual([]);
  });

  it('reports nothing for a sense it never asked the lexicon for', async () => {
    serveNothing();
    const resolver = fwLiteLexiconProvider.connect(LEXICON);
    await resolver.resolveSense(ref('s-1'));
    const { send } = serveLexicon();
    const reports: SenseRef[][] = [];
    await resolver.subscribeToEdits?.((refs) => reports.push(refs));

    send(change({ changedEntryIds: ['e-1'] }));

    expect(reports).toEqual([]);
  });

  it('stops listening once closed', async () => {
    const { closeWatch, unsubscribe } = await watching('s-1');

    await expect(closeWatch?.()).resolves.toBe(true);

    expect(unsubscribe).toHaveBeenCalled();
  });

  it('watches nothing while connected to no lexicon', async () => {
    const unsubscribe = await fwLiteLexiconProvider.connect().subscribeToEdits?.(() => {});

    await expect(unsubscribe?.()).resolves.toBe(true);
    expect(papi.network.getNetworkEvent).not.toHaveBeenCalled();
  });
});
