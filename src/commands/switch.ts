import * as p from '@clack/prompts';
import { loadConfig } from '../config/load';
import { sessionName } from '../config/resolve';
import type { Config } from '../config/schema';
import type { Context } from '../context';
import { currentSession, enterSession, runningSessions } from '../tmux/session';
import { PkError } from '../util/errors';
import { unknownMessage } from '../util/suggest';
import { openCommand } from './open';
import { cancelled } from './prompt';

export type SwitchEntry = { name: string; hint: string; running: boolean };

export type SwitchTarget =
  | { kind: 'session'; session: string }
  | { kind: 'project'; id: string; session: string }
  | { kind: 'unknown'; candidates: string[] };

/** Running sessions first (in `running` order), then configured projects that aren't running. */
export function switchEntries(
  config: Config,
  running: Map<string, string>,
  current: string | undefined,
): SwitchEntry[] {
  const sessions = [...running].map(([name, layout]) => ({
    name,
    hint: name === current ? 'current' : layout ? `layout ${layout}` : 'tmux session',
    running: true,
  }));
  const projects = Object.keys(config.projects)
    .filter((id) => !running.has(sessionName(id)))
    .map((id) => ({ name: id, hint: 'not running', running: false }));
  return [...sessions, ...projects];
}

/** A running session with exactly that name wins over a project id. */
export function resolveTarget(name: string, config: Config, running: Map<string, string>): SwitchTarget {
  if (running.has(name)) return { kind: 'session', session: name };
  if (config.projects[name]) return { kind: 'project', id: name, session: sessionName(name) };
  return { kind: 'unknown', candidates: switchEntries(config, running, undefined).map((e) => e.name) };
}

async function pick(entries: SwitchEntry[], current: string | undefined): Promise<string> {
  const initial = entries.find((e) => e.running && e.name !== current) ?? entries[0];
  return cancelled(
    await p.autocomplete({
      message: 'Switch to',
      options: entries.map((e) => ({ value: e.name, label: e.name, hint: e.hint })),
      ...(initial && { initialValue: initial.name }),
      filter: (search, o) => (o.label ?? '').toLowerCase().includes(search.toLowerCase()),
    }),
  );
}

export async function switchCommand(ctx: Context, cmd: { name?: string; dryRun: boolean }): Promise<number> {
  if (cmd.name === undefined && !ctx.isTTY) {
    throw new PkError('No terminal to show the picker in. Pass a name: pk switch <name>');
  }
  const { config } = loadConfig({ env: ctx.env, home: ctx.home, notice: ctx.err });
  const tmux = ctx.tmux({ dryRun: cmd.dryRun });
  const inside = Boolean(ctx.env.TMUX);
  const running = runningSessions(tmux);
  const current = inside ? currentSession(tmux, ctx.env.TMUX_PANE) : undefined;

  let name = cmd.name;
  if (name === undefined) {
    const entries = switchEntries(config, running, current);
    if (!entries.some((e) => e.name !== current)) {
      ctx.out('Nothing to switch to: no other running session and no projects configured.');
      return 0;
    }
    name = await pick(entries, current);
  }

  const target = resolveTarget(name, config, running);
  if (target.kind === 'unknown') throw new PkError(unknownMessage('session', name, target.candidates));
  if (target.session === current) {
    ctx.out(`Already in session "${target.session}".`);
    return 0;
  }
  if (target.kind === 'session') {
    enterSession(tmux, target.session, inside);
    return 0;
  }
  return openCommand(ctx, {
    project: target.id,
    flags: { attach: true, fresh: false, dryRun: cmd.dryRun, detached: false, containers: true },
  });
}
