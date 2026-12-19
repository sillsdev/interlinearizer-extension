import type { Browser, Frame, Page } from '@playwright/test';
import type { DraftProject } from 'interlinearizer';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { readDraftJson, readManifest } from '../../../perf/dataset/store';
import { TIERS, type TierSpec } from '../../../perf/dataset/tiers';
import { provenance, writeResults } from '../../../perf/results';
import { readCaptureMeta } from '../../../perf/usj-cache';
import { addSavedProject, readDraft, writeDraft } from '../../../perf/storage';
import { splitAnalysisByBook } from '../../../src/utils/analysis-book';
import type { TextReadStatus } from '../../../src/types/text-read-status';
import { expect, test } from '../../fixtures/cdp.fixture';
import { waitForAppAndInterlinearizerReady } from '../../fixtures/helpers';
import {
  HOST_SOURCES_DIR,
  launchPackagedApp,
  OZONE_PLATFORM,
  PACKAGED_APP_PATH,
  stopPackagedApp,
  STORAGE_DIR,
} from '../../perf-app';
import { type HostHeap, readHostCpuMs } from './host-inspector';
import {
  clearMeasures,
  closeView,
  connect,
  detailValue,
  HOST_CALLS,
  hostHeap,
  hostPid,
  heapUsed,
  lastFocusWrite,
  type Measure,
  openView,
  PERF_MARKS_KEY,
  Samples,
  scenarioSamples,
  type ScenarioSamples,
  sendCommand,
  setBook,
  setHostPerfMarks,
  sourceProjectId,
  takeHostEntries,
  waitForMark,
  waitForMeasure,
  wireBytes,
} from './view-driver';

const RUNS = Number(process.env.PERF_RUNS ?? 10);

/** Whether sessions open on the C# store, the app's default; `PERF_STORE=off` measures drafts. */
const STORE_ON = process.env.PERF_STORE !== 'off';

/** How long the untimed open that moves a tier's saved project to the C# store may take. */
const MOVE_TIMEOUT_MS = 30 * 60_000;

/**
 * The summary of the saved project that a tier's views open on the C# store; `undefined` on drafts,
 * where a view opens on the source's draft.
 */
let storeProject: unknown;

/** Whether sessions open without reading the whole text, to isolate that read's cost. */
const SKIP_SESSION_READS = process.env.PERF_SKIP_SESSION_READS === 'true';

/** Source project of a real project's stored draft to measure instead of the generated tiers. */
const REAL_SOURCE = process.env.PERF_REAL_SOURCE;

/** The saved interlinear project of `REAL_SOURCE` that Save opens and writes to. */
const REAL_PROJECT = process.env.PERF_REAL_PROJECT;

/** Book the view opens on when measuring `REAL_SOURCE`. */
const REAL_BOOK = process.env.PERF_REAL_BOOK;

/** What a run measures: a generated tier, or a real project's draft already in storage. */
interface Dataset {
  name: string;
  viewBook: string;
  /**
   * Id of the saved project that Save opens.
   *
   * @throws If the dataset is not yet seeded.
   */
  savedProjectId: () => string;
  counts: Record<string, unknown>;
  bytes: { draftJson: number; largestShard: number };
  /** Stores the dataset in the app's storage; absent when storage already holds it. */
  seed?: () => Promise<void>;
}

/** Edits made before reading the heap, enough to fill the undo history. */
const UNDO_FILL_EDITS = 100;

/** Book the book-switch scenario leaves for before returning, short so its load stays cheap. */
const AWAY_BOOK = 'JUD';

/** Names the saved projects a run seeds, so a later run can recognize them. */
const SAVED_PROJECT_NAME = /^Perf [a-z-]+ \d+$/;

/** How long each Scripture save gets to settle before the next step, its re-fetches included. */
const SAVE_SETTLE_MS = 3_000;

/** Tries at picking a menu item before a run gives up on it. */
const MENU_ATTEMPTS = 3;

/** The app a run drives; restarting a packaged app replaces its connection. */
type App = { page: Page; browser?: Browser };

const TOKEN_GLOSS_INPUT = 'input[aria-label^="Gloss for "]:not([aria-label^="Gloss for morpheme"])';

function tokenGlossInputs(frame: Frame) {
  return frame.locator(TOKEN_GLOSS_INPUT);
}

/**
 * Waits for `frame`'s first token gloss input to become editable.
 *
 * @returns When that input was first seen editable, in milliseconds since the epoch.
 */
async function editableAt(frame: Frame, timeout = 60_000): Promise<number> {
  const handle = await frame.waitForFunction(
    (selector) => {
      const input = document.querySelector(selector);
      return (
        input instanceof HTMLInputElement &&
        !input.disabled &&
        !input.readOnly &&
        performance.timeOrigin + performance.now()
      );
    },
    TOKEN_GLOSS_INPUT,
    { polling: 'raf', timeout },
  );
  return Number(await handle.jsonValue());
}

