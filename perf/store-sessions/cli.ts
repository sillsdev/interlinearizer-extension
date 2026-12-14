/* eslint-disable no-console -- a command-line tool reports to its terminal */
import type { Book, DraftProject, TokenAnalysisLink } from 'interlinearizer';
import { mkdtempSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { performance } from 'perf_hooks';
import { AnalysisSessions, type SessionHost } from '../../src/services/analysisSessions';
import { type CommandSender, openHostProject } from '../../src/services/csharpRepository';
import { sessionEditHandlers } from '../../src/services/sessionEditHandlers';
import type { InterlinearProjectSummary } from '../../src/types/interlinear-project-summary';
import { FakePapi } from '../../src/__tests__/c-sharp-host/fake-papi';
import { loadBooks } from '../books';
import { collectGarbage, summarize } from '../bench/measure';
import { readDraftJson, readManifest } from '../dataset/store';
import { seed } from '../host-seed';
import { provenance, writeResults } from '../results';
import { readCaptureMeta } from '../usj-cache';

const RUNS = Number(process.env.PERF_RUNS ?? 3);
/** How long PAPI waits on one request before failing it. */
const PAPI_LIMIT_MS = 30_000;
/** The tag that the whole-language delete moves the analysis to. */
const OTHER_LANGUAGE = 'qaa';
const quiet = { error: () => {} };

/** Durations of the host commands sent since the series' current run began. */
type HostRequest = { command: string; ms: number };

/**
 * One operation's runs: each run's total time, and the slowest single host command sent in any of
 * them.
 */
class Series {
  private readonly totals: number[] = [];

  private slowest: HostRequest = { command: '', ms: 0 };

  private mostRequests = 0;

  constructor(
    readonly name: string,
    private readonly requests: HostRequest[],
  ) {}

  get ran(): boolean {
    return this.totals.length > 0;
  }

  async time(run: () => Promise<unknown>): Promise<void> {
    this.requests.length = 0;
    collectGarbage();
    const started = performance.now();
    await run();
    this.totals.push(performance.now() - started);
    this.mostRequests = Math.max(this.mostRequests, this.requests.length);
    this.requests.forEach((request) => {
      if (request.ms > this.slowest.ms) this.slowest = request;
    });
  }

  report(tier: string) {
    const total = summarize(this.totals);
    const over =
      total.maxMs > PAPI_LIMIT_MS || this.slowest.ms > PAPI_LIMIT_MS ? '  OVER 30 s' : '';
    console.log(
      `${tier.padEnd(14)} ${this.name.padEnd(26)} median ${total.medianMs} ms, max ${total.maxMs} ms; ${this.mostRequests} requests, slowest ${Math.round(this.slowest.ms)} ms (${this.slowest.command})${over}`,
    );
    return {
      total,
      requests: this.mostRequests,
      slowestRequestMs: Math.round(this.slowest.ms),
      slowestCommand: this.slowest.command,
    };
  }
}

/** How many token links name each analysis. */
function usesByAnalysis(links: readonly TokenAnalysisLink[]): Map<string, number> {
  const uses = new Map<string, number>();
  links.forEach(({ analysisId }) => uses.set(analysisId, (uses.get(analysisId) ?? 0) + 1));
  return uses;
}

/**
 * Seeds the tier into a project on the host, opens a session on it on the C# store, and times
 * opening the session, then edits, deletes and a whole-language delete's undo and redo. Each run
 * ends with an untimed undo.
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
  const links =
    analysis.segmentAnalysisLinks.length +
    analysis.tokenAnalysisLinks.length +
    analysis.phraseAnalysisLinks.length;
  const seedStarted = performance.now();
  await seed(await openHostProject(send, project), draft);
  const seedMs = Math.round(performance.now() - seedStarted);
  console.log(`${name} seeded ${links} links in ${seedMs} ms`);

  const bookById = new Map(books.map((b) => [b.bookRef, b]));
  const held = (bookId: string) => bookById.get(bookId);
  const host: SessionHost = {
    findProject: async () => project,
    openDraftRepository: () => {
      throw new Error('no drafts here');
    },
    releaseDraftRepository: async () => {},
    openPt9ImportRepository: () => {
      throw new Error('no imports here');
    },
    openCSharpRepository: (summary) => openHostProject(send, summary),
    getInterfaceLanguages: async () => ['en'],
    startTextRead: async () => {},
    stopTextRead: async () => {},
    holdTextRead: () => {},
    heldBook: (_s, bookId) => held(bookId),
    getOpenVerseBook: async (_s, bookId) => held(bookId),
    reportChange: () => {},
  };
  const sessions = new AnalysisSessions(host);
  sessions.setCSharpStore(true);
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

  const measured: Record<string, Series> = {};
  const series = (key: string, label: string) => {
    measured[key] = new Series(label, requests);
    return measured[key];
  };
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
      await sessions.closeAll();
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await open.time(async () => {
        opened.push((await sessions.open(sourceProjectId, project.id)).sessionId);
      });
    }
    const sessionId = opened[opened.length - 1];

    /** Times `edit` over the runs, undoing each untimed so every run starts on the seeded analysis. */
    const timeEdit = async (
      key: string,
      label: string,
      edit: (run: number) => Promise<unknown>,
    ) => {
      const s = series(key, label);
      for (let i = 0; i < RUNS; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        await s.time(() => edit(i));
        // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
        await sessions.undo(sessionId);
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

    const deleteLanguage = series('deleteLanguageText', `delete ${language} text`);
    const undoLanguage = series('undoDeleteLanguageText', `undo delete ${language} text`);
    const redoLanguage = series('redoDeleteLanguageText', `redo delete ${language} text`);
    for (let i = 0; i < RUNS; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await deleteLanguage.time(() =>
        edits['interlinearizer.changeAnalysisLanguages']({
          sessionId,
          analysisLanguages: [OTHER_LANGUAGE],
          deleteTextOf: language,
        }),
      );
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await undoLanguage.time(() => sessions.undo(sessionId));
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await redoLanguage.time(() => sessions.redo(sessionId));
      // eslint-disable-next-line no-await-in-loop -- runs go one at a time so timings don't overlap
      await sessions.undo(sessionId);
    }
    await sessions.closeAll();
  };
  try {
    await timeSession();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`${name} failed partway: ${message}`);
    return { ...results(), error: message };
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
    papiLimitMs: PAPI_LIMIT_MS,
    tiers,
  });
  console.log(`Wrote ${path.relative(process.cwd(), file)}`);
}

main();
