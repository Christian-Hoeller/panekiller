import { loadWorkspace } from '../config/local';
import { layoutIds, resolve, sessionName } from '../config/resolve';
import type { Config } from '../config/schema';
import type { Context } from '../context';
import { currentSession, sessionLayout } from '../tmux/session';
import { PkError } from '../util/errors';
import { findProjectByCwd } from '../util/paths';
import { projectRoots, startContainers } from './open';

/**
 * `pk up [project]`: start the project's containers again, e.g. after another session took their ports.
 * Without a project: the pk session this shell runs in (with its running layout), else the project of cwd.
 */
export function upCommand(ctx: Context, cmd: { project?: string; dryRun: boolean }): number {
  const tmux = ctx.tmux({ dryRun: false });
  const current =
    cmd.project === undefined && ctx.env.TMUX ? currentSession(tmux, ctx.env.TMUX_PANE) : undefined;
  const fromCwd = (c: Config, b: string) => findProjectByCwd(ctx.cwd, projectRoots(c, ctx.home, b));
  let ws = loadWorkspace(ctx, cmd.project ?? current, fromCwd);
  // a tmux session that isn't a pk project (project ids are valid session names as they are): use cwd
  if (current !== undefined && !ws.config.projects[current]) ws = loadWorkspace(ctx, undefined, fromCwd);
  const { config, base, projectId } = ws;
  if (!projectId) throw new PkError(`No project contains ${ctx.cwd}. Usage: pk up <project>`);

  const project = config.projects[projectId];
  const running = project ? sessionLayout(tmux, sessionName(projectId)) : undefined;
  const layout = running && project && layoutIds(project).includes(running) ? running : undefined;
  const resolved = resolve(config, projectId, layout, { home: ctx.home, exists: ctx.exists, base });
  if (!resolved.containers.length) {
    ctx.out(`No containers configured for "${projectId}" (layout ${resolved.layoutId}).`);
    return 0;
  }
  const ok = startContainers(ctx, resolved.containers, cmd.dryRun);
  if (ok && !cmd.dryRun) ctx.out(`Containers up: ${resolved.containers.join(', ')}`);
  return ok ? 0 : 1;
}
