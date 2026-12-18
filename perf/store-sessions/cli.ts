/* eslint-disable no-console -- a command-line tool reports to its terminal */
import type { Book, DraftProject, InterlinearProject, TokenAnalysisLink } from 'interlinearizer';
import { mkdtempSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { performance } from 'perf_hooks';
import { AnalysisSessions, type SessionHost } from '../../src/services/analysisSessions';
import {
  type CommandSender,
  openHostProject,
  REPOSITORY_COMMAND_PREFIX,
} from '../../src/services/csharpRepository';
import { sessionEditHandlers } from '../../src/services/sessionEditHandlers';
import {
  APPLY_CHUNK_RECORDS,
  copyAnalysisInto,
  copyToStoreProject,
  IncompleteCopyError,
  openStoreProject,
  type SavedProjects,
} from '../../src/services/storeProjects';
import { emptyAnalysis } from '../../src/types/empty-factories';
import type { InterlinearProjectSummary } from '../../src/types/interlinear-project-summary';
import { FakePapi } from '../../src/__tests__/c-sharp-host/fake-papi';
import { loadBooks } from '../books';
import { collectGarbage, summarize } from '../bench/measure';
import { readDraftJson, readManifest } from '../dataset/store';
import { seed } from '../host-seed';
import { provenance, writeResults } from '../results';
import { readCaptureMeta } from '../usj-cache';

const RUNS = Number(process.env.PERF_RUNS ?? 3);
/** Narrows a run to the operations whose keys start with it; opening a session always runs. */
const ONLY = process.env.PERF_ONLY;
/** Whether to time only the moves, skipping the seeded project's session and saves. */
const MOVES_ONLY = process.env.PERF_MOVES_ONLY === 'true';
/** How long PAPI waits on one request before failing it. */
const PAPI_LIMIT_MS = 30_000;
/** The tag that the whole-language move and delete give the analysis. */
const OTHER_LANGUAGE = 'qaa';
const quiet = { error: () => {} };

/** One host command sent, and how long it took. */
type HostRequest = { command: string; ms: number };

/**
 * One operation's runs: each run's total time, and the slowest single host command sent in any of
 * them.
 */
class Series {
  private readonly totals: number[] = [];

  private slowest: HostRequest = { command: '', ms: 0 };

  private mostRequests = 0;

  /** The run that threw, kept apart from the completed runs' totals. */
  private failure?: { ms: number; requests: number; failedCommand: HostRequest | undefined };

  constructor(
    readonly name: string,
    private readonly requests: HostRequest[],
    /**
     * Whether the operation as a whole has no request timeout, so that only a slow request flags
     * it.
     */
    private readonly totalHasNoTimeout = false,
  ) {}

  get ran(): boolean {
    return this.totals.length > 0 || this.failure !== undefined;
  }

  async time(run: () => Promise<unknown>): Promise<void> {
    this.requests.length = 0;
    collectGarbage();
    const started = performance.now();
    try {
      await run();
    } catch (error) {
      this.failure = {
        ms: performance.now() - started,
        requests: this.requests.length,
        failedCommand: this.requests[this.requests.length - 1],
      };
      throw error;
    } finally {
      this.requests.forEach((request) => {
        if (request.ms > this.slowest.ms) this.slowest = request;
      });
    }
    this.totals.push(performance.now() - started);
    this.mostRequests = Math.max(this.mostRequests, this.requests.length);
  }

  report(tier: string) {
    const total = this.totals.length > 0 ? summarize(this.totals) : undefined;
    const over =
      (!this.totalHasNoTimeout && (total?.maxMs ?? 0) > PAPI_LIMIT_MS) ||
      this.slowest.ms > PAPI_LIMIT_MS
        ? '  OVER 30 s'
        : '';
    const completed = total
      ? `median ${total.medianMs} ms, max ${total.maxMs} ms`
      : 'no run completed';
    const failure = this.failure && {
      ms: Math.round(this.failure.ms),
      requests: this.failure.requests,
      failedCommand: this.failure.failedCommand?.command ?? '',
      failedCommandMs: Math.round(this.failure.failedCommand?.ms ?? 0),
    };
    const failed = failure
      ? `; FAILED after ${failure.ms} ms, ${failure.requests} requests, last ${failure.failedCommand} (${failure.failedCommandMs} ms)`
      : '';
    console.log(
      `${tier.padEnd(14)} ${this.name.padEnd(26)} ${completed}; ${this.mostRequests} requests, slowest ${Math.round(this.slowest.ms)} ms (${this.slowest.command})${over}${failed}`,
    );
    return {
      total,
      requests: this.mostRequests,
      slowestRequestMs: Math.round(this.slowest.ms),
      slowestCommand: this.slowest.command,
      failure,
    };
  }
}

/** Whether the run measures the operation under `key`. */
function wants(key: string): boolean {
  return !ONLY || key.startsWith(ONLY);
}

/** How many token links name each analysis. */
function usesByAnalysis(links: readonly TokenAnalysisLink[]): Map<string, number> {
  const uses = new Map<string, number>();
  links.forEach(({ analysisId }) => uses.set(analysisId, (uses.get(analysisId) ?? 0) + 1));
  return uses;
}

/**
 * Times a first open that moves the tier from a saved project to the C# store, and a reopen that
 * finishes a move stopped halfway. Unless {@link MOVES_ONLY} is set, it then seeds the tier into a
 * project on the host and times a session there: its open, edits, deletes, a whole-language move,
 * and a whole-language delete with its undo and redo. Each edit run ends with an untimed undo. A
 * failure partway returns the series measured so far, with the error and the step or request where
 * it struck.
 */
async function measureTier(papi: FakePapi, name: string, books: readonly Book[]) {
  const draft: DraftProject = JSON.parse(readDraftJson(name));
  const { analysis } = draft;
  const [language] = draft.analysisLanguages;
  const sourceProjectId = `perf-${name}`;
  const requests: HostRequest[] = [];
  const send: CommandSender = async (command, args) => {
    const started = performance.now();
    try {
      return await papi.invoke(`command:${command}`, args);
    } finally {
      requests.push({ command, ms: performance.now() - started });
    }
  };
  const now = new Date().toISOString();
  const project: InterlinearProjectSummary = {
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    sourceProjectId,
    analysisLanguages: draft.analysisLanguages,
    name: `perf ${name}`,
  };
  const analysisRecords = Object.values(analysis).reduce((sum, records) => sum + records.length, 0);
  const links =
    analysis.segmentAnalysisLinks.length +
    analysis.tokenAnalysisLinks.length +
    analysis.phraseAnalysisLinks.length;
  let seedMs: number | undefined;

  const bookById = new Map(books.map((b) => [b.bookRef, b]));
  const held = (bookId: string) => bookById.get(bookId);
  /** Sessions over `summary` alone, opening it on the C# store through `openRepository`. */
  const sessionsOn = (
    summary: InterlinearProjectSummary,
    openRepository: SessionHost['openCSharpRepository'],
  ) => {
    const opened = new AnalysisSessions({
      findProject: async () => summary,
      openDraftRepository: () => {
        throw new Error('no drafts here');
      },
      releaseDraftRepository: async () => {},
      openPt9ImportRepository: () => {
        throw new Error('no imports here');
      },
      openCSharpRepository: openRepository,
      releaseCSharpSource: (id) =>
        send(`${REPOSITORY_COMMAND_PREFIX}closeSource`, { sourceProjectId: id }),
      getInterfaceLanguages: async () => ['en'],
      startTextRead: async () => {},
      stopTextRead: async () => {},
      holdTextRead: () => {},
      heldBook: (_s, bookId) => held(bookId),
      getOpenVerseBook: async (_s, bookId) => held(bookId),
      reportChange: () => {},
    });
    opened.setCSharpStore(true);
    return opened;
  };

  const measured: Record<string, Series> = {};
  const series = (key: string, label: string, totalHasNoTimeout = false) => {
    measured[key] = new Series(label, requests, totalHasNoTimeout);
    return measured[key];
  };
  /** The untimed step in progress, if any, for a failure partway to report. */
  let untimedStep: string | undefined;
  const untimed = async (step: string, run: () => Promise<unknown>) => {
    untimedStep = step;
    await run();
    untimedStep = undefined;
  };

  /**
   * Saved projects holding only the project that `summary` describes, with `stored` as its analysis
   * and boundaries until they are emptied.
   */
  const savedHolding = (
    summary: InterlinearProjectSummary,
    stored: Pick<DraftProject, 'analysis' | 'segmentation'>,
  ): SavedProjects => {
    let saved: InterlinearProject | undefined = {
      id: summary.id,
      modelVersion: draft.modelVersion,
      createdAt: now,
      updatedAt: now,
      name: summary.name,
      sourceProjectId: summary.sourceProjectId,
      analysisLanguages: summary.analysisLanguages,
      analysis: stored.analysis,
      ...(stored.segmentation && { segmentation: stored.segmentation }),
    };
    return {
      getProject: async () => saved,
      clearAnalysis: async () => {
        saved = saved && { ...saved, analysis: emptyAnalysis(), segmentation: undefined };
        return saved;
      },
      setAnalysisLanguages: async () => {},
    };
  };

  /**
   * Times a first open that moves the tier from a saved project to the C# store, and a reopen that
   * finishes a move stopped halfway. Each move goes into a source database of its own, so the moves
   * never weigh on the session timings.
   */
  const timeMoves = async (): Promise<void> => {
    if (!['firstOpenMove', 'reopenResumedMove'].some(wants)) return;
    /**
     * The summary of a fresh saved project that holds the tier, and sessions that move that project
     * to the C# store on open. Given `stopHalfway`, the first move throws once half its records
     * have moved.
     */
    const savedTier = (run: string, stopHalfway?: { stopped: boolean }) => {
      const summary: InterlinearProjectSummary = {
        ...project,
        id: crypto.randomUUID(),
        sourceProjectId: `perf-${name}-${run}`,
      };
      const savedProjects = savedHolding(summary, draft);
      const tierSessions = sessionsOn(summary, (s) =>
        openStoreProject(send, savedProjects, s, ({ moved, total }) => {
          if (stopHalfway && !stopHalfway.stopped && moved >= total / 2) {
            stopHalfway.stopped = true;
            throw new Error('move stopped halfway');
          }
        }),
      );
      return { summary, tierSessions };
    };
    const move = series('firstOpenMove', 'first open, moving', true);
    const resume = series('reopenResumedMove', 'reopen, resuming move', true);
    for (let i = 0; i < RUNS; i += 1) {
      const { summary, tierSessions } = savedTier(`move-${i}`);
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await move.time(() => tierSessions.open(summary.sourceProjectId, summary.id));
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await untimed('close sessions', () => tierSessions.closeAll());

      const stop = { stopped: false };
      const halfway = savedTier(`resume-${i}`, stop);
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await untimed('move halfway', () =>
        halfway.tierSessions.open(halfway.summary.sourceProjectId, halfway.summary.id).then(
          () => {
            throw new Error('the move did not stop halfway');
          },
          (error: unknown) => {
            if (!stop.stopped) throw error;
          },
        ),
      );
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await resume.time(() =>
        halfway.tierSessions.open(halfway.summary.sourceProjectId, halfway.summary.id),
      );
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await untimed('close sessions', () => halfway.tierSessions.closeAll());
    }
  };

  const sessions = sessionsOn(project, (summary) => openHostProject(send, summary));
  const edits = sessionEditHandlers({
    sessions,
    logger: quiet,
    getSegmentedBook: async (_s, id) => held(id),
    getVerseBook: async (_s, id) => held(id),
    getProject: async () => undefined,
  });

  const uses = usesByAnalysis(analysis.tokenAnalysisLinks);
  const approved = analysis.tokenAnalysisLinks.filter((l) => l.status === 'approved');
  const byUse = [...new Set(approved.map((l) => l.analysisId))].sort(
    (a, b) => (uses.get(a) ?? 0) - (uses.get(b) ?? 0),
  );
  const typical = byUse[Math.floor(byUse.length / 2)];
  const mostUsed = byUse[byUse.length - 1];
  const glossed = approved.find((l) => l.analysisId === typical);
  const suggested = analysis.tokenAnalysisLinks.find((l) => l.status === 'suggested');
  if (!glossed || !suggested) throw new Error(`${name} has no approved or suggested link`);

  const results = () => ({
    links,
    seedMs,
    typicalUses: uses.get(typical),
    mostUses: uses.get(mostUsed),
    ...Object.fromEntries(
      Object.entries(measured)
        .filter(([, m]) => m.ran)
        .map(([key, m]) => [key, m.report(name)]),
    ),
  });
  /** Times opening a session and each operation on it, in turn. */
  const timeSession = async (): Promise<void> => {
    const open = series('open', 'open');
    const opened: string[] = [];
    for (let i = 0; i < RUNS; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await untimed('close sessions', () => sessions.closeAll());
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await open.time(async () => {
        opened.push((await sessions.open(sourceProjectId, project.id)).sessionId);
      });
    }
    const sessionId = opened[opened.length - 1];

    /**
     * Times `edit` over the runs, with an untimed undo after each so that every run starts on the
     * seeded analysis.
     */
    const timeEdit = async (
      key: string,
      label: string,
      edit: (run: number) => Promise<unknown>,
    ) => {
      if (!wants(key)) return undefined;
      const s = series(key, label);
      for (let i = 0; i < RUNS; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        await s.time(() => edit(i));
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        await untimed(`undo ${label}`, () => sessions.undo(sessionId));
      }
      return s;
    };
    await timeEdit('glossChange', 'gloss change', (run) =>
      edits['interlinearizer.writeGloss']({
        sessionId,
        tokenRef: glossed.token.tokenRef,
        surfaceText: glossed.token.surfaceText,
        value: `perf gloss ${run}`,
      }),
    );
    await timeEdit('approval', 'approval', () =>
      edits['interlinearizer.approveAnalysisForToken']({
        sessionId,
        tokenRef: suggested.token.tokenRef,
        surfaceText: suggested.token.surfaceText,
        analysisId: suggested.analysisId,
      }),
    );
    await timeEdit('deleteTypical', `delete ${uses.get(typical)} links`, () =>
      edits['interlinearizer.deleteAnalyses']({ sessionId, analysisIds: [typical] }),
    );
    await timeEdit('deleteMostUsed', `delete ${uses.get(mostUsed)} links`, () =>
      edits['interlinearizer.deleteAnalyses']({ sessionId, analysisIds: [mostUsed] }),
    );

    await timeEdit('moveLanguageText', `move ${language} text`, () =>
      edits['interlinearizer.changeAnalysisLanguages']({
        sessionId,
        analysisLanguages: [OTHER_LANGUAGE],
        retag: { from: language, to: OTHER_LANGUAGE },
      }),
    );

    const languageKeys = ['deleteLanguageText', 'undoDeleteLanguageText', 'redoDeleteLanguageText'];
    if (!languageKeys.some(wants)) {
      await untimed('close sessions', () => sessions.closeAll());
      return;
    }
    /**
     * Returns a function that times its callback under `key` when `key` is measured, and otherwise
     * runs the callback untimed.
     */
    const step = (key: string, label: string) => {
      const s = wants(key) ? series(key, label) : undefined;
      return (run: () => Promise<unknown>) => (s ? s.time(run) : untimed(label, run));
    };
    const deleteLanguage = step('deleteLanguageText', `delete ${language} text`);
    const undoLanguage = step('undoDeleteLanguageText', `undo delete ${language} text`);
    const redoLanguage = step('redoDeleteLanguageText', `redo delete ${language} text`);
    for (let i = 0; i < RUNS; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await deleteLanguage(() =>
        edits['interlinearizer.changeAnalysisLanguages']({
          sessionId,
          analysisLanguages: [OTHER_LANGUAGE],
          deleteTextOf: language,
        }),
      );
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await undoLanguage(() => sessions.undo(sessionId));
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await redoLanguage(() => sessions.redo(sessionId));
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await untimed(`undo redo of delete ${language} text`, () => sessions.undo(sessionId));
    }
    await untimed('close sessions', () => sessions.closeAll());
  };
  /**
   * Times Save As from the seeded project into a new project, and Save over a project that holds a
   * copy of the tier under other ids. Then fails a Save over partway, checks that the next open of
   * its target succeeds, and times a second Save that resumes the copy.
   */
  const timeSaves = async (): Promise<void> => {
    if (!['saveAsNew', 'saveOver', 'resumedSave'].some(wants)) return;
    const from = await openHostProject(send, project);
    /** A new project over the seeded project's source, saved with no analysis. */
    const newTarget = () => {
      const summary: InterlinearProjectSummary = {
        ...project,
        id: crypto.randomUUID(),
        name: `perf ${name} copy`,
      };
      return { summary, saved: savedHolding(summary, { analysis: emptyAnalysis() }) };
    };
    /** A new project that holds a copy of the tier under random ids. */
    const filledTarget = async () => {
      const target = newTarget();
      await untimed('fill target', async () =>
        copyAnalysisInto(await openHostProject(send, target.summary), draft, () =>
          crypto.randomUUID(),
        ),
      );
      return target;
    };
    const saveAs = series('saveAsNew', 'save as new', true);
    const saveOver = series('saveOver', 'save over a copy', true);
    const resumed = series('resumedSave', 'save again, resuming', true);
    for (let i = 0; i < RUNS; i += 1) {
      if (wants('saveAsNew')) {
        const fresh = newTarget();
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        await saveAs.time(() => copyToStoreProject(send, fresh.saved, from, fresh.summary));
      }
      // Deletes cost time in proportion to the whole store, so a run may skip saving over a copy.
      if (wants('saveOver')) {
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        const filled = await filledTarget();
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        await saveOver.time(() => copyToStoreProject(send, filled.saved, from, filled.summary));
      }
      if (wants('resumedSave')) {
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        const halfway = await filledTarget();
        let applies = 0;
        const stopped = new Error('save stopped halfway');
        /** Fails the copy near its middle apply, after at least one apply of records. */
        const stopping: CommandSender = (command, args) => {
          if (command === `${REPOSITORY_COMMAND_PREFIX}apply`) {
            applies += 1;
            if (applies === 2 + Math.ceil(analysisRecords / APPLY_CHUNK_RECORDS)) throw stopped;
          }
          return send(command, args);
        };
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        await untimed('save halfway', () =>
          copyToStoreProject(stopping, halfway.saved, from, halfway.summary).then(
            () => {
              throw new Error('the save did not stop halfway');
            },
            (error: unknown) => {
              if (!(error instanceof IncompleteCopyError && error.cause === stopped)) throw error;
            },
          ),
        );
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        await untimed('open the target of the failed save', () =>
          openStoreProject(send, halfway.saved, halfway.summary, () => {}),
        );
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        await resumed.time(() => copyToStoreProject(send, halfway.saved, from, halfway.summary));
      }
    }
  };
  try {
    await timeMoves();
    if (MOVES_ONLY) return results();
    const seedStarted = performance.now();
    await untimed('seed', async () => seed(await openHostProject(send, project), draft));
    seedMs = Math.round(performance.now() - seedStarted);
    console.log(`${name} seeded ${links} links in ${seedMs} ms`);
    await timeSession();
    await timeSaves();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const where = untimedStep ? ` (untimed: ${untimedStep})` : '';
    console.log(`${name} failed partway${where}: ${message}`);
    return { ...results(), error: message, untimedStep, lastRequest: requests.at(-1) };
  }
  return results();
}

async function main(): Promise<void> {
  const requested = process.argv.slice(2);
  const names = requested.length > 0 ? requested : ['small', 'medium', 'large'];
  const meta = readCaptureMeta();
  names.forEach((name) => readManifest(name, meta));
  const books = loadBooks(meta, meta.books);
  const tiers: Record<string, unknown> = {};
  // eslint-disable-next-line no-restricted-syntax -- tiers run one at a time so timings don't overlap
  for (const name of names) {
    const dataDirectory = mkdtempSync(path.join(os.tmpdir(), 'i13r-perf-store-'));
    // A tier that fails partway may leave its host gone, so each tier gets a host of its own.
    // eslint-disable-next-line no-await-in-loop -- tiers run one at a time so timings don't overlap
    const papi = await FakePapi.start(dataDirectory);
    try {
      // eslint-disable-next-line no-await-in-loop -- tiers run one at a time so timings don't overlap
      tiers[name] = await measureTier(papi, name, books);
    } finally {
      // eslint-disable-next-line no-await-in-loop -- tiers run one at a time so timings don't overlap
      await papi.stop();
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  }
  const file = await writeResults('store-sessions', {
    ...provenance(meta.coreCommit),
    runs: RUNS,
    movesOnly: MOVES_ONLY,
    papiLimitMs: PAPI_LIMIT_MS,
    tiers,
  });
  console.log(`Wrote ${path.relative(process.cwd(), file)}`);
}

main();
