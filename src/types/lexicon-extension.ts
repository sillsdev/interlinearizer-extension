/**
 * @file The slice of the Lexicon extension's network service this extension reaches for. Its own
 *   type declarations reach a build only where that extension is installed, which neither CI nor a
 *   fresh clone can assume, so the shapes are restated here.
 *
 *   These are structural, and the Lexicon extension's declarations remain the standard. A shape that
 *   drifts from them shows up as a value that never arrives rather than as a build error, so the
 *   two are changed together.
 */

/** A string value keyed by BCP 47 writing-system tag. */
export type LexiconMultiString = Record<string, string>;

/** One sense of a lexicon entry, narrowed to what a gloss is resolved from. */
export interface LexiconSense {
  id: string;

  /** Names the entry the sense belongs to. */
  entryId: string;

  gloss: LexiconMultiString;
}

/** One lexicon entry, narrowed to what a gloss is resolved from. */
export interface LexiconEntry {
  id: string;

  /** The form the entry is listed under. */
  lexemeForm: LexiconMultiString;

  /** The form the entry is cited under, where the lexicon records one apart from its lexeme form. */
  citationForm?: LexiconMultiString;

  senses: LexiconSense[];
}

/** A new entry, carrying only the fields this extension sets and leaving the rest to the lexicon. */
export interface PartialLexiconEntry {
  lexemeForm?: LexiconMultiString;
  senses?: { gloss?: LexiconMultiString }[];
}

/** Entry fields a {@link LexiconEntryFieldFilter} can search. */
export type LexiconEntryField = 'lexemeForm' | 'citationForm' | 'gloss' | 'definition';

/** How a {@link LexiconEntryFieldFilter}'s text must match a field's value. */
export type LexiconEntryMatch = 'contains' | 'exact' | 'startsWith' | 'endsWith';

/**
 * Matches entries by the text of chosen fields, ignoring case and diacritics as FieldWorks Lite's
 * search does. An entry matches if any of the fields matches in any writing system of the field's
 * kind: vernacular for forms, analysis for gloss and definition. A blank `text` or empty `fields`
 * means no filter.
 */
export interface LexiconEntryFieldFilter {
  readonly text: string;
  readonly fields: readonly LexiconEntryField[];
  /** Defaults to `'contains'`. */
  readonly match?: LexiconEntryMatch;
}

/**
 * Narrows an entry search. An entry must match every criterion given. A query narrowing by none of
 * a surface form, a semantic domain, or a field filter matches nothing rather than everything.
 */
export interface LexiconEntryQuery {
  readonly surfaceForm?: string;
  readonly semanticDomain?: string;
  readonly fieldFilter?: LexiconEntryFieldFilter;
}

/**
 * One writing system of a lexicon, narrowed to what tells a project whether it shares the writing
 * system.
 */
export interface LexiconWritingSystem {
  /** BCP 47 tag of the writing system. */
  wsId: string;

  /** Whether the writing system records speech rather than text. */
  isAudio: boolean;
}

/** A lexicon's writing systems, each list in the lexicon's own order. */
export interface LexiconWritingSystems {
  analysis: LexiconWritingSystem[];
  vernacular: LexiconWritingSystem[];
}

/**
 * Reads and writes one lexicon at a time, named by its FW Lite lexicon code. The service holds no
 * notion of a Paratext project, so which lexicon a project is linked to is recorded outside it -
 * for FieldWorks Lite, in the Lexicon extension's own project setting.
 *
 * Absence resolves and faults reject. A missing lexicon or record both answer `undefined`, so a ref
 * naming a lexicon that has since been deleted misses rather than throwing. A rejection means the
 * answer is unknown: the software is unreachable, or it answered with a fault.
 */
export interface LexiconEntryService {
  /**
   * @returns The matching entries, `undefined` when the lexicon is not there, and empty when it
   *   holds no match.
   */
  getEntries(lexiconCode: string, query: LexiconEntryQuery): Promise<LexiconEntry[] | undefined>;

  /** @returns The entry, or `undefined` when neither it nor its lexicon is there. */
  getEntry(lexiconCode: string, id: string): Promise<LexiconEntry | undefined>;

  /** @returns The sense, or `undefined` when neither it nor its lexicon is there. */
  getSense(lexiconCode: string, id: string): Promise<LexiconSense | undefined>;

  /** @returns The lexicon's writing systems, or `undefined` when the lexicon is not there. */
  getWritingSystems(lexiconCode: string): Promise<LexiconWritingSystems | undefined>;

  /**
   * @returns The created entry, carrying the ids the lexicon minted for it, or `undefined` when the
   *   lexicon is not there.
   * @throws When the lexicon refused the entry, or could not be reached to write it.
   */
  addEntry(lexiconCode: string, entry: PartialLexiconEntry): Promise<LexiconEntry | undefined>;
}
