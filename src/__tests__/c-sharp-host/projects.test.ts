/// <reference types="jest" />

import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'fs';
import os from 'os';
import path from 'path';
import type { TokenAnalysis } from 'interlinearizer';
import { CSharpRepository, REPOSITORY_COMMAND_PREFIX } from '../../services/csharpRepository';
import { creating, FIXTURE_STAMPS } from '../test-helpers';
import { FakePapi } from './fake-papi';

let dataDirectory: string;
let papi: FakePapi;

beforeAll(async () => {
  dataDirectory = mkdtempSync(path.join(os.tmpdir(), 'i13r-projects-'));
  papi = await FakePapi.start(dataDirectory);
}, 60_000);

afterAll(async () => {
  await papi.stop();
  rmSync(dataDirectory, { recursive: true, force: true });
});

/** Sends one of the host's repository commands. */
function command<T = void>(method: string, args: object): Promise<T> {
  return papi.invoke<T>(`command:${REPOSITORY_COMMAND_PREFIX}${method}`, args);
}

/** A project as `listProjects` answers it. */
type ListedProject = {
  id: string;
  name?: string;
  description?: string;
  targetProjectId?: string;
  analysisLanguages: string[];
  createdAt: string;
  updatedAt: string;
};

function repositoryFor(sourceProjectId: string, projectId: string): CSharpRepository {
  return new CSharpRepository(
    (name, args) => papi.invoke(`command:${name}`, args),
    sourceProjectId,
    projectId,
  );
}

/** Stores one token analysis in the repository's project and answers its id. */
async function seedToken(repository: CSharpRepository): Promise<string> {
  const put: TokenAnalysis = { id: crypto.randomUUID(), ...FIXTURE_STAMPS, surfaceText: 'and' };
  await repository.apply({ intent: 'seed', tokenAnalyses: creating([put]) });
  return put.id;
}

/** The ids of the token analyses the repository serves among `ids`. */
async function tokensHeld(repository: CSharpRepository, ids: string[]): Promise<string[]> {
  return (await repository.getTokenAnalyses(ids)).map((t) => t.id);
}

