import { afterEach, describe, expect, test } from 'bun:test';
import { createDocker, DockerError, formatDockerCommand } from '../../src/docker/client';
import { type Container, parseInspect, planContainers, upContainers } from '../../src/docker/containers';
import { fakeDocker } from '../helpers/fake';

const PATH = process.env.PATH;
afterEach(() => {
  process.env.PATH = PATH;
});

const c = (name: string, running: boolean, ...ports: string[]): Container => ({ name, running, ports });

describe('client', () => {
  test('dry-run prints mutating commands', () => {
    const lines: string[] = [];
    const d = createDocker({ dryRun: true, print: (l) => lines.push(l) });
    expect(d.exec(['start', 'a b'])).toBe('');
    expect(lines).toEqual(["docker start 'a b'"]);
    expect(formatDockerCommand(['stop', 'x'])).toBe('docker stop x');
  });

  test('no docker binary: query → null, exec → DockerError', () => {
    process.env.PATH = '/nonexistent';
    const d = createDocker();
    expect(d.query(['ps'])).toBeNull();
    expect(() => d.exec(['start', 'x'])).toThrow(DockerError);
  });
});

describe('parseInspect', () => {
  test('names, state, published host ports', () => {
    const out = [
      '/db\ttrue\t{"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"5437"},{"HostIp":"::","HostPort":"5437"}]}',
      '/dns\tfalse\t{"53/udp":[{"HostIp":"","HostPort":"53"}],"80/tcp":[{"HostIp":"","HostPort":""}],"81":null}',
      '/bare\tfalse\tnull',
      '/odd\tfalse\tnot json',
      '',
    ].join('\n');
    expect(parseInspect(out)).toEqual([
      c('db', true, '5437/tcp'),
      c('dns', false, '53/udp'),
      c('bare', false),
      c('odd', false),
    ]);
  });
});

describe('planContainers', () => {
  const all = [
    c('shop-db', false, '5432/tcp'),
    c('shop-redis', true, '6379/tcp'),
    c('blog-db', true, '5432/tcp', '8080/tcp'),
    c('other', true, '9000/tcp'),
    c('blog-redis', true, '6379/tcp'),
  ];

  test('stops only running containers on ports a stopped wanted container needs', () => {
    expect(planContainers(['shop-db', 'shop-redis', 'nope', 'shop-db'], all)).toEqual({
      missing: ['nope'],
      stop: [{ name: 'blog-db', ports: ['5432/tcp'] }],
      start: ['shop-db'],
      running: ['shop-redis'],
    });
  });

  test('everything running → nothing to do', () => {
    expect(planContainers(['shop-redis'], all)).toEqual({
      missing: [],
      stop: [],
      start: [],
      running: ['shop-redis'],
    });
  });
});

describe('upContainers', () => {
  const log = () => {
    const out: string[] = [];
    const warn: string[] = [];
    return { out, warn, report: { out: (t: string) => out.push(t), warn: (t: string) => warn.push(t) } };
  };

  test('nothing wanted: docker is never asked', () => {
    const d = fakeDocker([], true);
    expect(upContainers(d, [], log().report)).toBe(true);
    expect(d.calls).toEqual([]);
  });

  test('stops blockers, then starts', () => {
    const d = fakeDocker([c('a', false, '5432/tcp'), c('b', true, '5432/tcp'), c('x', false)]);
    const l = log();
    expect(upContainers(d, ['a', 'x'], l.report)).toBe(true);
    expect(d.calls.filter((a) => a[0] === 'stop' || a[0] === 'start')).toEqual([
      ['stop', 'b'],
      ['start', 'a', 'x'],
    ]);
    expect(l.out).toEqual(['Stopping b (blocks 5432/tcp)', 'Starting a, x']);
    expect(d.containers.map((x) => x.running)).toEqual([true, false, true]);
  });

  test('docker down / no containers at all / missing / failing start', () => {
    let l = log();
    expect(upContainers(fakeDocker([], true), ['a'], l.report)).toBe(false);
    expect(l.warn[0]).toContain('docker is not installed');

    l = log();
    expect(upContainers(fakeDocker([]), ['a'], l.report)).toBe(false);
    expect(l.warn).toEqual(['No such container: a']);

    l = log();
    expect(upContainers(fakeDocker([c('broken', false)]), ['broken'], l.report)).toBe(false);
    expect(l.warn).toEqual(['docker start failed: boom']);
  });

  test('unexpected errors propagate', () => {
    const d = fakeDocker([c('a', false)]);
    d.exec = () => {
      throw new Error('bug');
    };
    expect(() => upContainers(d, ['a'], log().report)).toThrow('bug');
  });
});
