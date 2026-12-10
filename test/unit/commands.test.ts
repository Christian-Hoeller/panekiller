import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkConfigFile, editorCommand } from '../../src/commands/config';
import { formatLs } from '../../src/commands/ls';
import { configSchema } from '../../src/config/schema';
import { main, VERSION } from '../../src/main';
import { type FakeContext, fakeContext } from '../helpers/fake';

const tmp = mkdtempSync(join(tmpdir(), 'pk-cmd-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const configFile = join(tmp, 'config.json');
const root = join(tmp, 'shop');
mkdirSync(join(root, 'api'), { recursive: true });

const CONFIG = {
  projects: {
    shop: {
      root,
      default: 'dev',
      layouts: [
        { id: 'dev', panes: ['one', { cwd: 'api', cmd: 'two' }] },
        { id: 'be', panes: [{ cwd: 'api', cmd: 'two' }] },
      ],
    },
    blog: { root: '~/blog', layouts: { panes: ['x'] } },
  },
};

beforeEach(() => writeFileSync(configFile, JSON.stringify(CONFIG)));

function ctx(over: Parameters<typeof fakeContext>[0] = {}): FakeContext {
  return fakeContext({ env: { PK_CONFIG: configFile }, home: tmp, cwd: root, exists: existsSync, ...over });
}

const cmds = (c: FakeContext) => c.tmuxFake.calls.map((a) => a[0]);

describe('main', () => {
  test('help / version / completions', async () => {
    const c = ctx();
    expect(await main(['--help'], c)).toBe(0);
    expect(await main(['--version'], c)).toBe(0);
    expect(await main(['completions', 'zsh'], c)).toBe(0);
    expect(c.stdout[0]).toContain('Usage:');
    expect(c.stdout[1]).toBe(VERSION);
    expect(c.stdout[2]).toContain('compdef _pk pk');
  });

  test('user errors → exit 1 on stderr', async () => {
    const c = ctx();
    expect(await main(['--bogus'], c)).toBe(1);
    expect(c.stderr[0]).toStartWith('pk: Unknown flag --bogus.');
    expect(await main(['nope'], c)).toBe(1);
    expect(c.stderr[1]).toContain('Unknown project "nope"');
  });

  test('unexpected errors propagate', async () => {
    const c = ctx({
      tmux: () => {
        throw new Error('boom');
      },
    });
    expect(main(['ls'], c)).rejects.toThrow('boom');
  });

  test('__complete reads the config live and never fails', async () => {
    const c = ctx();
    expect(await main(['__complete', 'shop', ''], c)).toBe(0);
    expect(c.stdout).toEqual([`dev:one, two\nbe:two`]);
    writeFileSync(configFile, '{ broken');
    expect(await main(['__complete', ''], c)).toBe(0);
    expect(c.stdout).toHaveLength(1);
    expect(await main(['__complete', 'kill', ''], ctx({ sessions: { blog: '' } }))).toBe(0);
  });

  test('__complete prints nothing when there are no candidates', async () => {
    const c = ctx();
    await main(['__complete', 'ls', ''], c);
    expect(c.stdout).toEqual([]);
  });
});

describe('open', () => {
  test('creates and attaches outside tmux', async () => {
    const c = ctx();
    expect(await main(['shop'], c)).toBe(0);
    expect(c.tmuxFake.calls[0]).toEqual(['has-session', '-t', '=shop']);
    expect(cmds(c)).toContain('new-session');
    expect(c.tmuxFake.calls.at(-1)).toEqual(['attach-session', '-t', '=shop']);
    expect(c.tmuxFake.sessions.get('shop')).toBe('dev');
  });

  test('inside tmux switches the client', async () => {
    const c = ctx({ env: { PK_CONFIG: configFile, TMUX: '/tmp/x,1,0' } });
    expect(await main(['shop', 'be'], c)).toBe(0);
    expect(c.tmuxFake.calls.at(-1)).toEqual(['switch-client', '-t', '=shop']);
  });

  test('project from cwd (subdir)', async () => {
    const c = ctx({ cwd: join(root, 'api') });
    expect(await main(['-d'], c)).toBe(0);
    expect(c.stdout).toEqual(['Created session "shop" (layout dev).']);
    expect(cmds(c)).not.toContain('attach-session');
  });

  test('no project for cwd → ls + hint, exit 1', async () => {
    const c = ctx({ cwd: '/' });
    expect(await main([], c)).toBe(1);
    expect(c.stdout[0]).toContain('PROJECT');
    expect(c.stderr[0]).toContain('pk add');
  });

  test('missing path → exit 1', async () => {
    const c = ctx();
    expect(await main(['blog'], c)).toBe(1);
    expect(c.stderr[0]).toContain('Missing paths for "blog"');
  });

  test('existing session without TTY → error with hint', async () => {
    const c = ctx({ sessions: { shop: 'dev' } });
    expect(await main(['shop', 'be'], c)).toBe(1);
    expect(c.stderr[0]).toBe(
      'pk: Session "shop" is already running (layout: dev). Pass --attach to attach to it or --fresh to recreate it.',
    );
  });

  test('--attach skips rebuild, --fresh rebuilds', async () => {
    const a = ctx({ sessions: { shop: 'dev' } });
    expect(await main(['shop', '--attach'], a)).toBe(0);
    expect(cmds(a)).not.toContain('new-session');
    expect(cmds(a)).toContain('attach-session');

    const f = ctx({ sessions: { shop: 'dev' } });
    expect(await main(['shop', 'be', '--fresh', '-d'], f)).toBe(0);
    expect(cmds(f)).toContain('kill-session');
    expect(cmds(f)).toContain('new-session');
    expect(f.tmuxFake.sessions.get('shop')).toBe('be');
  });

  test('--attach -d on a running session', async () => {
    const c = ctx({ sessions: { shop: 'dev' } });
    expect(await main(['shop', '--attach', '-d'], c)).toBe(0);
    expect(c.stdout).toEqual(['Session "shop" is already running.']);
  });

  test('prompt: attach / recreate / cancel / retry', async () => {
    const asked: string[] = [];
    const run = async (answers: string[]) => {
      const c = ctx({ sessions: { shop: 'dev' }, isTTY: true, answers });
      const ask = c.ask;
      c.ask = (q) => {
        asked.push(q);
        return ask(q);
      };
      return { code: await main(['shop', 'be', '-d'], c), c };
    };
    const a = await run(['a']);
    expect(asked[0]).toBe(
      'Session "shop" is already running (layout: dev). [a]ttach / [r]ecreate with layout "be" / [c]ancel ',
    );
    expect(cmds(a.c)).not.toContain('new-session');
    const r = await run(['?', 'r']);
    expect(asked.at(-1)).toBe('Please answer a, r or c: ');
    expect(cmds(r.c)).toContain('kill-session');
    expect(r.c.tmuxFake.sessions.get('shop')).toBe('be');
    const cancel = await run(['c']);
    expect(cancel.code).toBe(0);
    expect(cancel.c.stdout).toEqual(['Cancelled.']);
    expect(cmds(cancel.c)).not.toContain('kill-session');
  });

  test('--dry-run never prompts', async () => {
    const c = ctx({ sessions: { shop: 'dev' }, isTTY: true });
    expect(await main(['shop', '--dry-run'], c)).toBe(0);
    expect(cmds(c)).toContain('attach-session');
  });
});

describe('containers', () => {
  const DOCKER = [
    { name: 'shop-db', running: false, ports: ['5432/tcp'] },
    { name: 'shop-api-db', running: false, ports: ['5433/tcp'] },
    { name: 'blog-db', running: true, ports: ['5432/tcp'] },
  ];
  const withContainers = () => {
    const cfg = structuredClone(CONFIG) as {
      projects: { shop: { containers?: string[]; layouts: { containers?: string[] }[] } };
    };
    cfg.projects.shop.containers = ['shop-db'];
    const be = cfg.projects.shop.layouts[1];
    if (be) be.containers = ['shop-api-db'];
    writeFileSync(configFile, JSON.stringify(cfg));
  };
  const dockerCmds = (c: FakeContext) =>
    c.dockerFake.calls.filter((a) => a[0] === 'stop' || a[0] === 'start');

  test('open stops blockers and starts containers before building the session', async () => {
    withContainers();
    const c = ctx({ containers: DOCKER });
    expect(await main(['shop', '-d'], c)).toBe(0);
    expect(dockerCmds(c)).toEqual([
      ['stop', 'blog-db'],
      ['start', 'shop-db'],
    ]);
    expect(c.stdout).toEqual([
      'Stopping blog-db (blocks 5432/tcp)',
      'Starting shop-db',
      'Created session "shop" (layout dev).',
    ]);
  });

  test('open: layout containers replace the project ones, also when attaching', async () => {
    withContainers();
    const c = ctx({ containers: DOCKER, sessions: { shop: 'be' } });
    expect(await main(['shop', 'be', '--attach', '-d'], c)).toBe(0);
    expect(dockerCmds(c)).toEqual([['start', 'shop-api-db']]);
  });

  test('open --no-containers, and docker trouble is only a warning', async () => {
    withContainers();
    const off = ctx({ containers: DOCKER });
    expect(await main(['shop', '-d', '--no-containers'], off)).toBe(0);
    expect(off.dockerFake.calls).toEqual([]);

    const down = ctx({ dockerDown: true });
    expect(await main(['shop', '-d'], down)).toBe(0);
    expect(down.stderr[0]).toStartWith('pk: Containers skipped');
    expect(cmds(down)).toContain('new-session');
  });

  test('up: the current pk session with its running layout', async () => {
    withContainers();
    const env = { PK_CONFIG: configFile, TMUX: '/tmp/x,1,0' };
    const c = ctx({ env, cwd: '/', containers: DOCKER, sessions: { shop: 'be' }, current: 'shop' });
    expect(await main(['up'], c)).toBe(0);
    expect(dockerCmds(c)).toEqual([['start', 'shop-api-db']]);
    expect(c.stdout.at(-1)).toBe('Containers up: shop-api-db');
  });

  test('up: takes the ports back from another project', async () => {
    withContainers();
    const docker = DOCKER.map((d) => ({ ...d, running: d.name === 'blog-db' }));
    const c = ctx({ containers: docker });
    expect(await main(['up', 'shop'], c)).toBe(0);
    expect(dockerCmds(c)).toEqual([
      ['stop', 'blog-db'],
      ['start', 'shop-db'],
    ]);
  });

  test('up: non-pk session falls back to cwd; unknown running layout → default', async () => {
    withContainers();
    const env = { PK_CONFIG: configFile, TMUX: '/tmp/x,1,0' };
    const c = ctx({ env, containers: DOCKER, sessions: { scratch: '', shop: 'gone' }, current: 'scratch' });
    expect(await main(['up'], c)).toBe(0);
    expect(dockerCmds(c)).toEqual([
      ['stop', 'blog-db'],
      ['start', 'shop-db'],
    ]);
  });

  test('up: dry-run, nothing configured, no project, failures', async () => {
    withContainers();
    const dry = ctx({ containers: DOCKER });
    expect(await main(['up', '--dry-run'], dry)).toBe(0);
    expect(dockerCmds(dry)).toEqual([]);
    expect(dry.stdout).toEqual([
      'Stopping blog-db (blocks 5432/tcp)',
      'docker stop blog-db',
      'Starting shop-db',
      'docker start shop-db',
    ]);
    expect(dry.dockerFake.containers[0]?.running).toBe(false);

    writeFileSync(configFile, JSON.stringify(CONFIG));
    const none = ctx({ containers: DOCKER });
    expect(await main(['up'], none)).toBe(0);
    expect(none.stdout).toEqual(['No containers configured for "shop" (layout dev).']);

    expect(await main(['up'], ctx({ cwd: '/' }))).toBe(1);

    withContainers();
    const missing = ctx();
    expect(await main(['up'], missing)).toBe(1);
    expect(missing.stderr).toEqual(['pk: No such container: shop-db']);
  });
});

describe('ls / kill', () => {
  test('ls marks default and running', async () => {
    const c = ctx({ sessions: { shop: 'be' } });
    expect(await main(['ls'], c)).toBe(0);
    const lines = (c.stdout[0] ?? '').split('\n').map((l) => l.split(/\s{2,}/));
    expect(lines).toEqual([
      ['PROJECT', 'ROOT', 'LAYOUTS', 'STATUS'],
      ['shop', root, 'dev*, be', '● running (layout be)'],
      ['blog', '~/blog', 'default*'],
    ]);
  });

  test('formatLs: empty and unknown layout', () => {
    expect(formatLs(configSchema.parse({}), new Map())).toBe('No projects configured yet.');
    const c = configSchema.parse({ projects: { a: { root: '/a', layouts: { panes: ['x'] } } } });
    expect(formatLs(c, new Map([['a', '']]))).toContain('● running (layout ?)');
  });

  test('kill', async () => {
    const c = ctx({ sessions: { shop: 'dev', blog: '' } });
    expect(await main(['kill'], c)).toBe(0);
    expect(c.stdout).toEqual(['Killed session "shop".']);
    expect([...c.tmuxFake.sessions.keys()]).toEqual(['blog']);
    expect(await main(['kill', 'shop'], c)).toBe(0);
    expect(c.stdout[1]).toBe('No session running for "shop".');
    expect(await main(['kill', 'nope'], c)).toBe(1);
    expect(await main(['kill'], ctx({ cwd: '/' }))).toBe(1);
  });
});

describe('switch', () => {
  const inside = { PK_CONFIG: configFile, TMUX: '/tmp/x,1,0', TMUX_PANE: '%3' };

  test('running session: inside tmux switches the client', async () => {
    const c = ctx({ env: inside, sessions: { shop: 'dev', scratch: '' }, current: 'shop' });
    expect(await main(['switch', 'scratch'], c)).toBe(0);
    expect(c.tmuxFake.calls).toContainEqual(['display-message', '-p', '-t', '%3', '#{session_name}']);
    expect(c.tmuxFake.calls.at(-1)).toEqual(['switch-client', '-t', '=scratch']);
  });

  test('running session: outside tmux attaches, never asks for the current session', async () => {
    const c = ctx({ sessions: { scratch: '' } });
    expect(await main(['switch', 'scratch'], c)).toBe(0);
    expect(cmds(c)).not.toContain('display-message');
    expect(c.tmuxFake.calls.at(-1)).toEqual(['attach-session', '-t', '=scratch']);
  });

  test('project not running: builds it with the default layout, no prompt', async () => {
    const c = ctx({ env: inside, sessions: { scratch: '' }, current: 'scratch' });
    expect(await main(['switch', 'shop'], c)).toBe(0);
    expect(cmds(c)).toContain('new-session');
    expect(c.tmuxFake.sessions.get('shop')).toBe('dev');
    expect(c.tmuxFake.calls.at(-1)).toEqual(['switch-client', '-t', '=shop']);
  });

  test('current session → message, exit 0', async () => {
    const c = ctx({ env: inside, sessions: { shop: 'dev' }, current: 'shop' });
    expect(await main(['switch', 'shop'], c)).toBe(0);
    expect(c.stdout).toEqual(['Already in session "shop".']);
    expect(cmds(c)).not.toContain('switch-client');
  });

  test('unknown name → exit 1 listing sessions and projects', async () => {
    const c = ctx({ sessions: { scratch: '' } });
    expect(await main(['switch', 'shpo'], c)).toBe(1);
    expect(c.stderr[0]).toBe(
      'pk: Unknown session "shpo". Did you mean "shop"?\nValid sessions: scratch, shop, blog',
    );
  });

  test('no name without a TTY → exit 1', async () => {
    const c = ctx({ sessions: { scratch: '' } });
    expect(await main(['switch'], c)).toBe(1);
    expect(c.stderr[0]).toContain('pk switch <name>');
    expect(c.tmuxFake.calls).toEqual([]);
  });

  test('nothing to offer → message, exit 0', async () => {
    writeFileSync(configFile, '{}');
    const c = ctx({ env: inside, isTTY: true, sessions: { shop: '' }, current: 'shop' });
    expect(await main(['switch'], c)).toBe(0);
    expect(c.stdout[0]).toStartWith('Nothing to switch to');
  });
});

describe('config', () => {
  test('editorCommand', () => {
    expect(editorCommand({})).toEqual(['nvim']);
    expect(editorCommand({ EDITOR: 'code -w' })).toEqual(['code', '-w']);
    expect(editorCommand({ EDITOR: 'vim', VISUAL: 'hx' })).toEqual(['hx']);
  });

  test('checkConfigFile', () => {
    expect(checkConfigFile(configFile)).toEqual([]);
    writeFileSync(configFile, '{"projects": {"ls": {"root": "/", "layouts": {"panes": ["x"]}}}}');
    expect(checkConfigFile(configFile)[0]).toContain('reserved');
  });

  test('runs $EDITOR then validates', async () => {
    const editor = join(tmp, 'fake-editor.sh');
    writeFileSync(editor, '#!/bin/sh\necho "$@" > "$(dirname "$0")/edited"\n');
    chmodSync(editor, 0o755);
    const ok = ctx({ env: { PK_CONFIG: configFile, EDITOR: editor } });
    expect(await main(['config'], ok)).toBe(0);
    expect(ok.stdout).toEqual(['✓ config valid']);
    expect(readFileSync(join(tmp, 'edited'), 'utf8').trim()).toBe(configFile);

    const breaker = join(tmp, 'breaker.sh');
    writeFileSync(breaker, '#!/bin/sh\necho "{ nope" > "$1"\n');
    chmodSync(breaker, 0o755);
    const bad = ctx({ env: { PK_CONFIG: configFile, EDITOR: breaker } });
    expect(await main(['config'], bad)).toBe(1);
    expect(bad.stderr[0]).toContain('Invalid JSON');
    // invalid config before editing still opens the editor
    expect(await main(['config'], ctx({ env: { PK_CONFIG: configFile, EDITOR: editor } }))).toBe(1);

    const missing = ctx({ env: { PK_CONFIG: configFile, EDITOR: join(tmp, 'no-such-editor') } });
    expect(await main(['config'], missing)).toBe(1);
    expect(missing.stderr[0]).toContain('Could not start editor');
  });
});
