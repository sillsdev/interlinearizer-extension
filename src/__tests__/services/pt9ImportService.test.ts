/// <reference types="jest" />

import * as fs from 'node:fs';
import * as path from 'node:path';

import papiBackendMock from '@papi/backend';
import type {
  Pt9InterlinearFileInfo,
  Pt9InterlinearProjectData,
  Pt9InterlinearProjectManifest,
} from 'platform-scripture';
import { hasNoInterlinearizerState, importPt9Project } from '../../services/pt9ImportService';
import { resetQueuesForTesting } from '../../services/projectStorage';
import {
  createTestActivationContext,
  enoentError,
  makeStubProject,
  storedSummaries,
} from '../test-helpers';

/**
 * The backend-mock jest fns this suite drives: the PAPI boundary (project data providers,
 * localization, storage) around the real converter and storage module.
 */
interface BackendMock {
  __mockProjectDataProvidersGet: jest.Mock;
  __mockGetMetadataForAllProjects: jest.Mock;
  __mockGetLocalizedString: jest.Mock;
  __mockReadUserData: jest.Mock;
  __mockWriteUserData: jest.Mock;
  __mockDeleteUserData: jest.Mock;
  __mockLogger: { debug: jest.Mock; error: jest.Mock; info: jest.Mock; warn: jest.Mock };
}

function isBackendMock(m: unknown): m is BackendMock {
  return (
    !!m &&
    typeof m === 'object' &&
    '__mockProjectDataProvidersGet' in m &&
    '__mockGetMetadataForAllProjects' in m &&
    '__mockGetLocalizedString' in m &&
    '__mockReadUserData' in m &&
    '__mockWriteUserData' in m
  );
}

if (!isBackendMock(papiBackendMock)) throw new Error('Expected mocked @papi/backend');
const {
  __mockProjectDataProvidersGet,
  __mockGetMetadataForAllProjects,
  __mockGetLocalizedString,
  __mockReadUserData,
  __mockWriteUserData,
  __mockDeleteUserData,
  __mockLogger,
} = papiBackendMock;

const token = createTestActivationContext().executionToken;

const IMPORT_TIME = '2026-08-21T15:00:00.000Z';

/** Reads the coherent PT9 project payload fixture the converter tests are built on. */
function readFixtureData(): Pt9InterlinearProjectData {
  return JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '..', '..', '..', 'test-data', 'Pt9InterlinearProjectData.json'),
      'utf-8',
    ),
  );
}

/** The ceiling the fake projectInterface reports; the platform's real value is its own concern. */
const PT9_MAX_READ_BYTES = 52_428_800;

/** The change tokens the projectInterface serves for the fixture set, by path. */
const FIXTURE_HASHES: Record<string, string> = {
  'Interlinear_en/Interlinear_en_MAT.xml': 'hash-interlinear',
  'Lexicon.xml': 'hash-lexicon',
  'WordAnalyses.xml': 'hash-word-analyses',
};

/**
 * Builds a probe response from a path-to-hash map. Every file is small enough to retrieve unless
 * `overrides` says otherwise, which is the normal case a test should not have to spell out.
 */
function manifestOf(
  hashes: Record<string, string>,
  overrides: Record<string, Partial<Pt9InterlinearFileInfo>> = {},
): Pt9InterlinearProjectManifest {
  return {
    maxReadBytes: PT9_MAX_READ_BYTES,
    files: Object.fromEntries(
      Object.entries(hashes).map(([filePath, hash]) => [
        filePath,
        { hash, sizeBytes: 1024, ...overrides[filePath] },
      ]),
    ),
  };
}

/** The manifest the projectInterface serves for the fixture set. */
const FIXTURE_MANIFEST: Pt9InterlinearProjectManifest = manifestOf(FIXTURE_HASHES);

