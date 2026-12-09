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
 * dropped and the project is reported. The lexicon reports no edit to a sense, so a caller asks for
 * the senses to be read again when one may have been edited.
 */
export type HostLexicons = Readonly<{
  /**
   * Asks the lexicon for the senses named in `refs` for `projectId` that have not been read,
   * including those whose read failed. The first call for a project, or the first after its
   * release, starts watching its link.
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
   * Reads again every sense read for `projectId`, and every one whose read failed, and reports the
   * project when any reads differently. A sense that cannot be read again keeps what was read
   * before. A reply is ignored once a reply to a later read has been kept. A release or reconnect
   * during the refresh drops what the refresh reads, unreported.
   */
  refreshSenses: (projectId: string) => Promise<void>;
  /**
   * Drops the senses read for `projectId` and closes the watches of its link, so that the next read
   * starts over. Reports nothing.
   */
  release: (projectId: string) => Promise<void>;
  /** Closes every watch. */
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
  senses: ProjectSenses;
};

/**
 * A watch of a project's link. Each is a distinct object, so a report through a replaced or closed
 * watch can be told apart.
 */
type LinkWatch = { opening: Promise<UnsubscriberAsync | undefined> };

/** The senses read for one project, by key. */
type ProjectSenses = Readonly<{
  read: Map<string, ReadSense>;
  /** The refs whose every read so far has failed. */
  failed: Map<string, SenseRef>;
}>;

/** A sense as read, with the ref it was read through. */
type ReadSense = Readonly<{
  ref: SenseRef;
  sense: ResolvedSense | undefined;
  /** The number of the read, higher for each later read started. */
  turn: number;
}>;

function noSenses(): ProjectSenses {
  return { read: new Map(), failed: new Map() };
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
  let disposed = false;
  let turns = 0;

  /** Opens a watch, contributing nothing when it rejects or opens after disposal. */
  async function watch(
    open: () => Promise<UnsubscriberAsync>,
  ): Promise<UnsubscriberAsync | undefined> {
    try {
      const unsubscribe = await open();
      if (!disposed) return unsubscribe;
      await unsubscribe();
    } catch (e) {
      logger.debug('Interlinearizer: a lexicon watch did not open', e);
    }
    return undefined;
  }

  async function close(opening: Promise<UnsubscriberAsync | undefined>): Promise<void> {
    try {
      await (
        await opening
      )?.();
    } catch (e) {
      logger.debug('Interlinearizer: a lexicon watch did not close', e);
    }
  }

  /**
   * Connects the project to the reachable lexicon software and to the project's links, drops the
   * senses read for it, and reports the project.
   */
  function reconnect(projectId: string, project: ProjectLexicons): void {
    const reached = providers.filter((provider) => available.has(provider));
    project.registry = connectLexiconRegistry(projectId, reached, project.links, new Set());
    project.senses = noSenses();
    onChange(projectId);
  }

  function watchLink(projectId: string, project: ProjectLexicons, provider: LexiconProvider) {
    // The watch is set before subscribing, because a provider may report while subscribing.
    const linkWatch: LinkWatch = { opening: Promise.resolve(undefined) };
    project.linkWatches.set(provider, linkWatch);
    linkWatch.opening = watch(() =>
      provider.subscribeToLink(projectId, (lexiconId) => {
        // A watch that a later one replaced, or that was closed, may still report.
        if (disposed || project.linkWatches.get(provider) !== linkWatch) return;
        if (project.links[provider.authority] === lexiconId) return;
        if (lexiconId) project.links[provider.authority] = lexiconId;
        else delete project.links[provider.authority];
        reconnect(projectId, project);
      }),
    );
  }

  function setAvailable(provider: LexiconProvider, isAvailable: boolean): void {
    if (disposed || available.has(provider) === isAvailable) return;
    if (isAvailable) available.add(provider);
    else available.delete(provider);
    projects.forEach((project, projectId) => {
      if (isAvailable) watchLink(projectId, project, provider);
      else {
        const linkWatch = project.linkWatches.get(provider);
        project.linkWatches.delete(provider);
        if (linkWatch) close(linkWatch.opening);
        delete project.links[provider.authority];
      }
      reconnect(projectId, project);
    });
  }

  function projectFor(projectId: string): ProjectLexicons {
    const kept = projects.get(projectId);
    if (kept) return kept;
    const project: ProjectLexicons = {
      links: {},
      linkWatches: new Map(),
      registry: connectLexiconRegistry(projectId, [], {}, new Set()),
      senses: noSenses(),
    };
    projects.set(projectId, project);
    available.forEach((provider) => watchLink(projectId, project, provider));
    availabilityWatches ??= providers.map((provider) =>
      watch(() =>
        provider.subscribeToAvailability((isAvailable) => setAvailable(provider, isAvailable)),
      ),
    );
    return project;
  }

  /**
   * Reads the sense under `key` into `senses` unless a later read of it has been kept. A failed
   * read keeps what was read before. When nothing was read before, the failure is noted, so that a
   * refresh tries the sense again.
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
      const kept = senses.read.get(key);
      if (kept && kept.turn > turn) return false;
      senses.read.set(key, { ref, sense, turn });
      senses.failed.delete(key);
      return !sameSense(kept?.sense, sense);
    } catch (e) {
      logger.debug('Interlinearizer: a lexicon sense could not be read', e);
      if (!senses.read.has(key)) senses.failed.set(key, ref);
      return false;
    }
  }

  return {
    readSenses: async (projectId, refs) => {
      const { registry, senses } = projectFor(projectId);
      const unread = new Map<string, SenseRef>();
      refs.forEach((ref) => {
        const key = senseKey(ref);
        if (!senses.read.has(key)) unread.set(key, ref);
      });
      // A reconnect or release during the read discards `senses`, so what this read finds is dropped.
      await Promise.all([...unread].map(([key, ref]) => readInto(registry, senses, key, ref)));
    },

    heldSenses: (projectId, refs) => {
      const read = projects.get(projectId)?.senses.read;
      return {
        senseOf: (ref) => read?.get(senseKey(ref))?.sense,
        unread: refs.filter((ref) => !read?.has(senseKey(ref))),
      };
    },

    refreshSenses: async (projectId) => {
      const project = projects.get(projectId);
      if (!project) return;
      const { registry, senses } = project;
      const refs: [string, SenseRef][] = [
        ...[...senses.read].map(([key, { ref }]): [string, SenseRef] => [key, ref]),
        ...senses.failed,
      ];
      const changes = await Promise.all(
        refs.map(([key, ref]) => readInto(registry, senses, key, ref)),
      );
      if (changes.includes(true) && projects.get(projectId)?.senses === senses) onChange(projectId);
    },

    release: async (projectId) => {
      const project = projects.get(projectId);
      if (!project) return;
      projects.delete(projectId);
      const linkWatches = [...project.linkWatches.values()];
      project.linkWatches.clear();
      await Promise.all(linkWatches.map(({ opening }) => close(opening)));
    },

    dispose: async () => {
      disposed = true;
      await Promise.all([
        ...(availabilityWatches ?? []).map(close),
        ...[...projects.values()].flatMap((project) =>
          [...project.linkWatches.values()].map(({ opening }) => close(opening)),
        ),
      ]);
      return true;
    },
  };
}