describe('the host over one source', () => {
  it('opens a source on its first command, in its data directory under the sources folder', async () => {
    await command('createProject', {
      sourceProjectId: 'source-folder',
      projectId: crypto.randomUUID(),
    });

    expect(readdirSync(path.join(dataDirectory, 'sources'))).toContain('SOURCE-FOLDER.sqlite');
  });

  it('refuses a source whose id cannot name a file on every platform', async () => {
    await expect(command('listProjects', { sourceProjectId: 'a/b' })).rejects.toThrow('cannot');
    await expect(command('listProjects', { sourceProjectId: 'a\\b' })).rejects.toThrow('cannot');
    await expect(command('listProjects', { sourceProjectId: '' })).rejects.toThrow('cannot');
  });

  it('holds several projects, each with its own records', async () => {
    const source = 'source-projects';
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    await command('createProject', {
      sourceProjectId: source,
      projectId: a,
      name: 'A',
      description: 'The first',
      targetProjectId: 'target',
      analysisLanguages: ['en', 'fr'],
    });
    await command('createProject', { sourceProjectId: source, projectId: b, name: 'B' });
    const tokenA = await seedToken(repositoryFor(source, a));
    const tokenB = await seedToken(repositoryFor(source, b));

    const listed = await command<ListedProject[]>('listProjects', { sourceProjectId: source });
    expect(listed.map((p) => p.name).sort()).toStrictEqual(['A', 'B']);
    const projectA = listed.find((p) => p.id === a);
    expect(projectA).toMatchObject({
      name: 'A',
      description: 'The first',
      targetProjectId: 'target',
      analysisLanguages: ['en', 'fr'],
    });
    expect(projectA?.createdAt).toBe(projectA?.updatedAt);
    await expect(tokensHeld(repositoryFor(source, a), [tokenA, tokenB])).resolves.toStrictEqual([
      tokenA,
    ]);
    await expect(tokensHeld(repositoryFor(source, b), [tokenA, tokenB])).resolves.toStrictEqual([
      tokenB,
    ]);
  });

  it('refuses to create a project under an id in use', async () => {
    const source = 'source-reused-id';
    const a = crypto.randomUUID();
    await command('createProject', { sourceProjectId: source, projectId: a });

    await expect(
      command('createProject', { sourceProjectId: source, projectId: a }),
    ).rejects.toThrow('already been stored');
  });

  it('updates the fields a patch sets, the language list whole', async () => {
    const source = 'source-update';
    const a = crypto.randomUUID();
    await command('createProject', {
      sourceProjectId: source,
      projectId: a,
      name: 'A',
      description: 'The first',
      targetProjectId: 'target',
      analysisLanguages: ['en', 'fr'],
    });

    await command('updateProject', {
      sourceProjectId: source,
      projectId: a,
      name: 'A again',
      // A null on the wire clears the field; leaving it out would leave the field alone.
      // eslint-disable-next-line no-null/no-null
      targetProjectId: null,
      analysisLanguages: ['en', 'de'],
    });

    const [listed] = await command<ListedProject[]>('listProjects', { sourceProjectId: source });
    expect(listed).toMatchObject({
      name: 'A again',
      description: 'The first',
      analysisLanguages: ['en', 'de'],
    });
    expect(listed.targetProjectId).toBeUndefined();
  });

  it('clears the description that a patch sends as null', async () => {
    const source = 'source-clear-description';
    const a = crypto.randomUUID();
    await command('createProject', { sourceProjectId: source, projectId: a, description: 'Old' });

    // eslint-disable-next-line no-null/no-null
    await command('updateProject', { sourceProjectId: source, projectId: a, description: null });

    const [listed] = await command<ListedProject[]>('listProjects', { sourceProjectId: source });
    expect(listed.description).toBeUndefined();
  });

  it('deletes a project with its records, serving it no longer', async () => {
    const source = 'source-delete';
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    await command('createProject', { sourceProjectId: source, projectId: a });
    await command('createProject', { sourceProjectId: source, projectId: b });
    const tokenA = await seedToken(repositoryFor(source, a));
    await seedToken(repositoryFor(source, b));

    await command('deleteProject', { sourceProjectId: source, projectId: b });

    const listed = await command<ListedProject[]>('listProjects', { sourceProjectId: source });
    expect(listed.map((p) => p.id)).toStrictEqual([a]);
    await expect(repositoryFor(source, b).findLinkedBooks()).rejects.toThrow('not stored');
    await expect(tokensHeld(repositoryFor(source, a), [tokenA])).resolves.toStrictEqual([tokenA]);
  });

  it('creates no database for a delete on a source that has none', async () => {
    await command('deleteProject', {
      sourceProjectId: 'source-never-stored',
      projectId: crypto.randomUUID(),
    });

    expect(existsSync(path.join(dataDirectory, 'sources', 'SOURCE-NEVER-STORED.sqlite'))).toBe(
      false,
    );
  });

  it('lists no projects and creates no database for a source that has none', async () => {
    const listed = await command<ListedProject[]>('listProjects', {
      sourceProjectId: 'source-never-listed',
    });

    expect(listed).toStrictEqual([]);
    expect(existsSync(path.join(dataDirectory, 'sources', 'SOURCE-NEVER-LISTED.sqlite'))).toBe(
      false,
    );
  });

  it('deletes a project of a closed source from its database', async () => {
    const source = 'source-delete-closed';
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    await command('createProject', { sourceProjectId: source, projectId: a });
    await command('createProject', { sourceProjectId: source, projectId: b });
    await command('closeSource', { sourceProjectId: source });

    await command('deleteProject', { sourceProjectId: source, projectId: b });

    const listed = await command<ListedProject[]>('listProjects', { sourceProjectId: source });
    expect(listed.map((p) => p.id)).toStrictEqual([a]);
  });

  // Windows ignores the mode bits. Root bypasses the permission check.
  const canRevokeAccess = process.platform !== 'win32' && process.getuid?.() !== 0;

  (canRevokeAccess ? it : it.skip)(
    'refuses a delete on a closed source whose database it cannot reach',
    async () => {
      const source = 'source-delete-unreachable';
      const a = crypto.randomUUID();
      await command('createProject', { sourceProjectId: source, projectId: a });
      await command('closeSource', { sourceProjectId: source });
      const sourcesDirectory = path.join(dataDirectory, 'sources');

      const { mode } = statSync(sourcesDirectory);
      // Without the search bit, no path under the directory resolves.
      chmodSync(sourcesDirectory, 0o600);
      try {
        await expect(
          command('deleteProject', { sourceProjectId: source, projectId: a }),
        ).rejects.toThrow('denied');
      } finally {
        chmodSync(sourcesDirectory, mode);
      }

      const listed = await command<ListedProject[]>('listProjects', { sourceProjectId: source });
      expect(listed.map((p) => p.id)).toStrictEqual([a]);
    },
  );

  it('keeps its projects and their records across a close, reopening on the next command', async () => {
    const source = 'source-reopen';
    const a = crypto.randomUUID();
    await command('createProject', { sourceProjectId: source, projectId: a, name: 'A' });
    const tokenA = await seedToken(repositoryFor(source, a));

    await command('closeSource', { sourceProjectId: source });

    const listed = await command<ListedProject[]>('listProjects', { sourceProjectId: source });
    expect(listed.map((p) => p.name)).toStrictEqual(['A']);
    await expect(tokensHeld(repositoryFor(source, a), [tokenA])).resolves.toStrictEqual([tokenA]);
  });

  it('runs overlapping commands on one source, across its projects and alongside a close', async () => {
    const source = 'source-overlap';
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    await command('createProject', { sourceProjectId: source, projectId: a });
    await command('createProject', { sourceProjectId: source, projectId: b });

    const [tokenA1, tokenB1, , tokenA2, , tokenB2] = await Promise.all([
      seedToken(repositoryFor(source, a)),
      seedToken(repositoryFor(source, b)),
      command('closeSource', { sourceProjectId: source }),
      seedToken(repositoryFor(source, a)),
      repositoryFor(source, b).findLinkedBooks(),
      seedToken(repositoryFor(source, b)),
    ]);

    await expect(tokensHeld(repositoryFor(source, a), [tokenA1, tokenA2])).resolves.toHaveLength(2);
    await expect(tokensHeld(repositoryFor(source, b), [tokenB1, tokenB2])).resolves.toHaveLength(2);
  });
});