/** A USJ book whose verse texts match what the fixture interlinear data anchors against. */
const MAT_USJ = {
  content: [
    { type: 'book', code: 'MAT', content: [] },
    { type: 'chapter', number: '1', sid: 'MAT 1' },
    {
      type: 'para',
      marker: 'p',
      content: [
        { type: 'verse', sid: 'MAT 1:1', number: '1' },
        'hello aokaybe abe abc this is a footnote with a note تمان oj',
        { type: 'verse', sid: 'MAT 1:2', number: '2' },
        'oooo dearly',
        { type: 'verse', sid: 'MAT 1:9', number: '9' },
        'hello',
      ],
    },
  ],
};

/**
 * Serves the fixture the way the projectInterface serves a project: a read carries only the files
 * its selector names, while the settings-derived parts repeat on every response. Without this the
 * fake would answer every per-file read with the whole project, and an import that reads file by
 * file would silently count each book once per manifest entry.
 */
function selectFromFixture(
  whole: Pt9InterlinearProjectData,
  paths: string[] | undefined,
): Pt9InterlinearProjectData {
  if (paths === undefined) return whole;
  const selected = new Set(paths);
  return {
    setups: whole.setups,
    hasAssociatedLexicalProject: whole.hasAssociatedLexicalProject,
    books: whole.books.filter((book) => selected.has(book.filePath)),
    lexicon: selected.has('Lexicon.xml') ? whole.lexicon : undefined,
    wordAnalyses: selected.has('WordAnalyses.xml') ? whole.wordAnalyses : [],
  };
}

/** `platformScripture.booksPresent` flags marking only MAT, book 40, present. */
const MAT_PRESENT = `${'0'.repeat(39)}1`;

/** Serves fake PDPs for the three projectInterfaces the service consumes. */
function mockPdps({
  manifest = FIXTURE_MANIFEST,
  data = (selector?: { paths?: string[] }) =>
    Promise.resolve(selectFromFixture(readFixtureData(), selector?.paths)),
  usj = MAT_USJ,
  usjFailure,
  booksPresent = MAT_PRESENT,
  languageTag = 'en',
  shortName = async () => 'SRC',
}: {
  /** A manifest, or one from a platform that does not report a usable ceiling. */
  manifest?:
    | Pt9InterlinearProjectManifest
    | { maxReadBytes?: number; files: Pt9InterlinearProjectManifest['files'] };
  /** Produces the parsed payload; reject to simulate a platform-side read or parse failure. */
  data?: (selector?: { paths?: string[] }) => Promise<Pt9InterlinearProjectData>;
  usj?: unknown;
  /** An error that every book's USJ read rejects with, overriding `usj`. */
  usjFailure?: unknown;
  /** The source project's `platformScripture.booksPresent` flags. */
  booksPresent?: string;
  languageTag?: unknown;
  /** The source project's `platform.name`; reject to simulate an unreadable setting. */
  shortName?: () => Promise<string>;
} = {}): void {
  __mockProjectDataProvidersGet.mockImplementation((projectInterface: unknown) => {
    if (projectInterface === 'platformScripture.Pt9Interlinear')
      return Promise.resolve({
        getPt9InterlinearManifest: jest.fn().mockResolvedValue(manifest),
        getPt9InterlinearData: jest.fn().mockImplementation(data),
      });
    if (projectInterface === 'platformScripture.USJ_Book')
      return Promise.resolve({
        getBookUSJ: usjFailure
          ? jest.fn().mockRejectedValue(usjFailure)
          : jest.fn().mockResolvedValue(usj),
      });
    return Promise.resolve({
      getSetting: jest.fn((key: string) => {
        if (key === 'platform.name') return shortName();
        if (key === 'platformScripture.booksPresent') return Promise.resolve(booksPresent);
        return Promise.resolve(languageTag);
      }),
    });
  });
}

/** The localized values the import resolves and stamps. */
const LOCALIZED: Record<string, string> = {
  '%interlinearizer_pt9Import_name%': 'Paratext 9 Interlinear: {projectName}',
  '%interlinearizer_pt9Import_description%': 'Imported from Paratext 9 ({projectName}).',
};

