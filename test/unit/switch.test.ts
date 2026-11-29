import { describe, expect, test } from 'bun:test';
import { resolveTarget, type SwitchTarget, switchEntries } from '../../src/commands/switch';
import { configSchema } from '../../src/config/schema';

const config = configSchema.parse({
  projects: {
    shop: { root: '~/shop', layouts: { panes: ['x'] } },
    blog: { root: '~/blog', layouts: { panes: ['x'] } },
  },
});

const running = (entries: Record<string, string>) => new Map(Object.entries(entries));

type EntryCase = { name: string; running: Record<string, string>; current?: string; want: string[][] };
type TargetCase = { name: string; running: Record<string, string>; want: SwitchTarget };

describe('switchEntries', () => {
  test.each<EntryCase>([
    {
      name: 'nothing running: only projects',
      running: {},
      want: [
        ['shop', 'not running'],
        ['blog', 'not running'],
      ],
    },
    {
      name: 'running first (in given order), pk vs plain sessions, current marked',
      running: { scratch: '', shop: 'dev', notes: '' },
      current: 'notes',
      want: [
        ['scratch', 'tmux session'],
        ['shop', 'layout dev'],
        ['notes', 'current'],
        ['blog', 'not running'],
      ],
    },
    {
      name: 'current pk session',
      running: { blog: 'default' },
      current: 'blog',
      want: [
        ['blog', 'current'],
        ['shop', 'not running'],
      ],
    },
  ])('$name', (t) => {
    const got = switchEntries(config, running(t.running), t.current);
    expect(got.map((e) => [e.name, e.hint])).toEqual(t.want);
    expect(got.filter((e) => e.running).map((e) => e.name)).toEqual(Object.keys(t.running));
  });

  test('no projects configured', () => {
    expect(switchEntries(configSchema.parse({}), running({ x: '' }), 'x')).toEqual([
      { name: 'x', hint: 'current', running: true },
    ]);
  });
});

describe('resolveTarget', () => {
  test.each<TargetCase>([
    { name: 'shop', running: { shop: 'dev' }, want: { kind: 'session', session: 'shop' } },
    { name: 'scratch', running: { scratch: '' }, want: { kind: 'session', session: 'scratch' } },
    { name: 'blog', running: { shop: 'dev' }, want: { kind: 'project', id: 'blog', session: 'blog' } },
    {
      name: 'nope',
      running: { scratch: '', shop: 'dev' },
      want: { kind: 'unknown', candidates: ['scratch', 'shop', 'blog'] },
    },
    { name: 'nope', running: {}, want: { kind: 'unknown', candidates: ['shop', 'blog'] } },
  ])('$name with $running', (t) => {
    expect(resolveTarget(t.name, config, running(t.running))).toEqual(t.want);
  });
});