/** Glosses the `index`th visible word and commits it, as a reader moving on with Tab does. */
async function editGloss(frame: Frame, index: number, value: string): Promise<void> {
  const input = tokenGlossInputs(frame).nth(index);
  await input.fill(value);
  await input.press('Tab');
}

/**
 * Milliseconds from the gloss commit timed in `measures` until the view shows both the gloss and
 * the focus move of the Tab that follows the commit. When that Tab moves no word focus, as within
 * the focused phrase or onto a segment's free translation, the time ends with the gloss.
 *
 * @throws If `measures` holds no `gloss-render`, or the Tab ended on a word's gloss with no focus
 *   write.
 */
async function glossSettle(frame: Frame, measures: Measure[]): Promise<number> {
  const render = measures.find(({ name }) => name === 'gloss-render');
  if (!render) throw new Error('No gloss-render measure to settle');
  const write = await lastFocusWrite(frame);
  if (!write) {
    const onWordGloss = await frame.evaluate(
      (selector) => document.activeElement?.matches(selector) ?? false,
      TOKEN_GLOSS_INPUT,
    );
    if (onWordGloss) throw new Error('No focus write to settle');
    return render.duration;
  }
  if (!write.moved) return render.duration;
  const focusAt = await waitForMark(frame, 'focus-render', write.at);
  return Math.max(render.end, focusAt) - (render.end - render.duration);
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });

/**
 * The id of the session that the source's view has open, waiting for the view to open one.
 *
 * @throws If no session opens within the timeout.
 */
async function viewSessionId(page: Page, projectId: string): Promise<string> {
  let sessionId: unknown;
  await expect
    .poll(
      async () => {
        sessionId = await sendCommand(page, 'interlinearizer.sessionIdFor', projectId);
        return typeof sessionId === 'string';
      },
      { timeout: 60_000, intervals: [250] },
    )
    .toBe(true);
  return String(sessionId);
}

/**
 * Reads the whole-text read status of the source's view session, starting the read when it has
 * none, as a feature needing the text does.
 *
 * @returns The status, or `undefined` when the command answers with something other than a string.
 */
async function textReadStatus(page: Page, projectId: string): Promise<TextReadStatus | undefined> {
  const sessionId = await viewSessionId(page, projectId);
  const json = await sendCommand(page, 'interlinearizer.getTextReadStatus', { sessionId });
  return typeof json === 'string' ? JSON.parse(json) : undefined;
}

/** Whether the view session's whole-text read has tried every book, failed ones included. */
async function isTextRead(page: Page, projectId: string): Promise<boolean> {
  const status = await textReadStatus(page, projectId);
  return status !== undefined && status.booksAttempted === status.bookCount;
}

/**
 * Starts the view session's read of the source's whole text, and waits until it has read every
 * book.
 *
 * @throws If any book failed to read, since the read's timing would then leave it out.
 */
async function readWholeText(page: Page, projectId: string): Promise<void> {
  await expect
    .poll(() => isTextRead(page, projectId), { timeout: 300_000, intervals: [250] })
    .toBe(true);
  expect((await textReadStatus(page, projectId))?.failedBookIds).toEqual([]);
}

const isNode = (value: unknown): value is { type?: unknown; content?: unknown } =>
  !!value && typeof value === 'object';

/**
 * Adds `word` to the first text after a verse marker in `content`, in place.
 *
 * @returns Whether it found such text.
 */
function addWordAfterVerse(content: unknown[], word: string, state = { inVerse: false }): boolean {
  return content.some((node, i) => {
    if (typeof node === 'string') {
      if (!state.inVerse || !node.trim()) return false;
      content[i] = `${node} ${word}`;
      return true;
    }
    if (!isNode(node)) return false;
    if (node.type === 'verse') state.inVerse = true;
    return Array.isArray(node.content) && addWordAfterVerse(node.content, word, state);
  });
}

/**
 * A copy of chapter `usj` with `word` added to its first verse's text.
 *
 * @throws If the chapter holds no verse text.
 */
function withWord(usj: unknown, word: string): unknown {
  const copy: unknown = JSON.parse(JSON.stringify(usj));
  if (!isNode(copy) || !Array.isArray(copy.content) || !addWordAfterVerse(copy.content, word))
    throw new Error('The chapter holds no verse text to add a word to');
  return copy;
}

/** Makes the project's text editable; the sample WEB installs read-only. */
async function makeEditable(page: Page, projectId: string): Promise<void> {
  await page.evaluate(async (id) => {
    const base = await window.papi.projectDataProviders.get('platform.base', id);
    await base.setSetting('platform.isEditable', true);
  }, projectId);
}

async function chapterUsj(page: Page, projectId: string, book: string): Promise<unknown> {
  return page.evaluate(
    async ([id, bookCode]) => {
      const pdp = await window.papi.projectDataProviders.get('platformScripture.USJ_Chapter', id);
      return pdp.getChapterUSJ({ book: bookCode, chapterNum: 1, verseNum: 1 });
    },
    [projectId, book] as const,
  );
}