/** The project record JSON written under a `project:` key, parsed; throws when none was written. */
function writtenProject(): ReturnType<typeof makeStubProject> {
  const call = __mockWriteUserData.mock.calls.find(
    (c: unknown[]) => typeof c[1] === 'string' && c[1].startsWith('project:'),
  );
  if (!call || typeof call[2] !== 'string') throw new Error('Expected a project write');
  return JSON.parse(call[2]);
}

describe('importPt9Project', () => {
  beforeEach(() => {
    resetQueuesForTesting();
    __mockReadUserData.mockRejectedValue(enoentError());
    __mockWriteUserData.mockResolvedValue(undefined);
    __mockDeleteUserData.mockResolvedValue(undefined);
    __mockGetLocalizedString.mockImplementation(({ localizeKey }: { localizeKey: string }) =>
      Promise.resolve(LOCALIZED[localizeKey] ?? localizeKey),
    );
    mockPdps();
    __mockGetMetadataForAllProjects.mockResolvedValue([]);
    jest.useFakeTimers().setSystemTime(new Date(IMPORT_TIME));
    jest.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-0000-0000-000000000001');
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('imports the fixture set end to end and persists the frozen project', async () => {
    const result = await importPt9Project(token, 'src-project');

    expect(result.outcome).toBe('imported');
    expect(result.projectId).toBe('00000000-0000-0000-0000-000000000001');
    const [language] = result.report?.languages ?? [];
    expect(language.tag).toBe('en');
    expect(language.books[0]).toMatchObject({
      bookId: 'MAT',
      bookFound: true,
      versesTotal: 36,
      clustersConverted: 20,
    });

    const project = writtenProject();
    expect(project).toMatchObject({
      name: 'Paratext 9 Interlinear: SRC',
      description: 'Imported from Paratext 9 (SRC).',
      sourceProjectId: 'src-project',
      analysisLanguages: ['en'],
      pt9Import: {
        importedAt: IMPORT_TIME,
        fileHashes: {
          'Interlinear_en/Interlinear_en_MAT.xml': 'hash-interlinear',
          'Lexicon.xml': 'hash-lexicon',
          'WordAnalyses.xml': 'hash-word-analyses',
        },
      },
    });
    expect(project.analysis.tokenAnalyses).toHaveLength(17);
  });

  it("names each setup's model text, paired with the PT10 project that has its id", async () => {
    // The fixture's fr setup names its model by id 1234567890abcdef; PT10 writes ids upper-cased.
    const modelProjectId = '1234567890abcdef'.toUpperCase();
    __mockGetMetadataForAllProjects.mockResolvedValue([{ id: modelProjectId }]);

    const result = await importPt9Project(token, 'src-project');

    expect(result.report?.setupTexts).toEqual([
      { languageId: 'en' },
      {
        languageId: 'fr',
        modelText: { name: 'MDL', projectId: modelProjectId, isResource: false },
      },
    ]);
  });

  it('names the import after the project id when the short name cannot be read', async () => {
    mockPdps({ shortName: () => Promise.reject(new Error('no setting')) });

    await importPt9Project(token, 'src-project');

    expect(writtenProject()).toMatchObject({
      name: 'Paratext 9 Interlinear: src-project',
      description: 'Imported from Paratext 9 (src-project).',
    });
  });

  it.each(['', '  '])(
    'names the import after the project id when the short name is %j',
    async (shortName) => {
      mockPdps({ shortName: async () => shortName });

      await importPt9Project(token, 'src-project');

      expect(writtenProject()).toMatchObject({ name: 'Paratext 9 Interlinear: src-project' });
    },
  );

  it('replaces the existing import on sync, keeping its id', async () => {
    const existing = {
      ...makeStubProject('import-id'),
      pt9Import: { fileHashes: { 'Lexicon.xml': 'old' }, importedAt: '2026-08-01T00:00:00.000Z' },
    };
    __mockReadUserData.mockImplementation((_t: unknown, key: unknown) => {
      if (key === 'projectSummaries') return Promise.resolve(storedSummaries(existing));
      if (key === 'project:import-id') return Promise.resolve(JSON.stringify(existing));
      return Promise.reject(enoentError());
    });

    const result = await importPt9Project(token, 'src-project');

    expect(result).toMatchObject({ outcome: 'imported', projectId: 'import-id' });
  });

  it('replies with the summary of the import as written', async () => {
    const result = await importPt9Project(token, 'src-project');

    const project = writtenProject();
    expect(result.summary).toMatchObject({ id: project.id, updatedAt: project.updatedAt });
  });

  it('imports the books it can and names the book it could not get', async () => {
    mockPdps({
      manifest: manifestOf(
        { ...FIXTURE_HASHES, 'Interlinear_en/Interlinear_en_PSA.xml': 'hash-psalms' },
        {
          'Interlinear_en/Interlinear_en_PSA.xml': {
            sizeBytes: 60 * 1024 * 1024,
            bookId: 'PSA',
            glossLanguage: 'en',
          },
        },
      ),
    });

    const result = await importPt9Project(token, 'src-project');

    expect(result.outcome).toBe('imported');
    expect(result.report?.filesTooLargeToRead).toEqual([
      {
        path: 'Interlinear_en/Interlinear_en_PSA.xml',
        bookId: 'PSA',
        glossLanguage: 'en',
        sizeBytes: 60 * 1024 * 1024,
        maxResponseBytes: PT9_MAX_READ_BYTES,
      },
    ]);
    // The rest of the project still imported.
    expect(result.report?.languages[0].books[0]).toMatchObject({ bookId: 'MAT' });
    expect(__mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('PSA'));
  });

  it('keeps a stored import rather than replacing it when nothing is readable', async () => {
    const existing = {
      ...makeStubProject('import-id'),
      pt9Import: { fileHashes: { 'Lexicon.xml': 'old' }, importedAt: '2026-08-01T00:00:00.000Z' },
    };
    __mockReadUserData.mockImplementation((_t: unknown, key: unknown) => {
      if (key === 'projectSummaries') return Promise.resolve(storedSummaries(existing));
      if (key === 'project:import-id') return Promise.resolve(JSON.stringify(existing));
      return Promise.reject(enoentError());
    });
    const overs = Object.fromEntries(
      Object.keys(FIXTURE_HASHES).map((filePath) => [filePath, { sizeBytes: 90 * 1024 * 1024 }]),
    );
    mockPdps({ manifest: manifestOf(FIXTURE_HASHES, overs) });

    const result = await importPt9Project(token, 'src-project');

    expect(result).toEqual(
      expect.objectContaining({
        outcome: 'staleKept',
        staleReason: 'allFilesTooLarge',
        projectId: 'import-id',
      }),
    );
    // The caller needs the names to tell the user which books were left out.
    expect(result.filesTooLargeToRead?.map((file) => file.path)).toEqual(
      Object.keys(FIXTURE_HASHES),
    );
    // Nothing was written, so the good import survives and a later sync can still repair it.
    expect(__mockWriteUserData).not.toHaveBeenCalled();
  });

  it('fails rather than creating an empty import when nothing is readable', async () => {
    const overs = Object.fromEntries(
      Object.keys(FIXTURE_HASHES).map((filePath) => [filePath, { sizeBytes: 90 * 1024 * 1024 }]),
    );
    mockPdps({ manifest: manifestOf(FIXTURE_HASHES, overs) });

    await expect(importPt9Project(token, 'src-project')).rejects.toThrow('small enough to read');
    expect(__mockWriteUserData).not.toHaveBeenCalled();
  });

  it('keeps a stored import when every book file is too large to read', async () => {
    const existing = {
      ...makeStubProject('import-id'),
      pt9Import: { fileHashes: { 'Lexicon.xml': 'old' }, importedAt: '2026-08-01T00:00:00.000Z' },
    };
    __mockReadUserData.mockImplementation((_t: unknown, key: unknown) => {
      if (key === 'projectSummaries') return Promise.resolve(storedSummaries(existing));
      if (key === 'project:import-id') return Promise.resolve(JSON.stringify(existing));
      return Promise.reject(enoentError());
    });
    // Only the book file is over the ceiling, so the read succeeds but converts no language.
    mockPdps({
      manifest: manifestOf(FIXTURE_HASHES, {
        'Interlinear_en/Interlinear_en_MAT.xml': { sizeBytes: 90 * 1024 * 1024, bookId: 'MAT' },
      }),
    });

    const result = await importPt9Project(token, 'src-project');

    expect(result).toEqual({
      outcome: 'staleKept',
      staleReason: 'noGlossLanguage',
      projectId: 'import-id',
      filesTooLargeToRead: [
        expect.objectContaining({ path: 'Interlinear_en/Interlinear_en_MAT.xml' }),
      ],
      filesPt9NeverLoads: [],
    });
    expect(__mockWriteUserData).not.toHaveBeenCalled();
  });

  it('creates nothing when a first import converts no gloss language, naming what it left out', async () => {
    mockPdps({
      manifest: manifestOf(FIXTURE_HASHES, {
        'Interlinear_en/Interlinear_en_MAT.xml': { sizeBytes: 90 * 1024 * 1024, bookId: 'MAT' },
      }),
    });

    const result = await importPt9Project(token, 'src-project');

    expect(result).toEqual({
      outcome: 'notConverted',
      filesTooLargeToRead: [
        expect.objectContaining({ path: 'Interlinear_en/Interlinear_en_MAT.xml' }),
      ],
      filesPt9NeverLoads: [],
    });
    expect(__mockWriteUserData).not.toHaveBeenCalled();
  });

  it('rejects a ceiling that is not a number rather than reading or reporting nothing', async () => {
    mockPdps({ manifest: { files: manifestOf(FIXTURE_HASHES).files } });

    await expect(importPt9Project(token, 'src-project')).rejects.toThrow('no usable');
    expect(__mockWriteUserData).not.toHaveBeenCalled();
  });

  it('names an unreadable file by path when it declares no book', async () => {
    mockPdps({
      manifest: manifestOf(
        { ...FIXTURE_HASHES, 'Interlinear_en/mystery.xml': 'hash-mystery' },
        { 'Interlinear_en/mystery.xml': { sizeBytes: 60 * 1024 * 1024 } },
      ),
    });

    const result = await importPt9Project(token, 'src-project');

    expect(result.report?.filesTooLargeToRead[0]).toMatchObject({
      path: 'Interlinear_en/mystery.xml',
      bookId: undefined,
    });
    expect(__mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Interlinear_en/mystery.xml'),
    );
  });

  it('never asks for a file it was told it cannot get', async () => {
    const requested: string[][] = [];
    mockPdps({
      manifest: manifestOf(
        { ...FIXTURE_HASHES, 'Interlinear_en/Interlinear_en_PSA.xml': 'hash-psalms' },
        { 'Interlinear_en/Interlinear_en_PSA.xml': { sizeBytes: 60 * 1024 * 1024, bookId: 'PSA' } },
      ),
      data: (selector?: { paths?: string[] }) => {
        requested.push(selector?.paths ?? []);
        return Promise.resolve(selectFromFixture(readFixtureData(), selector?.paths));
      },
    });

    await importPt9Project(token, 'src-project');

    expect(requested.flat()).not.toContain('Interlinear_en/Interlinear_en_PSA.xml');
    expect(requested.flat()).toEqual(expect.arrayContaining(Object.keys(FIXTURE_HASHES)));
  });

  it('records a change token for every file, including one it could not get', async () => {
    mockPdps({
      manifest: manifestOf(
        { ...FIXTURE_HASHES, 'Interlinear_en/Interlinear_en_PSA.xml': 'hash-psalms' },
        { 'Interlinear_en/Interlinear_en_PSA.xml': { sizeBytes: 60 * 1024 * 1024, bookId: 'PSA' } },
      ),
    });

    await importPt9Project(token, 'src-project');

    // A later edit to the file that could not be read still counts as the source changing.
    expect(writtenProject().pt9Import?.fileHashes).toMatchObject({
      'Interlinear_en/Interlinear_en_PSA.xml': 'hash-psalms',
    });
  });

  it('imports past a book of interlinear data that carries no book id', async () => {
    const data = readFixtureData();
    data.books.push({
      glossLanguage: 'en',
      verses: [],
      filePath: 'Interlinear_en/Interlinear_en.xml',
      isCanonicalPath: false,
    });
    mockPdps({
      manifest: manifestOf({
        ...FIXTURE_HASHES,
        'Interlinear_en/Interlinear_en.xml': 'hash-no-identity',
      }),
      data: (selector) => Promise.resolve(selectFromFixture(data, selector?.paths)),
    });

    const result = await importPt9Project(token, 'src-project');

    expect(result.outcome).toBe('imported');
    expect(result.report?.filesPt9NeverLoads).toContain('Interlinear_en/Interlinear_en.xml');
  });

  it('names the files Paratext 9 never loads when they are the only book files', async () => {
    const data = readFixtureData();
    data.books = data.books.map((book) => ({ ...book, isCanonicalPath: false }));
    mockPdps({ data: (selector) => Promise.resolve(selectFromFixture(data, selector?.paths)) });

    const result = await importPt9Project(token, 'src-project');

    expect(result).toEqual({
      outcome: 'notConverted',
      filesTooLargeToRead: [],
      filesPt9NeverLoads: ['Interlinear_en/Interlinear_en_MAT.xml'],
    });
  });

  it('skips a book the project has no USJ for and reports it missing', async () => {
    // eslint-disable-next-line no-null/no-null -- null defeats the option's MAT_USJ default, which undefined would trigger
    mockPdps({ usj: null });

    const result = await importPt9Project(token, 'src-project');

    expect(result.outcome).toBe('imported');
    expect(result.report?.languages[0].books[0].bookFound).toBe(false);
    expect(__mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('no USJ for book MAT'));
  });

  it('skips a book the project does not hold without reading its text', async () => {
    mockPdps({
      booksPresent: '0'.repeat(66),
      usjFailure: {
        message: 'Book number 40 not found in project src-project.',
        platformErrorVersion: 1,
      },
    });

    const result = await importPt9Project(token, 'src-project');

    expect(result.outcome).toBe('imported');
    expect(result.report?.languages[0].books[0].bookFound).toBe(false);
  });

  it('imports a book that repeats a verse marker, logging the skipped SID', async () => {
    const duplicated = {
      content: [
        { type: 'book', code: 'MAT', content: [] },
        { type: 'chapter', number: '1', sid: 'MAT 1' },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'MAT 1:1', number: '1' },
            'hello aokaybe abe abc this is a footnote with a note تمان oj',
            { type: 'verse', sid: 'MAT 1:2', number: '2' },
            'oooo dearly',
            { type: 'verse', sid: 'MAT 1:9', number: '9' },
            'hello',
            // Repeats the book's first verse marker.
            { type: 'verse', sid: 'MAT 1:1', number: '1' },
            'a repeated marker',
          ],
        },
      ],
    };
    mockPdps({ usj: duplicated });

    const result = await importPt9Project(token, 'src-project');

    expect(result.outcome).toBe('imported');
    expect(__mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('MAT 1:1'));
  });

  it('imports a book holding a verse marker with no number, logging the skipped SID', async () => {
    const unnumbered = {
      content: [
        { type: 'book', code: 'MAT', content: [] },
        { type: 'chapter', number: '1', sid: 'MAT 1' },
        {
          type: 'para',
          marker: 'p',
          content: [
            { type: 'verse', sid: 'MAT 1:1', number: '1' },
            'hello aokaybe abe abc this is a footnote with a note تمان oj',
            { type: 'verse', sid: 'MAT 1:', number: '' },
            { type: 'verse', sid: 'MAT 1:2', number: '2' },
            'oooo dearly',
          ],
        },
      ],
    };
    mockPdps({ usj: unnumbered });

    const result = await importPt9Project(token, 'src-project');

    expect(result.outcome).toBe('imported');
    expect(__mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('name no verse; their text is excluded from the import: MAT 1:'),
    );
  });

  it('aborts without writing when the source has no interlinear data and no import exists', async () => {
    mockPdps({ manifest: manifestOf({}) });

    await expect(importPt9Project(token, 'src-project')).rejects.toThrow(
      'no Paratext 9 interlinear data to import',
    );
    expect(__mockWriteUserData).not.toHaveBeenCalled();
  });

  it('keeps the stored import untouched when the source files have disappeared', async () => {
    mockPdps({ manifest: manifestOf({}) });
    const existing = {
      ...makeStubProject('import-id'),
      pt9Import: { fileHashes: { 'Lexicon.xml': 'old' }, importedAt: '2026-08-01T00:00:00.000Z' },
    };
    __mockReadUserData.mockImplementation((_t: unknown, key: unknown) => {
      if (key === 'projectSummaries') return Promise.resolve(storedSummaries(existing));
      if (key === 'project:import-id') return Promise.resolve(JSON.stringify(existing));
      return Promise.reject(enoentError());
    });

    const result = await importPt9Project(token, 'src-project');

    expect(result).toStrictEqual({
      outcome: 'staleKept',
      staleReason: 'sourceEmpty',
      projectId: 'import-id',
    });
    expect(__mockWriteUserData).not.toHaveBeenCalled();
    expect(__mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('keeping the stored import'),
    );
  });

  it('falls back to the und writing system when the language tag setting is empty', async () => {
    mockPdps({ languageTag: '' });

    await importPt9Project(token, 'src-project');

    const project = writtenProject();
    const bare = project.analysis.tokenAnalyses.find(
      (a) => a.producer === 'pt9-import:word-analyses',
    );
    expect(bare?.morphemes?.[0].writingSystem).toBe('und');
  });

  it('falls back to the und writing system when the language tag setting is not a string', async () => {
    mockPdps({ languageTag: 42 });

    await importPt9Project(token, 'src-project');

    const project = writtenProject();
    const bare = project.analysis.tokenAnalyses.find(
      (a) => a.producer === 'pt9-import:word-analyses',
    );
    expect(bare?.morphemes?.[0].writingSystem).toBe('und');
  });

  it('propagates a platform-side read failure without writing', async () => {
    mockPdps({ data: () => Promise.reject(new Error('Lexicon.xml is unreadable')) });

    await expect(importPt9Project(token, 'src-project')).rejects.toThrow(
      'Lexicon.xml is unreadable',
    );
    expect(__mockWriteUserData).not.toHaveBeenCalled();
  });
});

