import type frontendPapi from '@papi/frontend';
import type { logger as frontendLogger } from '@papi/frontend';
import type { MultiString } from 'interlinearizer';
import type {
  LexiconProvider,
  LexiconResolver,
  ResolvedSense,
  SenseCandidate,
  SenseQuery,
} from 'interlinearizer/lexicon';
import type { UnsubscriberAsync } from 'platform-bible-utils';
import type { LexiconEntry, LexiconEntryService, LexiconSense } from '../types/lexicon-extension';
import { FW_LITE_AUTHORITY } from './lexicon-authorities';
import { multiStringTextByLanguage } from './multi-string';
import { foldForSearch } from './search-fold';

/** Id of the Lexicon extension's network service, the only way in to FieldWorks Lite. */
const ENTRY_SERVICE_ID = 'lexicon.entryService';

/**
 * The Lexicon extension's project setting naming the lexicon a project is linked to. That extension
 * owns and writes it.
 */
const LEXICON_CODE_SETTING = 'lexicon.lexiconCode';

/** Answers a watch that can never fire, for a project whose link cannot be read. */
const NO_LINK_UNSUBSCRIBER: UnsubscriberAsync = async () => true;

/**
 * How long to wait for the Lexicon extension's service before FieldWorks Lite counts as absent.
 * Generous, since nothing orders that extension's activation before this one's.
 */
const AVAILABILITY_TIMEOUT_MS = 10_000;

/**
 * Maps a lexicon sense to what the Interlinearizer displays. Only the gloss carries over:
 * FieldWorks Lite holds a definition as rich text and does not label senses, so neither has a plain
 * form to carry over yet.
 *
 * A sense carrying no gloss is glossed with nothing rather than with `undefined` dressed as a
 * `MultiString` (which would render as nothing with no clue why). These records are declared with
 * their glosses, forms, and senses required, but they arrive from another extension over PAPI,
 * which enforces nothing, so every read of one defends itself.
 */
function toResolvedSense(sense: LexiconSense): ResolvedSense {
  return { gloss: sense.gloss ?? {} };
}

/**
 * Builds a test of a form or gloss against the text `query` names, whole or in part as `query`
 * asks. The test ignores case, diacritics, and similar differences of spelling. That way a match
 * the lexicon made on a pointed or accented form survives, rather than being dropped for not being
 * spelled the way it was queried.
 *
 * The test can only narrow what the lexicon matched. It drops a candidate the lexicon matched on a
 * likeness the test does not see. That loss is the price of re-checking results from a lexicon that
 * matches more loosely than asked.
 */
function textMatcher({ text, exact }: SenseQuery): (value: string) => boolean {
  const folded = foldForSearch(text).trim();
  // A stored value can carry surrounding spaces no one sees, which would keep it from ever matching
  // whole.
  return (value) =>
    exact ? foldForSearch(value).trim() === folded : foldForSearch(value).includes(folded);
}

/**
 * `text` without its nonspacing marks.
 *
 * Only nonspacing marks go: a fuller fold would also unify letters FieldWorks Lite keeps apart,
 * such as a final letter shape and its ordinary one, and so miss entries it would have matched.
 */
function withoutDiacritics(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .normalize('NFC');
}

/**
 * The spellings to ask FieldWorks Lite for so that it returns the entries `text` could match,
 * whether written with its marks or with none: `text` without its diacritics, and `text` itself
 * where it carries any.
 *
 * FieldWorks Lite's search index drops Latin accents but keeps the marks of other scripts, such as
 * Hebrew points. In those scripts a query only reaches entries written with the same marks, so a
 * pointed query misses unpointed entries and an unpointed one misses pointed entries. An entry
 * pointed differently from the query is reached by neither.
 */
function searchSpellings(text: string): string[] {
  const bare = withoutDiacritics(text);
  return bare === text.normalize('NFC') ? [bare] : [bare, text];
}