/**
 * Saves `usj` as `book`'s first chapter, as the Scripture editor does.
 *
 * @returns Milliseconds until the save answered.
 */
async function saveChapter(
  page: Page,
  projectId: string,
  book: string,
  usj: unknown,
): Promise<number> {
  return page.evaluate(
    async ([id, bookCode, chapter]) => {
      const pdp = await window.papi.projectDataProviders.get('platformScripture.USJ_Chapter', id);
      const start = performance.now();
      // Resolves false when the text is unchanged; a failed save rejects.
      await pdp.setChapterUSJ({ book: bookCode, chapterNum: 1, verseNum: 1 }, chapter);
      return performance.now() - start;
    },
    [projectId, book, usj] as const,
  );
}

/**
 * Times saves of the first chapter of the view's book, each with a word added and followed at once
 * by a gloss commit. Restores the chapter after each run.
 *
 * Reads the extension host's CPU time over each save's settle period when given `cpuPid`. Each
 * gloss starts with `glossPrefix`, which must differ between calls on the same draft, because a
 * gloss committed unchanged sends no edit.
 */
async function measureScriptureSaves(
  page: Page,
  frame: Frame,
  projectId: string,
  book: string,
  cpuPid: number | undefined,
  glossPrefix: string,
): Promise<Record<string, unknown>> {
  const samples = new Samples();
  const original = await chapterUsj(page, projectId, book);
  try {
    /* eslint-disable no-await-in-loop */
    for (let run = 0; run < RUNS; run += 1) {
      await clearMeasures(frame);
      const cpuBefore = cpuPid === undefined ? 0 : await readHostCpuMs(cpuPid);
      const startedAt = Date.now();
      samples.addValue(
        'scripture-save',
        await saveChapter(page, projectId, book, withWord(original, `perfsave${run}`)),
      );
      await editGloss(frame, run % 10, `${glossPrefix}-${run}`);
      samples.add(await waitForMeasure(frame, 'gloss-render'), ['gloss-render']);
      await sleep(SAVE_SETTLE_MS - (Date.now() - startedAt));
      if (cpuPid !== undefined)
        samples.addValue('save-host-cpu', (await readHostCpuMs(cpuPid)) - cpuBefore);
      await saveChapter(page, projectId, book, original);
      await sleep(SAVE_SETTLE_MS);
    }
    /* eslint-enable no-await-in-loop */
  } finally {
    await saveChapter(page, projectId, book, original);
  }
  return samples.summary();
}

/** The number that `detail` holds under `key`, if any. */
function epochIn(detail: unknown, key: string): number | undefined {
  const value = detailValue(detail, key);
  return typeof value === 'number' ? value : undefined;
}

/**
 * Times one gloss edit per run into `edits`, splitting the command's transport at the host's start
 * and end by the wall clock both processes share. Each gloss starts with `glossPrefix`.
 */
async function measureEdits(
  page: Page,
  frame: Frame,
  glossPrefix: string,
  edits: ScenarioSamples,
): Promise<void> {
  const origin = await frame.evaluate(() => performance.timeOrigin);
  /* eslint-disable no-await-in-loop */
  for (let run = 0; run < RUNS; run += 1) {
    await clearMeasures(frame);
    await takeHostEntries(page);
    await editGloss(frame, run, `${glossPrefix}-${run}`);
    const measures = await waitForMeasure(frame, 'gloss-render');
    edits.webView.add(measures, ['gloss-render', 'edit-command', 'reply-apply']);
    edits.webView.addValue('gloss-settle', await glossSettle(frame, measures));
    const hostEntries = await takeHostEntries(page);
    edits.addHostCall(HOST_CALLS.writeGloss, hostEntries, measures);
    const command = measures.find(({ name }) => name === 'edit-command');
    const hostCall = hostEntries.find(({ name }) => name === HOST_CALLS.writeGloss.command);
    const sentAt = epochIn(command?.detail, 'sentAt');
    const startedAt = epochIn(hostCall?.detail, 'startedAt');
    if (command && hostCall && sentAt !== undefined && startedAt !== undefined) {
      edits.webView.addValue('edit-command:outbound', startedAt - sentAt);
      edits.webView.addValue(
        'edit-command:inbound',
        origin + command.end - (startedAt + hostCall.duration),
      );
    }
  }
  /* eslint-enable no-await-in-loop */
}

/**
 * Starts the view session's read, as a feature needing the whole text would. It times edits
 * committed while the read runs and once it has finished, then Scripture saves with every book
 * watched.
 *
 * With {@link SKIP_SESSION_READS}, the session never reads the text, so nothing waits for the read
 * and edits during it go untimed. Writes its sections into `result`. Leaves no view open.
 */
