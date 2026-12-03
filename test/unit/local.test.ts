import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findLocalFile, idFromDir, LOCAL_FILE, loadLocalProject } from '../../src/config/local';
import { main } from '../../src/main';
import { fakeContext } from '../helpers/fake';

const tmp = mkdtempSync(join(tmpdir(), 'pk-local-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const write = (dir: string, body: unknown) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, LOCAL_FILE), typeof body === 'string' ? body : JSON.stringify(body));
};

describe('findLocalFile', () => {
  test('nearest file in cwd or a parent, none at /', () => {
    const files = new Set(['/a/.panekiller', '/a/b/c/.panekiller']);
    const has = (p: string) => files.has(p);
    expect(findLocalFile('/a/b/c/d', has)).toBe('/a/b/c/.panekiller');
    expect(findLocalFile('/a/b', has)).toBe('/a/.panekiller');
    expect(findLocalFile('/x', has)).toBeUndefined();
  });

  test('real fs: a directory named .panekiller does not count', () => {
    const dir = join(tmp, 'notafile');
    mkdirSync(join(dir, LOCAL_FILE), { recursive: true });
    expect(findLocalFile(dir)).toBeUndefined();
  });
});

describe('idFromDir', () => {
  test('sanitizes the directory name', () => {
    expect(idFromDir('/p/My App.v2')).toBe('my-app-v2');
    expect(idFromDir('/p/__x__')).toBe('x__');
    expect(idFromDir('/p/!!!')).toBe('project');
  });
});

describe('loadLocalProject', () => {
  test('root defaults to the file directory, id to its name, JSONC is fine', () => {
    const dir = join(tmp, 'Shop App');
    write(dir, '// team layout\n{ "$schema": "x", "layouts": { "panes": ["bun run dev",] } }');
    const l = loadLocalProject(join(dir, LOCAL_FILE));
    expect(l.id).toBe('shop-app');
    expect(l.dir).toBe(dir);
    expect(l.project).toEqual({ root: '.', layouts: { panes: ['bun run dev'] } });
  });

  test('explicit id and root are kept', () => {
    const l = loadLocalProject(
      '/r/.panekiller',
      () => '{ "id": "api", "root": "server", "layouts": { "panes": ["x"] } }',
    );
    expect(l.id).toBe('api');
    expect(l.project.root).toBe('server');
  });

  test('validation errors name the file and the field', () => {
    const read = () => '{ "layouts": [{ "panes": ["x"] }] }';
    expect(() => loadLocalProject('/r/.panekiller', read)).toThrow('Invalid project file (/r/.panekiller)');
    expect(() => loadLocalProject('/r/.panekiller', read)).toThrow(
      'layouts[0].id: required when layouts is an array',
    );
    expect(() =>
      loadLocalProject('/r/.panekiller', () => '{ "id": "Bad Id", "layouts": { "panes": ["x"] } }'),
    ).toThrow('id:');
  });
});

describe('pk with a .panekiller file', () => {
  const configFile = join(tmp, 'cfg', 'config.json');
  const repo = join(tmp, 'repo');
  mkdirSync(join(repo, 'web', 'src'), { recursive: true });
  write(repo, {
    default: 'dev',
    layouts: [
      { id: 'dev', panes: ['one', { cwd: 'web', cmd: 'two' }] },
      { id: 'web', panes: [{ cwd: 'web', cmd: 'two' }] },
    ],
  });
  const ctx = (over: Parameters<typeof fakeContext>[0] = {}) =>
    fakeContext({
      env: { PK_CONFIG: configFile },
      home: tmp,
      cwd: join(repo, 'web', 'src'),
      exists: existsSync,
      ...over,
    });

  test('opens the local project from a subdirectory without writing a user config', async () => {
    const c = ctx();
    expect(await main(['-d'], c)).toBe(0);
    expect(c.stdout).toEqual(['Created session "repo" (layout dev).']);
    expect(existsSync(configFile)).toBe(false);
    const splits = c.tmuxFake.calls.filter((a) => a[0] === 'split-window' || a[0] === 'new-session');
    expect(splits.flat()).toContain(join(repo, 'web'));
  });

  test('wins over a user config project containing cwd; user settings still apply', async () => {
    mkdirSync(join(tmp, 'cfg'), { recursive: true });
    writeFileSync(
      configFile,
      JSON.stringify({
        settings: { appsWindowName: 'srv' },
        projects: { mine: { root: repo, layouts: { panes: ['other'] } } },
      }),
    );
    const c = ctx();
    expect(await main(['-d'], c)).toBe(0);
    expect(c.stdout).toEqual(['Created session "repo" (layout dev).']);
    expect(c.tmuxFake.calls.flat()).toContain('srv');
    expect(c.tmuxFake.calls.flat()).not.toContain('other');
    rmSync(join(tmp, 'cfg'), { recursive: true, force: true });
  });

  test('its own id selects it; another name goes to the user config', async () => {
    const c = ctx();
    expect(await main(['repo', '-d'], c)).toBe(0);
    expect(await main(['nope'], c)).toBe(1);
    expect(c.stderr.at(-1)).toContain('Unknown project "nope"');
  });

  test('kill without a name targets the local session', async () => {
    const c = ctx({ sessions: { repo: 'dev' } });
    expect(await main(['kill'], c)).toBe(0);
    expect(c.stdout).toEqual(['Killed session "repo".']);
  });
});
