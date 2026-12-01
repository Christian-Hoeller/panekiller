import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJsonc } from '../../src/config/load';
import { type FakeContext, fakeContext } from '../helpers/fake';

// Scripted @clack/prompts: each prompt pops the next answer, CANCEL simulates Ctrl-C.
type Opts = Record<string, unknown>;
const CANCEL = Symbol('cancel');
const calls: { fn: string; opts: Opts }[] = [];
let answers: unknown[] = [];
const prompt = (fn: string) => async (opts: Opts) => {
  calls.push({ fn, opts });
  if (!answers.length) throw new Error(`unexpected ${fn} prompt: ${String(opts.message)}`);
  return answers.shift();
};
const log = (fn: string) => (msg: unknown) => calls.push({ fn, opts: { message: msg } });
mock.module('@clack/prompts', () => ({
  text: prompt('text'),
  multiselect: prompt('multiselect'),
  confirm: prompt('confirm'),
  autocomplete: prompt('autocomplete'),
  isCancel: (v: unknown) => v === CANCEL,
  intro: log('intro'),
  outro: log('outro'),
  note: log('note'),
  cancel: log('cancel'),
}));
const { main } = await import('../../src/main');

const tmp = mkdtempSync(join(tmpdir(), 'pk-prompts-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const configFile = join(tmp, 'config.json');
const app = join(tmp, 'projects', 'my-app');
const bare = join(tmp, 'projects', 'bare');
mkdirSync(join(app, 'apps', 'web'), { recursive: true });
mkdirSync(bare, { recursive: true });
writeFileSync(join(app, 'bun.lock'), '');
writeFileSync(join(app, 'package.json'), JSON.stringify({ scripts: { dev: 'x', build: 'x' } }));
writeFileSync(join(app, 'apps', 'web', 'package.json'), JSON.stringify({ scripts: { dev: 'x' } }));

const CONFIG = `{
  // keep me
  "projects": { "shop": { "root": "~/shop", "layouts": { "panes": ["x"] } } }
}
`;

beforeEach(() => {
  writeFileSync(configFile, CONFIG);
  calls.length = 0;
  answers = [];
});

function ctx(over: Parameters<typeof fakeContext>[0] = {}): FakeContext {
  return fakeContext({ env: { PK_CONFIG: configFile }, home: tmp, cwd: app, isTTY: true, ...over });
}

const projects = () => (parseJsonc(readFileSync(configFile, 'utf8')) as { projects: Opts }).projects;
const asked = (fn: string) => calls.filter((c) => c.fn === fn).map((c) => c.opts);
const validator = (opts: Opts | undefined) => opts?.validate as (v: string | undefined) => string | undefined;

describe('pk add', () => {
  test('single layout from detected scripts, dev* preselected, comments kept', async () => {
    answers = ['my-app', [0, 2], false];
    expect(await main(['add'], ctx())).toBe(0);

    const [id] = asked('text');
    expect(id?.initialValue).toBe('my-app');
    expect(validator(id)('shop')).toBe('"shop" already exists.');
    expect(validator(id)(undefined)).toContain('lowercase');

    const [pick] = asked('multiselect');
    expect(pick?.initialValues).toEqual([0, 2]);
    expect((pick?.options as Opts[] | undefined)?.map((o) => [o.label, o.hint])).toEqual([
      ['bun run dev', 'root'],
      ['bun run build', 'root'],
      ['bun run dev', 'apps/web'],
    ]);

    expect(readFileSync(configFile, 'utf8')).toContain('// keep me');
    expect(projects()['my-app']).toEqual({
      root: 'projects/my-app',
      layouts: {
        panes: [
          { name: 'dev', cmd: 'bun run dev' },
          { name: 'web', cmd: 'bun run dev', cwd: 'apps/web' },
        ],
      },
    });
    expect(asked('outro')[0]?.message).toBe('Run it: pk my-app');
  });

  test('several layouts: renames the first, default is the first', async () => {
    answers = ['my-app', [0], true, 'full', 'web', [2], true, 'none', [], false];
    expect(await main(['add'], ctx())).toBe(0);

    const texts = asked('text');
    expect(texts.map((t) => t.message)).toEqual([
      'Project id',
      'Id of the first layout',
      'Layout id',
      'Layout id',
    ]);
    expect(validator(texts[2])('full')).toBe('"full" already exists.');
    expect(asked('multiselect')[1]?.message).toBe('Panes for "web"');

    expect(projects()['my-app']).toEqual({
      root: 'projects/my-app',
      default: 'full',
      layouts: [
        { id: 'full', panes: [{ name: 'dev', cmd: 'bun run dev' }] },
        { id: 'web', panes: [{ name: 'web', cmd: 'bun run dev', cwd: 'apps/web' }] },
        { id: 'none', panes: [{ name: 'shell' }] },
      ],
    });
  });

  test('no scripts: free-text command, empty → shell pane', async () => {
    answers = ['bare', '  make run ', false];
    expect(await main(['add'], ctx({ cwd: bare }))).toBe(0);
    expect(asked('multiselect')).toEqual([]);
    expect(projects().bare).toEqual({ root: 'projects/bare', layouts: { panes: ['make run'] } });

    answers = ['bare2', '', false];
    expect(await main(['add'], ctx({ cwd: bare }))).toBe(0);
    expect(projects().bare2).toEqual({ root: 'projects/bare', layouts: { panes: [{ name: 'shell' }] } });
  });

  test('cancel → "Cancelled.", exit 0, config untouched', async () => {
    answers = ['my-app', CANCEL];
    const c = ctx();
    expect(await main(['add'], c)).toBe(0);
    expect(asked('cancel')[0]?.message).toBe('Cancelled.');
    expect(c.stderr).toEqual([]);
    expect(readFileSync(configFile, 'utf8')).toBe(CONFIG);
  });
});

describe('pk switch picker', () => {
  const inside = { PK_CONFIG: configFile, TMUX: '/tmp/x,1,0', TMUX_PANE: '%3' };

  test('lists sessions then projects, preselects first other running session', async () => {
    answers = ['scratch'];
    const c = ctx({ env: inside, sessions: { shop: 'default', scratch: '' }, current: 'shop' });
    expect(await main(['switch'], c)).toBe(0);

    const [opts] = asked('autocomplete');
    expect(opts?.initialValue).toBe('scratch');
    const options = opts?.options as Opts[];
    expect(options.map((o) => [o.value, o.hint])).toEqual([
      ['shop', 'current'],
      ['scratch', 'tmux session'],
    ]);
    const filter = opts?.filter as (search: string, o: Opts) => boolean;
    expect(options.filter((o) => filter('SCR', o)).map((o) => o.value)).toEqual(['scratch']);
    expect(filter('x', {})).toBe(false);
    expect(c.tmuxFake.calls.at(-1)).toEqual(['switch-client', '-t', '=scratch']);
  });

  test('nothing running: preselects the first project and builds it', async () => {
    answers = ['shop'];
    const c = ctx({ cwd: tmp });
    expect(await main(['switch'], c)).toBe(0);
    expect(asked('autocomplete')[0]?.initialValue).toBe('shop');
    expect(c.tmuxFake.sessions.has('shop')).toBe(true);
  });

  test('cancel → exit 0, no tmux changes', async () => {
    answers = [CANCEL];
    const c = ctx({ sessions: { scratch: '' } });
    expect(await main(['switch'], c)).toBe(0);
    expect(c.tmuxFake.calls.map((a) => a[0])).toEqual(['list-sessions']);
  });
});
