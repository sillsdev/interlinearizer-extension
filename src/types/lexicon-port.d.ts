/**
 * @file The lexicon port: everything the Interlinearizer asks of a lexicon, stated in the
 *   Interlinearizer's own terms rather than in any one lexicon's model. A lexicon substitutes for
 *   another by implementing {@link LexiconResolver} and nothing more.
 *
 *   A resolver is one connection to one lexicon, and reaching that lexicon is the resolver's own
 *   business. Ordinarily one lexicon is connected, and glossing works with none connected at all.
 */

declare module 'interlinearizer/lexicon' {
  import type { EntryRef, LexiconAuthority, MultiString, SenseRef } from 'interlinearizer';
  import type { UnsubscriberAsync } from 'platform-bible-utils';

  /**
   * What a lexicon holds and permits, split finely enough to gate one affordance at a time. An
   * affordance is a piece of UI the user can act on, such as a lexicon search field or an "add to
   * lexicon" button.
   *
   * Lexicons differ in more than whether one is connected. A lexicon without FieldWorks Lite behind
   * it holds entries and senses but records no allomorphs and no morphosyntactic analyses, and a
   * lexicon connected for reading holds everything and still cannot be added to.
   *
   * A capability the lexicon lacks leaves its affordance unrendered rather than rendered and
   * disabled, so a lexicon that holds none of this looks like no lexicon at all rather than like a
   * broken version of one.
   */
  export interface LexiconCapabilities {
    /** The lexicon can be searched for senses. */
    search: boolean;

    /** Entries can be added to the lexicon. */
    create: boolean;

    /**
     * The lexicon records allomorphs: the surface variants of a lexical form. Gates showing which
     * variant a morpheme was analyzed as.
     */
    allomorphs: boolean;

    /**
     * The lexicon records morphosyntactic analyses: the part of speech, inflection class, and stem
     * features of one (entry, sense, allomorph) usage. Gates showing a morpheme's grammatical
     * detail.
     */
    msas: boolean;
  }

  /** One thing a lexicon can do, named so a single affordance can be gated on it. */
  export type LexiconCapability = keyof LexiconCapabilities;

  /**
   * A sense as the Interlinearizer displays it: enough to render a gloss and to tell one sense of
   * an entry from another, and by design less than a lexicon knows about a sense.
   */
  export interface ResolvedSense {
    /** The lexicon's gloss for this sense, keyed by BCP 47 writing-system tag. */
    gloss: MultiString;

    /** Fuller wording of the sense, where the lexicon carries one beyond the gloss. */
    definition?: MultiString;

    /**
     * The form the sense's entry is shown under, keyed by BCP 47 writing-system tag: its citation
     * form where it has one, else the form it is listed under.
     */
    headword?: MultiString;

    /**
     * Tells this sense from the other senses of its entry, in the lexicon's own numbering. Absent
     * from a lexicon that does not number senses.
     */
    senseLabel?: string;
  }

  /** A sense a search turned up, carrying what an analysis stores to link to it. */
  export interface SenseCandidate extends ResolvedSense {
    /** Names the entry the sense belongs to, for a morpheme to store beside the sense ref. */
    entryRef: EntryRef;

    /** Names the sense within the authority that minted it. */
    senseRef: SenseRef;
  }

  /** What a sense search matches, and where. */
  export interface SenseQuery {
    /** The text to match, ignoring case and diacritics. */
    text: string;

    /**
     * What `text` is matched against. `form` matches the forms an entry is listed or cited under
     * and offers every sense of a matching entry. `gloss` matches each sense's own gloss and offers
     * only the senses that match.
     */
    field: 'form' | 'gloss';

    /** Whether `text` must match a whole form or gloss, rather than any part of one. */
    exact: boolean;

    /**
     * BCP 47 tag of the writing system `text` is written in. When absent, every writing system the
     * lexicon holds that field in is searched.
     */
    writingSystem?: string;

    /** Caps how many candidates come back. When absent, the lexicon sets the count. */
    limit?: number;
  }

  /**
   * A new entry as the Interlinearizer describes one: a form and what it means. This is not an
   * entry editor, and the lexicon fills in whatever else an entry of its own needs.
   */
  export interface EntryDraft {
    /** Surface form the entry is created under. */
    form: string;

    /** BCP 47 tag of the writing system `form` is written in. */
    writingSystem: string;

    /** Gloss for the entry's sense, keyed by BCP 47 analysis-language tag. */
    gloss?: MultiString;
  }

  /** What a lexicon hands back for an entry it created, so an analysis can link to it. */
  export interface CreatedEntry {
    entryRef: EntryRef;

    /** The sense created with the entry, the one a gloss links to. */
    senseRef: SenseRef;
  }

  /**
   * One connection to one lexicon the Interlinearizer can read, search, and write one entry at a
   * time.
   *
   * The Interlinearizer works with no lexicon at all, so every implementation is substitutable, the
   * empty one included. No part of the UI asks which lexicon is connected, only what the connected
   * lexicon can do.
   */
  export interface LexiconResolver {
    /**
     * The id spaces this lexicon mints ids in and answers for, several where one connection fronts
     * more than one store of lexical data.
     *
     * A ref naming an authority that no connected resolver declares is foreign: it is never
     * resolved, never handed to a resolver, and never dropped. A project keeps the refs of whatever
     * lexicon glossed it, so foreign refs are ordinary rather than a fault.
     */
    authorities: readonly LexiconAuthority[];

    /** What this lexicon holds and permits. */
    capabilities: LexiconCapabilities;

