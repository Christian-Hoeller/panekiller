import type { Context } from '../../src/context';
import { type Docker, DockerError, formatDockerCommand } from '../../src/docker/client';
import type { Container } from '../../src/docker/containers';
import type { Tmux } from '../../src/tmux/client';

export type FakeTmux = Tmux & { calls: string[][]; sessions: Map<string, string> };

/** In-memory tmux: records every call, knows which sessions exist, their @pk_layout and the current one. */
export function fakeTmux(sessions: Record<string, string> = {}, current?: string): FakeTmux {
  const state = new Map(Object.entries(sessions));
  const calls: string[][] = [];
  let id = 0;
  const name = (t: string | undefined) => (t ?? '').replace(/^=/, '').replace(/:$/, '');
  const target = (args: string[]) => name(args[args.indexOf('-t') + 1]);
  return {
    calls,
    sessions: state,
    query(args) {
      calls.push(args);
      const [cmd] = args;
      if (cmd === 'has-session') return state.has(target(args)) ? '' : null;
      if (cmd === 'show-options') return state.get(target(args)) ?? null;
      if (cmd === 'display-message') return current === undefined ? null : `${current}\n`;
      if (cmd === 'list-sessions') {
        return state.size ? [...state].map(([n, l]) => `${n}\t${l}`).join('\n') : null;
      }
      return '';
    },
    exec(args) {
      calls.push(args);
      const [cmd] = args;
      if (cmd === 'new-session') state.set(args[args.indexOf('-s') + 1] ?? '', '');
      if (cmd === 'set-option' && args.includes('@pk_layout')) {
        state.set(target(args), args.at(-1) ?? '');
      }
      if (cmd === 'kill-session') state.delete(target(args));
      return args.includes('-P') ? `%${id++}\n` : '';
    },
    interactive(args) {
      calls.push(args);
    },
  };
}

export type FakeDocker = Docker & { calls: string[][]; containers: Container[] };

/**
 * In-memory docker: `ps`/`inspect` answer from `containers`, `stop`/`start` flip `running`.
 * `down` = no docker (queries return null). Starting a container named `broken` fails.
 */
export function fakeDocker(containers: Container[] = [], down = false): FakeDocker {
  const state = containers.map((c) => ({ ...c }));
  const calls: string[][] = [];
  return {
    calls,
    containers: state,
    query(args) {
      calls.push(args);
      if (down) return null;
      if (args[0] === 'ps') return state.map((c) => `${c.name}\n`).join('');
      if (args[0] === 'inspect') {
        return state
          .filter((c) => args.includes(c.name))
          .map((c) => {
            const bindings = Object.fromEntries(
              c.ports.map((p) => {
                const [port, proto] = p.split('/');
                return [`1${port}/${proto}`, [{ HostIp: '', HostPort: port }]];
              }),
            );
            return `/${c.name}\t${c.running}\t${JSON.stringify(bindings)}\n`;
          })
          .join('');
      }
      return '';
    },
    exec(args) {
      calls.push(args);
      const [cmd, ...names] = args;
      if (cmd === 'start' && names.includes('broken')) throw new DockerError('docker start failed: boom');
      for (const c of state) if (names.includes(c.name)) c.running = cmd === 'start';
      return '';
    },
  };
}

export type FakeContext = Context & {
  stdout: string[];
  stderr: string[];
  tmuxFake: FakeTmux;
  dockerFake: FakeDocker;
  answers: string[];
};

export function fakeContext(
  over: Partial<Context> & {
    sessions?: Record<string, string>;
    current?: string;
    answers?: string[];
    containers?: Container[];
    dockerDown?: boolean;
  } = {},
): FakeContext {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const tmuxFake = fakeTmux(over.sessions, over.current);
  const dockerFake = fakeDocker(over.containers, over.dockerDown);
  const answers = [...(over.answers ?? [])];
  const { sessions: _s, current: _c, answers: _a, containers: _ct, dockerDown: _d, ...rest } = over;
  return {
    env: {},
    cwd: '/',
    home: '/home/u',
    isTTY: false,
    size: { cols: 200, lines: 50 },
    out: (t) => stdout.push(t),
    err: (t) => stderr.push(t),
    exists: () => true,
    tmux: () => tmuxFake,
    // dry-run: queries hit the fake, mutations are printed like the real client does
    docker: ({ dryRun }) =>
      dryRun
        ? {
            query: dockerFake.query,
            exec: (a) => {
              stdout.push(formatDockerCommand(a));
              return '';
            },
          }
        : dockerFake,
    ask: async () => answers.shift() ?? '',
    ...rest,
    stdout,
    stderr,
    tmuxFake,
    dockerFake,
    answers,
  };
}