describe('hasNoInterlinearizerState', () => {
  beforeEach(() => {
    resetQueuesForTesting();
  });

  /** Seeds storage reads by key; unlisted keys read as never written. */
  function seedStorage(entries: Record<string, string>): void {
    __mockReadUserData.mockImplementation(async (_token: unknown, key: unknown) => {
      if (typeof key === 'string' && Object.hasOwn(entries, key)) return entries[key];
      throw enoentError();
    });
  }

  it('answers true when the source has no draft and no projects', async () => {
    seedStorage({});

    await expect(hasNoInterlinearizerState(token, 'src-project')).resolves.toBe(true);
  });

  it('answers false when a draft is already stored', async () => {
    seedStorage({ 'draft:src-project': 'anything' });

    await expect(hasNoInterlinearizerState(token, 'src-project')).resolves.toBe(false);
  });

  it('answers false when a project already exists for the source', async () => {
    seedStorage({
      projectSummaries: storedSummaries(makeStubProject('p1')),
    });

    await expect(hasNoInterlinearizerState(token, 'src-project')).resolves.toBe(false);
  });

  it('answers false when the state check fails, and only warns', async () => {
    __mockReadUserData.mockRejectedValue(new Error('storage unavailable'));

    await expect(hasNoInterlinearizerState(token, 'src-project')).resolves.toBe(false);
    expect(__mockLogger.warn).toHaveBeenCalledWith(
      'Interlinearizer: Paratext 9 convert-offer state check failed; not offering',
      expect.objectContaining({ message: 'storage unavailable' }),
    );
  });
});