    /**
     * Resolves a sense ref one of this lexicon's authorities minted.
     *
     * Whether a lexicon divides into projects is the lexicon's own business, so the ref's project
     * id is validated here and nowhere else: a ref that omits one where projects exist misses, and
     * the project in view is never taken as the one meant. A ref naming a project or a sense the
     * lexicon does not have misses too.
     *
     * @returns The sense, or `undefined` when the lexicon has no such sense or no software is there
     *   to ask.
     * @throws When asking the lexicon's software fails, a lost connection included.
     */
    resolveSense: (ref: SenseRef) => Promise<ResolvedSense | undefined>;

    /**
     * Lists every sense of the entry owning the sense named by `ref`, that sense included. The ref
     * is validated as {@link resolveSense} validates one.
     *
     * @returns The entry's senses, or `undefined` when the lexicon has no such sense or no software
     *   is there to ask.
     * @throws When asking the lexicon's software fails, a lost connection included.
     */
    listEntrySenses: (ref: SenseRef) => Promise<SenseCandidate[] | undefined>;

    /**
     * Finds the senses a query matches. The lexicon decides the order candidates come back in.
     *
     * @returns The candidates, empty when nothing matches.
     * @throws When this lexicon cannot be searched, which its capabilities declare in advance.
     */
    searchSenses: (query: SenseQuery) => Promise<SenseCandidate[]>;

    /**
     * Lists the languages the lexicon glosses senses in, as BCP 47 tags in the lexicon's own order.
     * A project that shares none of them finds no gloss in its own language when it searches or
     * picks a sense.
     *
     * @returns The tags, or `undefined` when no lexicon is connected or no software is there to
     *   ask.
     * @throws When asking the lexicon's software fails, a lost connection included.
     */
    listAnalysisLanguages: () => Promise<string[] | undefined>;

    /**
     * Adds an entry to the lexicon and names it for linking.
     *
     * Creating an entry mints ids, so a lexicon that implements this defines and exports the
     * {@link LexiconAuthority} constant naming its own id space, and stamps it on the refs it
     * returns. A lexicon that mints ids without naming its id space leaves its refs unresolvable by
     * anything, itself included.
     *
     * @throws When this lexicon cannot be written to, which its capabilities declare in advance.
     */
    createEntry: (draft: EntryDraft) => Promise<CreatedEntry>;

    /**
     * Watches this lexicon for edits made anywhere: here, in the lexicon's own software, or by a
     * sync. Reports the refs, among those this resolver has resolved, of the senses that may now
     * resolve differently, a removed sense included.
     *
     * Best effort, so an edit can go unreported. Absent from a lexicon that reports no edits, whose
     * senses then read as they were first resolved.
     */
    subscribeToEdits?: (callback: (refs: SenseRef[]) => void) => Promise<UnsubscriberAsync>;
  }

  /**
   * One lexicon software a project can be linked to, and the way to reach the lexicons it holds.
   *
   * Two lifetimes are kept apart. A provider is _available_ for as long as the software behind it
   * can be reached, which is a fact about the session. It is _connected_ to one lexicon per linked
   * project, which is a fact about a project, so several connections can be live at once.
   */
  export interface LexiconProvider {
    /** The id space the lexicons behind this provider mint ids in and answer for. */
    authority: LexiconAuthority;

    /**
     * Watches whether the software behind this provider can be reached in this session. Reports as
     * soon as it can, and again whenever the answer changes. Software that starts or stops while a
     * project is open is therefore noticed without a reload.
     *
     * Reaching the software may mean waiting for it to start, so the first report comes late rather
     * than wrong. Software that is absent or does not answer in time reports `false`. That is an
     * ordinary configuration rather than a fault: the Interlinearizer glosses with no lexicon at
     * all.
     */
    subscribeToAvailability: (callback: (available: boolean) => void) => Promise<UnsubscriberAsync>;

    /**
     * Watches which of this provider's lexicons a Paratext project is linked to. Reports the
     * lexicon id as soon as it can and again on every change, or `undefined` for a project with no
     * link to this provider, so a project relinked while it is open reconnects without a reload.
     *
     * Where that link is recorded is the provider's business, the same way reaching the lexicon is:
     * the software that owns the link keeps it and the Interlinearizer holds no copy to drift from
     * it. So no one place holds the links, and a project may be linked once per provider.
     *
     * A provider whose link cannot be read (e.g., software absent, or a project it knows nothing
     * about) reports nothing, which reads as no link. That is an ordinary configuration rather than
     * a fault. It does not report `undefined`, since that would say the project is unlinked and
     * offer to link it.
     */
    subscribeToLink: (
      projectId: string,
      callback: (lexiconId: string | undefined) => void,
    ) => Promise<UnsubscriberAsync>;

    /**
     * Connects to one of this provider's lexicons, or to none when called without one.
     *
     * With no lexicon the resolver still declares the authority and holds nothing, so a ref this
     * software minted reads as a miss rather than as foreign while no lexicon is linked.
     *
     * @param lexiconId - Names the lexicon within {@link LexiconProvider.authority}, in the form
     *   {@link LexiconProvider.subscribeToLink} reports it.
     */
    connect: (lexiconId?: string) => LexiconResolver;

    /**
     * Opens this provider's own way of choosing or creating one of its lexicons for a Paratext
     * project, and links the project to what the user settles on.
     *
     * Choosing is the provider's business for the same reason reaching the lexicon and recording
     * the link are: the software that owns the lexicons is the only thing that knows how to sign
     * into them, list them, or make one. So the Interlinearizer offers the way in and shows none of
     * the choosing itself.
     *
     * Absent from a provider that offers no way to choose, which leaves it usable for a project
     * already linked and offers nothing to a project with none.
     *
     * @returns Whether the chooser opened, which is not whether a lexicon was chosen. A chosen
     *   lexicon arrives through {@link LexiconProvider.subscribeToLink} like any other link.
     */
    openChooser?: (projectId: string) => Promise<boolean>;
  }
}