async function measureAfterRead(
  page: Page,
  projectId: string,
  tier: Dataset,
  cpuPid: number | undefined,
  result: Record<string, unknown>,
): Promise<void> {
  await closeView(page);
  try {
    if (SKIP_SESSION_READS) await sendCommand(page, 'interlinearizer.setSkipSessionReads', true);
    const { frame } = await openView(page, projectId, tier.viewBook, storeProject);
    await editableAt(frame);

    await textReadStatus(page, projectId);
    if (!SKIP_SESSION_READS) {
      // Only edits committed while the read runs are counted, so a quick read yields fewer samples.
      const editsDuringRead = new Samples();
      /* eslint-disable no-await-in-loop */
      for (let run = 0; run < RUNS; run += 1) {
        if (await isTextRead(page, projectId)) break;
        await clearMeasures(frame);
        await editGloss(frame, run, `read-${run}`);
        editsDuringRead.add(await waitForMeasure(frame, 'gloss-render'), ['gloss-render']);
      }
      /* eslint-enable no-await-in-loop */
      result.editDuringRead = editsDuringRead.summary();
      await readWholeText(page, projectId);
    }

    const edits = scenarioSamples();
    await measureEdits(page, frame, 'after-read', edits);
    result.editAfterRead = edits.summary();

    result.scriptureSaveAfterRead = await measureScriptureSaves(
      page,
      frame,
      projectId,
      tier.viewBook,
      cpuPid,
      'read-save',
    );
  } finally {
    try {
      await closeView(page);
    } finally {
      if (SKIP_SESSION_READS) await sendCommand(page, 'interlinearizer.setSkipSessionReads', false);
    }
  }
}

/** Picks `item` from the Project menu, starting over when a re-render closes the menu mid-click. */
async function openProjectMenuItem(
  frame: Frame,
  item: RegExp,
  attemptsLeft = MENU_ATTEMPTS,
): Promise<void> {
  try {
    await frame.locator("button[aria-label='Project']").first().click();
    await frame.getByRole('menuitem', { name: item }).first().click({ timeout: 5_000 });
  } catch (error) {
    if (attemptsLeft <= 1) throw error;
    await frame.page().keyboard.press('Escape');
    await openProjectMenuItem(frame, item, attemptsLeft - 1);
  }
}

/** Turns on timing entries in the WebView and the extension host. */
async function enableMarks(page: Page): Promise<void> {
  await page.evaluate((key) => localStorage.setItem(key, 'true'), PERF_MARKS_KEY);
  await setHostPerfMarks(page, true);
}

/**
 * Restarts the packaged app and points `app` at the new instance, with no view open. Runs
 * `whileStopped` between the old instance exiting and the new one launching, outside the startup
 * time.
 *
 * @returns Milliseconds until the new instance was ready.
 */
async function restart(app: App, whileStopped?: () => Promise<void>): Promise<number> {
  await app.browser?.close();
  await stopPackagedApp();
  await whileStopped?.();
  const startupMs = await launchPackagedApp();
  Object.assign(app, await connect());
  // A view the layout restored would load before a timed open could.
  await closeView(app.page);
  await enableMarks(app.page);
  return startupMs;
}

/**
 * Stores the tier's draft and saved projects straight into the app's extension storage, adding each
 * project's id to `created` as it lands. A running app sees the draft from its next load of it, so
 * no view may be open.
 */
async function seedTier(
  projectId: string,
  tier: TierSpec,
  draftJson: string,
  created: string[],
): Promise<void> {
  const draft: DraftProject = { ...JSON.parse(draftJson), sourceProjectId: projectId };
  await writeDraft(STORAGE_DIR, draft);
  for (let i = 0; i < tier.savedProjects; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    created.push(await addSavedProject(STORAGE_DIR, draft, `Perf ${tier.name} ${i + 1}`));
  }
}

/** A generated tier as a run measures it, seeded into `projectId`'s draft. */
function tierDataset(projectId: string, tier: TierSpec, created: string[]): Dataset {
  const manifest = readManifest(tier.name, readCaptureMeta());
  const draftJson = readDraftJson(tier.name);
  return {
    name: tier.name,
    viewBook: tier.viewBook,
    savedProjectId: () => {
      if (!created[0]) throw new Error(`Tier ${tier.name} has no saved project yet`);
      return created[0];
    },
    counts: manifest.counts,
    bytes: manifest.bytes,
    seed: () => seedTier(projectId, tier, draftJson, created),
  };
}

/**
 * The real project's stored `draft` as a run measures it, with the counts a tier's manifest
 * records, less the text's segments and words.
 *
 * @throws If the source lists no saved project `projectId`.
 */
