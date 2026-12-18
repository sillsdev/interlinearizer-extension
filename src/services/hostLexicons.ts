import type { LexiconAuthority, SenseRef } from 'interlinearizer';
import type { LexiconProvider, ResolvedSense } from 'interlinearizer/lexicon';
import type { UnsubscriberAsync } from 'platform-bible-utils';
import type { SenseLookup } from './catalogPages';
import { connectLexiconRegistry, type LexiconRegistry } from '../utils/lexicon-resolvers';

/**
 * The lexicon senses the host reads, for each source project, through the lexicons linked to it.
 *
 * Each project's senses are read through the reachable lexicon software, connected to the lexicon
 * that the project is linked to. When software arrives or leaves, every project's senses are
 * dropped and each project is reported. When a project's link changes, that project's senses are
 * dropped and the project is reported. When a lexicon reports an edit to senses that a project has
 * read or is reading, those senses are read again. The project is reported if any of them now reads
 * differently.
 */
export type HostLexicons = Readonly<{
  /**
   * Asks the lexicon for the senses named in `refs` for `projectId` that have not been read,
   * including those whose read failed. A sense already being read is not asked for again; the call
   * waits for that read instead. The first call for a project, or the first after its release,
   * starts watching its link.
   */
  readSenses: (projectId: string, refs: readonly SenseRef[]) => Promise<void>;
  /**
   * The senses read so far for `projectId`, without asking the lexicon for any.
   *
   * @returns `senseOf` reads a sense as it was read, and reads `undefined` for one that the lexicon
   *   lacks or that has not been read. `unread` lists those of `refs` that have not been read.
   */
  heldSenses: (
    projectId: string,
    refs: readonly SenseRef[],
  ) => Readonly<{ senseOf: SenseLookup; unread: SenseRef[] }>;
  /**
   * Drops the senses read for `projectId` and closes the watches of its link and its lexicons, so
   * that the next read starts over. Reports nothing.
   */
  release: (projectId: string) => Promise<void>;
  /** Closes every watch, resolving `false` if any did not close. */
  dispose: UnsubscriberAsync;
}>;

/** What host lexicons read senses through, and what they report to. */
export type HostLexiconsHost = Readonly<{
  /** The lexicon software to read through, in order of preference. */
  providers: readonly LexiconProvider[];
  /** Called with the project whose senses may now read differently. */
  onChange: (projectId: string) => void;
  logger: Readonly<{ debug: (message: string, error: unknown) => void }>;
}>;

/** One key per sense, so refs equal in every field share an answer. */
function senseKey({ authority, projectId, senseId }: SenseRef): string {
  return JSON.stringify([authority, projectId, senseId]);
}

/** What the host holds for one project whose senses it reads. */
type ProjectLexicons = {
  links: Record<LexiconAuthority, string>;
  linkWatches: Map<LexiconProvider, LinkWatch>;
  registry: LexiconRegistry;
  /** The watch of edits to the lexicons `registry` connects, absent until it connects any. */
  editWatch: Promise<UnsubscriberAsync | undefined> | undefined;
  senses: ProjectSenses;
  /** The first read in flight of each sense that `senses` does not hold yet, by key. */
  reading: Map<string, Promise<void>>;
};

/**
 * A watch of a project's link. Each is a distinct object, so a report through a replaced or closed
 * watch can be told apart.
 */
type LinkWatch = { opening: Promise<UnsubscriberAsync | undefined> };

/** The senses read for one project, by key. */
type ProjectSenses = Map<string, ReadSense>;

/** A sense as read. */
type ReadSense = Readonly<{
  sense: ResolvedSense | undefined;
  /** The number of the read, higher for each later read started. */
  turn: number;
}>;

/**
 * A watch's opening, to set aside before subscribing and to settle with `open`. A provider may
 * report while subscribing. A release or disposal that the report prompts must then wait for the
 * watch.
 */
function pendingWatch() {
  let open!: (opening: Promise<UnsubscriberAsync | undefined>) => void;
  const opening = new Promise<UnsubscriberAsync | undefined>((resolve) => {
    open = resolve;
  });
  return { opening, open };
}

