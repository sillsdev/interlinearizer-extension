import type { LexiconAuthority, SenseRef } from 'interlinearizer';
import type { LexiconProvider, ResolvedSense } from 'interlinearizer/lexicon';
import type { UnsubscriberAsync } from 'platform-bible-utils';
import type { SenseLookup } from './catalogPages';
import { connectLexiconRegistry, type LexiconRegistry } from '../utils/lexicon-resolvers';

/**
 * The lexicon senses the host reads, for each source project, through the lexicons linked to it.
 *
 * Each project's senses are read through the reachable lexicon software, connected to the lexicon
 * that the project is linked to. When software arrives or leaves, or a project's link changes, the
 * senses read for that project are dropped. The project is then reported, so that whatever was
 * ordered by them is ordered again. The lexicon reports no edit to a sense, so a caller asks for
 * the senses to be read again when one may have been edited.
 */
export type HostLexicons = Readonly<{
  /**
   * Reads the senses that `refs` names for `projectId`, asking the lexicon for those not read yet.
   * The first call for a project starts watching its link.
   *
   * @returns Reads the senses read so far. A sense the lexicon lacks, or one that could not be
   *   read, reads as `undefined`.
   */
  readSenses: (projectId: string, refs: readonly SenseRef[]) => Promise<SenseLookup>;
  /**
   * Reads again every sense read for `projectId`, and reports the project when any reads
   * differently. A sense that cannot be read again keeps what was read before.
   */
  refreshSenses: (projectId: string) => Promise<void>;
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
  linkWatches: Map<LexiconProvider, Promise<UnsubscriberAsync | undefined>>;
  registry: LexiconRegistry;
  senses: Map<string, ReadSense>;
};

/** A sense as read, with the ref it was read through. */
type ReadSense = Readonly<{ ref: SenseRef; sense: ResolvedSense | undefined }>;

/** Whether two reads of a sense say the same. */
function sameSense(a: ResolvedSense | undefined, b: ResolvedSense | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Starts reading senses through `providers`; nothing is watched until a project's first read. */
export function createHostLexicons({
  providers,
  onChange,
  logger,
}: HostLexiconsHost): HostLexicons {
  const available = new Set<LexiconProvider>();
  const projects = new Map<string, ProjectLexicons>();
  let availabilityWatches: Promise<UnsubscriberAsync | undefined>[] | undefined;
  let disposed = false;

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
    project.senses = new Map();
    onChange(projectId);
  }

  function watchLink(projectId: string, project: ProjectLexicons, provider: LexiconProvider) {
    project.linkWatches.set(
      provider,
      watch(() =>
        provider.subscribeToLink(projectId, (lexiconId) => {
          if (disposed || !project.linkWatches.has(provider)) return;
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
    projects.forEach((project, projectId) => {
      if (isAvailable) watchLink(projectId, project, provider);
      else {
        const opening = project.linkWatches.get(provider);
        project.linkWatches.delete(provider);
        if (opening) close(opening);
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
      senses: new Map(),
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

  return {
    readSenses: async (projectId, refs) => {
      const project = projectFor(projectId);
      const { registry, senses } = project;
      const unread = new Map(refs.map((ref) => [senseKey(ref), ref]));
      senses.forEach((_, key) => unread.delete(key));
      await Promise.all(
        [...unread].map(async ([key, ref]) => {
          try {
            // A reconnect during the read replaces `senses`, so what this read finds is dropped.
            senses.set(key, { ref, sense: await registry.resolveSense(ref) });
          } catch (e) {
            logger.debug('Interlinearizer: a lexicon sense could not be read', e);
          }
        }),
      );
      return (ref) => project.senses.get(senseKey(ref))?.sense;
    },

    refreshSenses: async (projectId) => {
      const project = projects.get(projectId);
      if (!project) return;
      const { registry, senses } = project;
      let changed = false;
      await Promise.all(
        [...senses].map(async ([key, { ref, sense: before }]) => {
          try {
            const sense = await registry.resolveSense(ref);
            if (sameSense(before, sense)) return;
            senses.set(key, { ref, sense });
            changed = true;
          } catch (e) {
            logger.debug('Interlinearizer: a lexicon sense could not be read', e);
          }
        }),
      );
      if (changed) onChange(projectId);
    },

    dispose: async () => {
      disposed = true;
      await Promise.all([
        ...(availabilityWatches ?? []).map(close),
        ...[...projects.values()].flatMap((project) =>
          [...project.linkWatches.values()].map(close),
        ),
      ]);
      return true;
    },
  };
}