async function realDataset(
  page: Page,
  draft: DraftProject,
  projectId: string,
  viewBook: string,
): Promise<Dataset> {
  const { sourceProjectId: sourceId } = draft;
  const draftJson = JSON.stringify(draft);
  const { analysis } = draft;
  const json = await sendCommand(page, 'interlinearizer.getProjectsForSource', sourceId);
  const projects: { id: string }[] = typeof json === 'string' ? JSON.parse(json) : [];
  if (!projects.some(({ id }) => id === projectId))
    throw new Error(`${sourceId} lists no saved project ${projectId}`);
  const tokenAnalysisLinks: Record<string, number> = {};
  analysis.tokenAnalysisLinks.forEach(({ status }) => {
    tokenAnalysisLinks[status] = (tokenAnalysisLinks[status] ?? 0) + 1;
  });
  const shardBytes = [...splitAnalysisByBook(analysis).values()].map(
    (shard) => JSON.stringify(shard).length,
  );
  return {
    name: 'real',
    viewBook,
    savedProjectId: () => projectId,
    counts: {
      analysisLanguages: draft.analysisLanguages.length,
      tokenAnalyses: analysis.tokenAnalyses.length,
      tokenAnalysisLinks,
      phraseAnalyses: analysis.phraseAnalyses.length,
      phraseAnalysisLinks: analysis.phraseAnalysisLinks.length,
      segmentAnalyses: analysis.segmentAnalyses.length,
      analyzedBooks: shardBytes.length,
    },
    bytes: { draftJson: Buffer.byteLength(draftJson), largestShard: Math.max(0, ...shardBytes) },
  };
}

/**
 * Restarts the app with the C# host's databases deleted, so that deleting the run's saved projects
 * stays quick: deleting a project's records on the store can outlast PAPI's 30-second limit.
 */
async function restartWithoutHostStore(app: App): Promise<void> {
  await restart(app, async () => fs.rmSync(HOST_SOURCES_DIR, { recursive: true, force: true }));
}

/**
 * The summary of `projectId`'s saved project `savedProjectId`, as the picker opens it.
 *
 * @throws If the source lists no such project.
 */
async function projectSummary(
  page: Page,
  projectId: string,
  savedProjectId: string,
): Promise<unknown> {
  const json = await sendCommand(page, 'interlinearizer.getProjectsForSource', projectId);
  const projects: { id: string }[] = typeof json === 'string' ? JSON.parse(json) : [];
  const project = projects.find(({ id }) => id === savedProjectId);
  if (!project) throw new Error(`${projectId} lists no saved project ${savedProjectId}`);
  return project;
}

/** Deletes saved projects an interrupted run left behind, so the picker lists only this run's. */
async function deleteLeftoverProjects(page: Page, projectId: string): Promise<void> {
  const json = await sendCommand(page, 'interlinearizer.getProjectsForSource', projectId);
  if (typeof json !== 'string') return;
  const projects: { id: string; name?: string }[] = JSON.parse(json);
  await Promise.all(
    projects
      .filter(({ name }) => name && SAVED_PROJECT_NAME.test(name))
      .map(({ id }) => sendCommand(page, 'interlinearizer.deleteProject', id)),
  );
}

/**
 * Opens a fresh view on `book` and adds its load, the host's book, outline and page fetches
 * included, to `open`.
 */
async function measureOpen(
  page: Page,
  projectId: string,
  book: string,
  open: ScenarioSamples,
): Promise<void> {
  await takeHostEntries(page);
  const { frame, openedAt } = await openView(page, projectId, book, storeProject);
  const editable = editableAt(frame);
  const settled = await waitForMeasure(frame, 'book-render', book);
  open.webView.add(settled);
  open.webView.addValue('open-to-editable', (await editable) - openedAt);
  const frameOrigin = await frame.evaluate(() => performance.timeOrigin);
  open.webView.addValue(
    'open-to-interactive',
    frameOrigin + Math.max(...settled.map((m) => m.end)) - openedAt,
  );
  const hostEntries = await takeHostEntries(page);
  open.addHostCall(HOST_CALLS.getBookOutline, hostEntries, settled);
  // The first pages load side by side, so each is sampled without a transport to pair it with.
  hostEntries
    .filter(({ name }) => name === 'getSegments')
    .forEach(({ duration }) => open.host.addValue('page-fetch', duration));
  const tokenizes = hostEntries.filter(({ name }) => name === 'readBook:tokenize').length;
  if (tokenizes !== 1) console.warn(`Opening ${book} tokenized it ${tokenizes} times, not once`);
  await closeView(page);
}

/** The bytes a measure's detail records, when it records any. */
function detailBytes(measures: Measure[], name: string): number | undefined {
  const bytes = detailValue(measures.find((m) => m.name === name)?.detail, 'bytes');
  return typeof bytes === 'number' ? bytes : undefined;
}