/** `entries` with each entry kept once, where it first appears. */
function uniqueEntries(entries: readonly LexiconEntry[]): LexiconEntry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => !seen.has(entry.id) && !!seen.add(entry.id));
}

/**
 * The affix markers FieldWorks writes by default at either end of a headword, as in `un-` or
 * `-ing`.
 */
const AFFIX_MARKERS = /^[-=~*]+|[-=~*]+$/gu;

/**
 * `form` without the affix markers at its ends. FieldWorks Lite matches a search against headwords,
 * which carry markers. The morpheme forms that an analysis records carry them too. Lexeme and
 * citation forms carry none. Comparing forms without markers keeps `un-` from missing the entry
 * listed under `un`.
 *
 * The markers are FieldWorks' defaults. A lexicon that sets its own markers keeps them, so a form
 * written with those can still miss.
 */
function withoutAffixMarkers(form: string): string {
  return form.trim().replace(AFFIX_MARKERS, '');
}

/**
 * The forms `entry` is listed and cited under in `writingSystem`, or in every writing system when
 * `writingSystem` is absent.
 */
function entryForms(entry: LexiconEntry, writingSystem: string | undefined): string[] {
  return [entry.lexemeForm, entry.citationForm].flatMap((forms) => {
    if (!forms) return [];
    if (writingSystem === undefined) return Object.values(forms);
    const form = forms[writingSystem];
    return form === undefined ? [] : [form];
  });
}

/**
 * The gloss `sense` carries in the language `writingSystem` names, or every gloss it carries when
 * `writingSystem` is absent. The lexicon keys glosses by its own writing systems. A gloss under a
 * broader or narrower tag of the same language therefore stands in.
 */
function senseGlosses(sense: LexiconSense, writingSystem: string | undefined): string[] {
  const glosses = sense.gloss ?? {};
  if (writingSystem === undefined) return Object.values(glosses);
  const gloss = multiStringTextByLanguage(glosses, writingSystem);
  return gloss === '' ? [] : [gloss];
}

/**
 * The form `entry` is shown under in each writing system: its citation form where it has one, else
 * its lexeme form, as FieldWorks shows a headword. `undefined` for an entry carrying neither.
 */
function headword(entry: LexiconEntry): MultiString | undefined {
  const citations = Object.entries(entry.citationForm ?? {}).filter(([, form]) => form.trim());
  const forms = { ...entry.lexemeForm, ...Object.fromEntries(citations) };
  return Object.keys(forms).length > 0 ? forms : undefined;
}

/** Names each of `senses` for linking, alongside the headword of their entry. */
function toCandidates(
  entry: LexiconEntry,
  senses: readonly LexiconSense[],
  lexiconCode: string,
): SenseCandidate[] {
  return senses.map((sense) => ({
    ...toResolvedSense(sense),
    headword: headword(entry),
    entryRef: { authority: FW_LITE_AUTHORITY, projectId: lexiconCode, entryId: entry.id },
    senseRef: { authority: FW_LITE_AUTHORITY, projectId: lexiconCode, senseId: sense.id },
  }));
}

/**
 * The senses of `entry` that `query` matches: every sense of an entry whose form matches, or each
 * sense whose own gloss matches.
 */
function matchingSenses(entry: LexiconEntry, query: SenseQuery): LexiconSense[] {
  const senses = entry.senses ?? [];
  if (query.field === 'form') {
    // A query of markers alone is matched against the forms as written, markers included, rather
    // than stripped to nothing and matching every form.
    const stripped = withoutAffixMarkers(query.text);
    const matches = textMatcher({ ...query, text: stripped || query.text });
    const forms = entryForms(entry, query.writingSystem);
    return (stripped ? forms.map(withoutAffixMarkers) : forms).some(matches) ? senses : [];
  }
  const matches = textMatcher(query);
  return senses.filter((sense) => senseGlosses(sense, query.writingSystem).some(matches));
}