/** Whether two reads of a sense say the same. */
function sameSense(a: ResolvedSense | undefined, b: ResolvedSense | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Host lexicons reading through `providers`; nothing is watched until a project's first read. */
export function createHostLexicons({
  providers,
  onChange,
  logger,
}: HostLexiconsHost): HostLexicons {
  const available = new Set<LexiconProvider>();
  const projects = new Map<string, ProjectLexicons>();
  let availabilityWatches: Promise<UnsubscriberAsync | undefined>[] | undefined;
  /**
   * The closes of watches that no project holds any more. A failed close stays in the set, so
   * disposal reports it.
   */
  const retiring = new Set<Promise<boolean>>();
  let disposed = false;
  let turns = 0;

  /**
   * Opens a watch, contributing nothing when it rejects. A watch that opens after disposal is
   * closed at once; its unsubscriber resolves to how that close went.
   */
  async function watch(
    open: () => Promise<UnsubscriberAsync>,
  ): Promise<UnsubscriberAsync | undefined> {
    let unsubscribe: UnsubscriberAsync;
    try {
      unsubscribe = await open();
    } catch (e) {
      logger.debug('Interlinearizer: a lexicon watch did not open', e);
      return undefined;
    }
    if (!disposed) return unsubscribe;
    const closing = close(Promise.resolve(unsubscribe));
    return () => closing;
  }

  /** Closes a watch once it opens; one that never opened counts as closed. */
  async function close(opening: Promise<UnsubscriberAsync | undefined>): Promise<boolean> {
    try {
      const unsubscribe = await opening;
      return unsubscribe ? await unsubscribe() : true;
    } catch (e) {
      logger.debug('Interlinearizer: a lexicon watch did not close', e);
      return false;
    }
  }

  /**
   * Closes a watch that nothing holds any more, resolving whether it closed. Disposal waits for the
   * close and reports its failure.
   */
  async function retire(opening: Promise<UnsubscriberAsync | undefined>): Promise<boolean> {
    const closing = close(opening);
    retiring.add(closing);
    const closed = await closing;
    if (closed) retiring.delete(closing);
    return closed;
  }

  /** The watches a project holds open, its edit watch included. */
  function watchesOf(project: ProjectLexicons): Promise<UnsubscriberAsync | undefined>[] {
    const linkWatches = [...project.linkWatches.values()].map(({ opening }) => opening);
    return project.editWatch ? [...linkWatches, project.editWatch] : linkWatches;
  }

  /**
   * Reads the sense under `key` into `senses` unless a later read of it has been kept. A failed
   * read keeps what was read before.
   *
   * @returns Whether `senses` now reads the sense differently.
   */
  async function readInto(
    registry: LexiconRegistry,
    senses: ProjectSenses,
    key: string,
    ref: SenseRef,
  ): Promise<boolean> {
    turns += 1;
    const turn = turns;
    try {
      const sense = await registry.resolveSense(ref);
      const kept = senses.get(key);
      if (kept && kept.turn > turn) return false;
      senses.set(key, { sense, turn });
      return !sameSense(kept?.sense, sense);
    } catch (e) {
      logger.debug('Interlinearizer: a lexicon sense could not be read', e);
      return false;
    }
  }

  /**
   * Reads again those of `refs` that the project has read or is reading, and reports the project
   * when any now reads differently. A reconnect or release during the read drops what the read
   * finds, unreported.
   */
  async function readEdited(
    projectId: string,
    project: ProjectLexicons,
    refs: readonly SenseRef[],
  ): Promise<void> {
    const { registry, senses, reading } = project;
    const held = new Map<string, SenseRef>();
    refs.forEach((ref) => {
      const key = senseKey(ref);
      // A first read still under way may have read the sense before the edit.
      if (senses.has(key) || reading.has(key)) held.set(key, ref);
    });
    const changes = await Promise.all(
      [...held].map(([key, ref]) => readInto(registry, senses, key, ref)),
    );
    if (!disposed && changes.includes(true) && projects.get(projectId)?.senses === senses)
      onChange(projectId);
  }

  /**
   * Connects the project to the reachable lexicon software and to the project's links, watches
   * those lexicons for edits, drops the senses read for it, and reports the project.
   */
  function reconnect(projectId: string, project: ProjectLexicons): void {
    const reached = providers.filter((provider) => available.has(provider));
    const registry = connectLexiconRegistry(projectId, reached, project.links, new Set());
    project.registry = registry;
    project.senses = new Map();
    project.reading = new Map();
    if (project.editWatch) retire(project.editWatch);
    project.editWatch = watch(() =>
      registry.subscribeToEdits((refs) => {
        // A watch on a registry that was replaced, or on a project released, may still report.
        if (disposed || project.registry !== registry || projects.get(projectId) !== project)
          return;
        readEdited(projectId, project, refs);
      }),
    );
    onChange(projectId);
  }

  function watchLink(projectId: string, project: ProjectLexicons, provider: LexiconProvider) {
    const { opening, open } = pendingWatch();
    const linkWatch: LinkWatch = { opening };
    project.linkWatches.set(provider, linkWatch);
    open(
      watch(() =>
        provider.subscribeToLink(projectId, (lexiconId) => {
          // A watch that a later one replaced, or that was closed, may still report.
          if (disposed || project.linkWatches.get(provider) !== linkWatch) return;
          if (project.links[provider.authority] === lexiconId) return;
          if (lexiconId) project.links[provider.authority] = lexiconId;
          else delete project.links[provider.authority];
          reconnect(projectId, project);
        }),
      ),
    );
  }

  function setAvailable(provider: LexiconProvider, isAvailable: boolean): void {
    if (disposed || available.has(provider) === isAvailable) return;
    if (isAvailable) available.add(provider);
    else available.delete(provider);
    [...projects].forEach(([projectId, project]) => {
      if (isAvailable) watchLink(projectId, project, provider);
      else {
        const linkWatch = project.linkWatches.get(provider);
        project.linkWatches.delete(provider);
        if (linkWatch) retire(linkWatch.opening);
        delete project.links[provider.authority];
      }
      // A link reported while watching it may have released the project.
      if (projects.get(projectId) === project) reconnect(projectId, project);
    });
  }

  function projectFor(projectId: string): ProjectLexicons {
    const kept = projects.get(projectId);
    if (kept) return kept;
    const project: ProjectLexicons = {
      links: {},
      linkWatches: new Map(),
      registry: connectLexiconRegistry(projectId, [], {}, new Set()),
      editWatch: undefined,
      senses: new Map(),
      reading: new Map(),
    };
    projects.set(projectId, project);
    available.forEach((provider) => {
      // A link reported while watching it may have released the project.
      if (projects.get(projectId) === project) watchLink(projectId, project, provider);
    });
    if (!availabilityWatches) {
      const pending = providers.map(() => pendingWatch());
      availabilityWatches = pending.map(({ opening }) => opening);
      providers.forEach((provider, index) =>
        pending[index].open(
          watch(() =>
            provider.subscribeToAvailability((isAvailable) => setAvailable(provider, isAvailable)),
          ),
        ),
      );
    }
    return project;
  }

  return {
    readSenses: async (projectId, refs) => {
      const { registry, senses, reading } = projectFor(projectId);
      const reads = new Map<string, Promise<void>>();
      refs.forEach((ref) => {
        const key = senseKey(ref);
        if (senses.has(key) || reads.has(key)) return;
        // A read that overlaps another of the same sense waits for it rather than asking again.
        let read = reading.get(key);
        if (!read) {
          // A reconnect or release during the read discards what the read finds, along with `senses`.
          read = (async () => {
            await readInto(registry, senses, key, ref);
            reading.delete(key);
          })();
          reading.set(key, read);
        }
        reads.set(key, read);
      });
      await Promise.all(reads.values());
    },

    heldSenses: (projectId, refs) => {
      const senses = projects.get(projectId)?.senses;
      return {
        senseOf: (ref) => senses?.get(senseKey(ref))?.sense,
        unread: refs.filter((ref) => !senses?.has(senseKey(ref))),
      };
    },

    release: async (projectId) => {
      const project = projects.get(projectId);
      if (!project) return;
      projects.delete(projectId);
      const watches = watchesOf(project);
      project.linkWatches.clear();
      project.editWatch = undefined;
      await Promise.all(watches.map(retire));
    },

    dispose: async () => {
      disposed = true;
      const closed = await Promise.all([
        ...(availabilityWatches ?? []).map(close),
        ...[...projects.values()].flatMap(watchesOf).map(close),
        ...retiring,
      ]);
      return closed.every(Boolean);
    },
  };
}