/** Fills `result` scenario by scenario, so a failure keeps whatever was already measured. */
async function measureTier(
  app: App,
  projectId: string,
  tier: Dataset,
  result: Record<string, unknown>,
): Promise<void> {
  const wire: Record<string, number> = {};
  Object.assign(result, {
    viewBook: tier.viewBook,
    dataset: { counts: tier.counts, bytes: tier.bytes },
    wireBytes: wire,
  });

  const { seed } = tier;
  await closeView(app.page);
  storeProject = undefined;
  if (STORE_ON) {
    // A packaged app is seeded while stopped.
    if (PACKAGED_APP_PATH) await restart(app, seed);
    else await seed?.();
    storeProject = await projectSummary(app.page, projectId, tier.savedProjectId());
    // The first open moves the saved project to the store, a move that takes minutes on a large tier.
    const { frame } = await openView(app.page, projectId, tier.viewBook, storeProject);
    await editableAt(frame, MOVE_TIMEOUT_MS);
    await closeView(app.page);
  }
  // A packaged app restarts before its first open below, so it is seeded while stopped.
  else if (!PACKAGED_APP_PATH) await seed?.();

  // The first open after each app start.
  if (PACKAGED_APP_PATH) {
    const cold = scenarioSamples();
    /* eslint-disable no-await-in-loop */
    for (let run = 0; run < RUNS; run += 1) {
      cold.webView.addValue(
        'app-startup',
        await restart(app, run === 0 && !STORE_ON ? seed : undefined),
      );
      await measureOpen(app.page, projectId, tier.viewBook, cold);
    }
    /* eslint-enable no-await-in-loop */
    result.cold = cold.summary();
    // The warm scenarios start from a fresh app too, so none inherits the cold runs' heap.
    await restart(app);
  }
  const { page } = app;

  const heapBefore = await heapUsed(page);
  let hostBefore: HostHeap | undefined;
  let hostSkipped: string | undefined;
  try {
    hostBefore = await hostHeap(page);
  } catch (e) {
    hostSkipped = `the extension host's inspector could not force a garbage collection (${e instanceof Error ? e.message : String(e)}).`;
  }
  const webViewMemory: Record<string, number> = { heapBeforeOpenBytes: heapBefore };
  const hostMemory: Record<string, number> = hostBefore
    ? { heapBeforeOpenBytes: hostBefore.heapUsed }
    : {};
  result.memory = { webView: webViewMemory, host: hostMemory, ...(hostSkipped && { hostSkipped }) };
  /** Records both heaps at `point`, against their readings before the view opened. */
  const recordMemory = async (point: string) => {
    webViewMemory[`${point}Bytes`] = (await heapUsed(page)) - heapBefore;
    if (!hostBefore) return;
    const host = await hostHeap(page);
    hostMemory[`${point}Bytes`] = host.heapUsed - hostBefore.heapUsed;
    hostMemory[`${point}ExternalBytes`] = host.external - hostBefore.external;
    hostMemory[`${point}RssBytes`] = host.rss - hostBefore.rss;
  };

  // A freshly opened WebView in an app that is already running.
  const open = scenarioSamples();
  for (let run = 0; run < RUNS; run += 1) {
    // eslint-disable-next-line no-await-in-loop
    await measureOpen(page, projectId, tier.viewBook, open);
  }
  result.open = open.summary();

  // Switching back to the view book in a WebView that already holds the draft.
  const { frame } = await openView(page, projectId, tier.viewBook, storeProject);
  await waitForMeasure(frame, 'book-render', tier.viewBook);
  await recordMemory('viewLoaded');
  const switchBook = new Samples();
  /* eslint-disable no-await-in-loop */
  for (let run = 0; run < RUNS; run += 1) {
    await clearMeasures(frame);
    await setBook(page, AWAY_BOOK);
    await waitForMeasure(frame, 'book-render', AWAY_BOOK);
    await clearMeasures(frame);
    await setBook(page, tier.viewBook);
    switchBook.add(await waitForMeasure(frame, 'book-render', tier.viewBook), ['book-render']);
  }
  /* eslint-enable no-await-in-loop */
  result.switchBook = switchBook.summary();

  // Edits: one gloss committed, with the session reading no text.
  const edits = scenarioSamples();
  await measureEdits(page, frame, 'perf', edits);
  result.edit = edits.summary();

  /* eslint-disable no-await-in-loop */
  for (let i = 0; i < UNDO_FILL_EDITS; i += 1) {
    await clearMeasures(frame);
    await editGloss(frame, i % 20, `undo-${i}`);
    // Each reply renders before the next edit, so the heaps hold no edit in flight.
    await waitForMeasure(frame, 'gloss-render');
  }
  /* eslint-enable no-await-in-loop */
  await clearMeasures(frame);
  await recordMemory('withFullUndoHistory');

  // Picker: listing the source's saved projects.
  const dialog = frame.locator('[data-slot="dialog-content"]');
  const picker = scenarioSamples();
  /* eslint-disable no-await-in-loop */
  for (let run = 0; run < RUNS; run += 1) {
    await clearMeasures(frame);
    await takeHostEntries(page);
    await openProjectMenuItem(frame, /Select interlinear/i);
    const measures = await waitForMeasure(frame, 'projects-fetch');
    picker.webView.add(measures, ['projects-fetch']);
    picker.addHostCall(HOST_CALLS.getProjectsForSource, await takeHostEntries(page), measures);
    await frame.getByRole('button', { name: 'Cancel' }).first().click();
    await expect(dialog).toHaveCount(0);
  }
  /* eslint-enable no-await-in-loop */
  result.picker = picker.summary();
  const projectsJson = await sendCommand(page, 'interlinearizer.getProjectsForSource', projectId);
  if (typeof projectsJson !== 'string')
    throw new Error(`getProjectsForSource returned ${typeof projectsJson}, not a JSON string`);
  wire.projectsForSource = wireBytes(projectsJson);
  await recordMemory('afterPicker');

  // Save: writing the draft's analysis to the project it was opened from. The C# store has no
  // Save, because each edit is stored as it is made.
  if (!STORE_ON) {
    await clearMeasures(frame);
    await openProjectMenuItem(frame, /Select interlinear/i);
    await dialog
      .locator(`li[data-project-id="${tier.savedProjectId()}"] > button:first-child`)
      .click();
    // Replacing an edited draft asks first; an unedited one opens straight away.
    await frame
      .getByTestId('discard-draft-confirm')
      .click({ timeout: 5_000 })
      .catch(() => {});
    await expect(dialog).toHaveCount(0, { timeout: 60_000 });
    // Opening the project reopens the session; a menu opened before the view is editable again is
    // dismissed by it.
    await editableAt(frame);
    const saves = scenarioSamples();
    /* eslint-disable no-await-in-loop */
    for (let run = 0; run < RUNS; run += 1) {
      await clearMeasures(frame);
      await takeHostEntries(page);
      await openProjectMenuItem(frame, /^Save(?! As)/);
      const measures = await waitForMeasure(frame, 'save');
      saves.webView.add(measures, ['save']);
      const bytes = detailBytes(measures, 'save');
      if (bytes !== undefined) saves.webView.addValue('save-bytes', bytes);
      saves.addHostCall(HOST_CALLS.saveDraftToProject, await takeHostEntries(page), measures);
    }
    /* eslint-enable no-await-in-loop */
    result.save = saves.summary();
    await recordMemory('afterSave');
  }

  // Catalog: from opening the panel to its first rows, closing it between runs.
  const catalog = scenarioSamples();
  /* eslint-disable no-await-in-loop */
  for (let run = 0; run < RUNS; run += 1) {
    await clearMeasures(frame);
    await takeHostEntries(page);
    await openProjectMenuItem(frame, /^Analysis catalog/);
    const measures = await waitForMeasure(frame, 'catalog-rows');
    catalog.webView.add(measures, ['catalog-rows', 'catalog-fetch']);
    catalog.addHostCall(HOST_CALLS.getCatalogRows, await takeHostEntries(page), measures);
    await frame.getByTestId('analysis-catalog-close').click();
    await expect(frame.getByTestId('analysis-catalog-panel')).toHaveCount(0);
  }
  /* eslint-enable no-await-in-loop */
  result.catalog = catalog.summary();

  // Concordance: from opening the panel to its first page, in a fresh view each run, because the
  // host keeps the whole-text read until the view closes.
  const concordance = new Samples();
  /* eslint-disable no-await-in-loop */
  for (let run = 0; run < RUNS; run += 1) {
    await closeView(page);
    const { frame: view } = await openView(page, projectId, tier.viewBook, storeProject);
    await waitForMeasure(view, 'book-render', tier.viewBook);
    await clearMeasures(view);
    await openProjectMenuItem(view, /^Concordance/);
    concordance.add(await waitForMeasure(view, 'concordance-entries'), ['concordance-entries']);
  }
  /* eslint-enable no-await-in-loop */
  result.concordance = concordance.summary();

  // Whole-text read in the host, in a fresh view each run, since the host keeps the read until
  // the view closes.
  const textRead = new Samples();
  /* eslint-disable no-await-in-loop */
  for (let run = 0; run < RUNS; run += 1) {
    const isLast = run === RUNS - 1;
    await closeView(page);
    const { frame: view } = await openView(page, projectId, tier.viewBook, storeProject);
    await waitForMeasure(view, 'book-render', tier.viewBook);
    if (isLast) await recordMemory('beforeTextRead');
    await takeHostEntries(page);
    await readWholeText(page, projectId);
    const entries = await takeHostEntries(page);
    entries
      .filter(({ name }) => name === 'readText')
      .forEach(({ duration }) => textRead.addValue('text-read', duration));
    textRead.addValue(
      'text-read-tokenize',
      entries
        .filter(({ name }) => name === 'readText:tokenize')
        .reduce((total, { duration }) => total + duration, 0),
    );
    if (isLast) await recordMemory('afterTextRead');
  }
  /* eslint-enable no-await-in-loop */
  result.textRead = textRead.summary();

  // Scripture saves with no whole-text read running; closing the last view ended it.
  const cpuPid = hostBefore ? await hostPid(page) : undefined;
  await closeView(page);
  const { frame: saveView } = await openView(page, projectId, tier.viewBook, storeProject);
  await waitForMeasure(saveView, 'book-render', tier.viewBook);
  result.scriptureSave = await measureScriptureSaves(
    page,
    saveView,
    projectId,
    tier.viewBook,
    cpuPid,
    'save',
  );

  await measureAfterRead(page, projectId, tier, cpuPid, result);
}