/** The PAPI services the FieldWorks Lite provider reaches the Lexicon extension through. */
export type FwLitePapi = Pick<
  typeof frontendPapi,
  'networkObjectStatus' | 'networkObjects' | 'projectDataProviders' | 'commands'
>;

/** Where the FieldWorks Lite provider reports what goes wrong reaching the Lexicon extension. */
export type FwLiteLogger = Pick<typeof frontendLogger, 'debug' | 'warn' | 'error'>;

/**
 * FieldWorks Lite, reached through the Lexicon extension over `papi`. Each provider finds and
 * caches the entry service on its own.
 */
export function createFwLiteLexiconProvider(
  papi: FwLitePapi,
  logger: FwLiteLogger,
): LexiconProvider {
  /**
   * Cached once found, so the provider pays the wait once rather than once per connection.
   *
   * Dropped when the Lexicon extension disposes it: the proxy is revoked then, so a call on the old
   * one throws rather than missing.
   */
  let entryService: LexiconEntryService | undefined;

  /**
   * The look-up in flight, so a caller arriving during one waits on that rather than on a wait of
   * its own. Nothing is held once it settles: a look-up that found the service leaves it cached,
   * and one that found none is started afresh by the next call.
   */
  let entryServiceLookup: Promise<LexiconEntryService | undefined> | undefined;

  /** Told whether the entry service can be reached, each time it is found or lost. */
  const availabilityListeners = new Set<(available: boolean) => void>();

  /** Caches `service` and tells every availability watch whether a service is now held. */
  function setEntryService(service: LexiconEntryService | undefined): void {
    entryService = service;
    availabilityListeners.forEach((listener) => listener(service !== undefined));
  }

  /** Waits for the entry service to be registered, and caches it until it is disposed. */
  async function lookUpEntryService(): Promise<LexiconEntryService | undefined> {
    try {
      await papi.networkObjectStatus.waitForNetworkObject(
        { id: ENTRY_SERVICE_ID },
        AVAILABILITY_TIMEOUT_MS,
      );
<<<<<<< HEAD
      const entries = uniqueEntries(results.flatMap((result) => result ?? []));
      // The backend matches the text within any form or gloss, in every writing system, and cannot
      // be told otherwise. So the query's field, exactness, and writing system narrow its results
      // here instead.
      const candidates = entries.flatMap((entry) =>
        toCandidates(entry, matchingSenses(entry, query), lexiconCode),
      );
      // Clamped, since a negative end offset would trim candidates off the end rather than cap
      // them: a caller asking for at most -1 gets none, not all but one.
      return query.limit === undefined ? candidates : candidates.slice(0, Math.max(0, query.limit));
    },

    listAnalysisLanguages: async () => {
      if (!lexiconCode) return undefined;
      const writingSystems = await (await getEntryService())?.getWritingSystems(lexiconCode);
      if (!writingSystems) return undefined;
      // No gloss is typed in a writing system that records speech.
      return (writingSystems.analysis ?? [])
        .filter((writingSystem) => !writingSystem.isAudio)
        .map((writingSystem) => writingSystem.wsId);
    },

    createEntry: async (draft) => {
      if (!lexiconCode) throw new Error('No lexicon is connected to create an entry in.');
      const service = await getEntryService();
      if (!service) throw new Error('The lexicon is unreachable, so no entry was created.');

      // One sense always, gloss or none: a created entry is only useful here if a gloss can link to
      // a sense of it.
      const entry = await service.addEntry(lexiconCode, {
        lexemeForm: { [draft.writingSystem]: draft.form },
        senses: [{ gloss: draft.gloss ?? {} }],
=======
      const service = await papi.networkObjects.get<LexiconEntryService>(ENTRY_SERVICE_ID);
      // The proxy is revoked as soon as this returns, so the handler only drops a reference. It
      // clears its own service, not whatever is cached, so a late fire cannot evict a replacement.
      service?.onDidDispose(() => {
        if (entryService === service) setEntryService(undefined);
>>>>>>> 4d0f734e (Build the FW Lite lexicon provider over a given PAPI and logger)
      });
      if (service) setEntryService(service);
    } catch (e) {
      logger.debug('Interlinearizer: the lexicon entry service is unavailable', e);
    }
    return entryService;
  }

  /**
   * Reaches the Lexicon extension's entry service, waiting for it to be registered in case that
   * extension has not finished activating.
   *
   * @returns The service, or `undefined` when nothing registers it in time - the shape of running
   *   without FieldWorks Lite installed.
   */
  async function getEntryService(): Promise<LexiconEntryService | undefined> {
    if (entryService) return entryService;
    entryServiceLookup ??= lookUpEntryService().finally(() => {
      entryServiceLookup = undefined;
    });
    return entryServiceLookup;
  }

  /**
   * Watches whether the entry service can be reached.
   *
   * The first look-up gives up after {@link AVAILABILITY_TIMEOUT_MS}, so FieldWorks Lite reads as
   * absent promptly where it is not installed. After that, the service is looked up again whenever
   * the network announces it. That catches a service that registers late, and one that the Lexicon
   * extension disposes and registers again.
   */
  async function subscribeToAvailability(
    callback: (available: boolean) => void,
  ): Promise<UnsubscriberAsync> {
    let lastReported: boolean | undefined;
    const report = (available: boolean) => {
      if (available === lastReported) return;
      lastReported = available;
      callback(available);
    };
    availabilityListeners.add(report);
    const stopWatchingCreation = papi.networkObjects.onDidCreateNetworkObject(({ id }) => {
      if (id === ENTRY_SERVICE_ID) getEntryService();
    });

    // A service cached before this watch began was never reported to it. Where the look-up has just
    // found the service, this report repeats one already made. The repeat is dropped as unchanged.
    report((await getEntryService()) !== undefined);

    return async () => {
      availabilityListeners.delete(report);
      return stopWatchingCreation();
    };
  }

  /**
   * One connection to one FieldWorks Lite lexicon, or to none.
   *
   * With no lexicon connected the resolver offers no capability, so nothing invites the user to
   * search or add to a lexicon that is not there.
   */
  function createResolver(lexiconCode?: string): LexiconResolver {
    const connected = !!lexiconCode;
    return {
      authorities: [FW_LITE_AUTHORITY],
      capabilities: {
        search: connected,
        create: connected,
        // FW Lite's model, MiniLcm, records neither.
        allomorphs: false,
        msas: false,
      },

      resolveSense: async (ref) => {
        // The connected lexicon is the only one this resolver answers for, so a ref naming another
        // misses whether or not that lexicon exists.
        if (!lexiconCode || ref.projectId !== lexiconCode) return undefined;
        const sense = await (await getEntryService())?.getSense(lexiconCode, ref.senseId);
        return sense ? toResolvedSense(sense) : undefined;
      },

      listEntrySenses: async (ref) => {
        if (!lexiconCode || ref.projectId !== lexiconCode) return undefined;
        const service = await getEntryService();
        const sense = await service?.getSense(lexiconCode, ref.senseId);
        if (!service || !sense) return undefined;
        const entry = await service.getEntry(lexiconCode, sense.entryId);
        return entry ? toCandidates(entry, entry.senses, lexiconCode) : undefined;
      },

      searchSenses: async (query) => {
        if (!lexiconCode) return [];
        const service = await getEntryService();
        if (!service) return [];
        const results = await Promise.all(
          searchSpellings(query.text).map((surfaceForm) =>
            service.getEntries(lexiconCode, { surfaceForm }),
          ),
        );
        const entries = uniqueEntries(results.flatMap((result) => result ?? []));
        // The backend matches the text within any form or gloss, in every writing system, and cannot
        // be told otherwise. So the query's field, exactness, and writing system narrow its results
        // here instead.
        const candidates = entries.flatMap((entry) =>
          toCandidates(entry, matchingSenses(entry, query), lexiconCode),
        );
        // Clamped, because a negative end offset would trim candidates off the end rather than cap
        // them: a caller asking for at most -1 gets none, not all but one.
        return query.limit === undefined
          ? candidates
          : candidates.slice(0, Math.max(0, query.limit));
      },

      createEntry: async (draft) => {
        if (!lexiconCode) throw new Error('No lexicon is connected to create an entry in.');
        const service = await getEntryService();
        if (!service) throw new Error('The lexicon is unreachable, so no entry was created.');

        // One sense always, gloss or none: a created entry is only useful here if a gloss can link to
        // a sense of it.
        const entry = await service.addEntry(lexiconCode, {
          lexemeForm: { [draft.writingSystem]: draft.form },
          senses: [{ gloss: draft.gloss ?? {} }],
        });
        const senseId = entry?.senses?.[0]?.id;
        if (!entry || !senseId) {
          throw new Error('The lexicon reported no entry and sense to link a gloss to.');
        }
        return {
          entryRef: { authority: FW_LITE_AUTHORITY, projectId: lexiconCode, entryId: entry.id },
          senseRef: { authority: FW_LITE_AUTHORITY, projectId: lexiconCode, senseId },
        };
      },
    };
  }

  /**
   * Watches the Lexicon extension's record of which lexicon this project is linked to.
   *
   * Reading that extension's setting rather than keeping a copy is what keeps the two extensions on
   * one lexicon per project: a lexicon chosen in either is the lexicon both use, and clearing it
   * unlinks both.
   */
  async function subscribeToLink(
    projectId: string,
    callback: (lexiconId: string | undefined) => void,
  ): Promise<UnsubscriberAsync> {
    try {
      const projectDataProvider = await papi.projectDataProviders.get('platform.base', projectId);
      return await projectDataProvider.subscribeSetting(LEXICON_CODE_SETTING, (value) => {
        // A `PlatformError` arrives in place of the value where the setting cannot be read. That says
        // nothing about the link, so it is not reported; the last link read stands. An empty string
        // is how a project drops its link.
        if (typeof value !== 'string') return;
        callback(value || undefined);
      });
    } catch (e) {
      // The Lexicon extension contributes this setting, so a project that cannot serve it is a
      // project with no FieldWorks Lite lexicon - the shape of running without that extension. No
      // link is reported, because one may still be recorded where it could not be read.
      logger.debug(`Interlinearizer: no lexicon link for project '${projectId}'`, e);
      return NO_LINK_UNSUBSCRIBER;
    }
  }

  /**
   * Opens the Lexicon extension's own lexicon selector, which is where a FieldWorks Lite lexicon is
   * chosen from those held locally, created blank, or reached by signing into Lexbox.
   *
   * That extension commits the choice to {@link LEXICON_CODE_SETTING}, which the provider's link
   * watch already follows, so nothing here waits for a lexicon to come back.
   */
  async function openChooser(projectId: string): Promise<boolean> {
    try {
      const { success, error } = await papi.commands.sendCommand('lexicon.openSelector', projectId);
      // A refusal for an already-linked project can be a race with our own link watch rather than a
      // failure, so it is a warning.
      if (!success) logger.warn('Interlinearizer: the lexicon chooser did not open', error);
      return success;
    } catch (e) {
      // A Lexicon extension too old to register the command rejects here. Said out loud rather than
      // swallowed: the entry service answered, so the user has every reason to expect a chooser.
      logger.error('Interlinearizer: the lexicon chooser did not open', e);
      return false;
    }
  }

  return {
    authority: FW_LITE_AUTHORITY,
    subscribeToAvailability,
    subscribeToLink,
    connect: createResolver,
    openChooser,
  };
}