test('measure the app', async ({ mainPage }) => {
  const app: App = { page: mainPage };
  await waitForAppAndInterlinearizerReady(mainPage, { cdp: true });
  if (REAL_SOURCE && !(REAL_PROJECT && REAL_BOOK))
    throw new Error('PERF_REAL_SOURCE needs PERF_REAL_PROJECT and PERF_REAL_BOOK');
  if (STORE_ON && !PACKAGED_APP_PATH)
    throw new Error('PERF_STORE=on needs PERF_APP_PATH: a run restarts the app to clear the store');
  if (REAL_SOURCE && STORE_ON)
    throw new Error('PERF_REAL_SOURCE needs PERF_STORE=off: it measures a stored draft');
  if (REAL_SOURCE && !PACKAGED_APP_PATH)
    throw new Error('PERF_REAL_SOURCE needs PERF_APP_PATH: a dev-core run measures empty storage');
  if (REAL_BOOK === AWAY_BOOK)
    throw new Error(
      `PERF_REAL_BOOK cannot be ${AWAY_BOOK}, the book that the book switch leaves for`,
    );
  const projectId = REAL_SOURCE ?? (await sourceProjectId(mainPage));
  // A run sets the store choice because the app keeps the last run's choice across restarts.
  await sendCommand(mainPage, 'interlinearizer.setCSharpStore', STORE_ON);
  await makeEditable(mainPage, projectId);

  const originalDraft = await readDraft(STORAGE_DIR, projectId);
  const createdProjects: string[] = [];
  const requested = (process.env.PERF_TIERS ?? '').split(',').filter(Boolean);
  // Each dataset is read only when its turn comes, so no two drafts are held at once.
  const datasets: { name: string; read: () => Promise<Dataset> }[] =
    REAL_SOURCE && REAL_PROJECT && REAL_BOOK
      ? [
          {
            name: 'real',
            read: () => realDataset(mainPage, originalDraft, REAL_PROJECT, REAL_BOOK),
          },
        ]
      : TIERS.filter((t) => requested.length === 0 || requested.includes(t.name)).map((t) => ({
          name: t.name,
          read: async () => tierDataset(projectId, t, createdProjects),
        }));
  await closeView(mainPage);
  if (STORE_ON) await restartWithoutHostStore(app);
  // A real project's saved projects are its own, whatever their names.
  if (!REAL_SOURCE) await deleteLeftoverProjects(app.page, projectId);
  await enableMarks(app.page);

  const results: Record<string, Record<string, unknown>> = {};
  try {
    await datasets.reduce(async (previous, tier) => {
      await previous;
      const result: Record<string, unknown> = {};
      results[tier.name] = result;
      try {
        await measureTier(app, projectId, await tier.read(), result);
      } catch (e) {
        result.error = e instanceof Error ? e.message : String(e);
      } finally {
        // Each tier's picker lists only the projects that tier seeded.
        await closeView(app.page);
        if (STORE_ON) await restartWithoutHostStore(app);
        await Promise.all(
          createdProjects
            .splice(0)
            .map((id) => sendCommand(app.page, 'interlinearizer.deleteProject', id)),
        );
      }
      console.log(`${tier.name}: ${JSON.stringify(result, undefined, 2)}`);
    }, Promise.resolve());
  } finally {
    await closeView(app.page);
    await app.page.evaluate((key) => localStorage.removeItem(key), PERF_MARKS_KEY);
    await setHostPerfMarks(app.page, false);
    await writeDraft(STORAGE_DIR, originalDraft);
  }

  const file = await writeResults('app', {
    // Assumes that the packaged app was built from this checkout.
    ...provenance(
      execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: path.resolve(__dirname, '../../../../paranext-core'),
      })
        .toString()
        .trim(),
    ),
    appBuild: app.page.url().startsWith('http://localhost') ? 'dev renderer' : 'packaged',
    ...(PACKAGED_APP_PATH && OZONE_PLATFORM ? { display: OZONE_PLATFORM } : {}),
    extensionBuild:
      process.env.E2E_BUILD_SCRIPT === 'build:production' ? 'production' : 'development',
    runs: RUNS,
    store: STORE_ON ? 'on' : 'off',
    ...(SKIP_SESSION_READS ? { skipSessionReads: true } : {}),
    tiers: results,
  });
  console.log(`Wrote ${path.relative(process.cwd(), file)}`);
  await app.browser?.close();
  const failed = Object.entries(results).filter(([, result]) => 'error' in result);
  if (failed.length > 0)
    throw new Error(failed.map(([name, result]) => `${name}: ${String(result.error)}`).join('\n'));
});
