import { readFileSync, writeFileSync } from 'node:fs';
import * as p from '@clack/prompts';
import { configPath, parseJsonc } from '../config/load';
import { loadWorkspace } from '../config/local';
import type { Layout, Pane } from '../config/schema';
import type { Context } from '../context';
import { PkError } from '../util/errors';
import { findProjectByCwd, resolvePath, tildify } from '../util/paths';
import { unknownMessage } from '../util/suggest';
import {
  addLayouts,
  detectScripts,
  type ExistingPane,
  type LayoutDraft,
  orShell,
  pickContainers,
  pickPanes,
  type ScriptCandidate,
  setAt,
} from './add';
import { configCommand } from './config';
import { projectRoots } from './open';

/** Index of the detected script a pane runs (same command, same directory). */
export function matchScript(
  pane: Pane,
  candidates: readonly ScriptCandidate[],
  root: string,
  home: string,
): number | undefined {
  const { cmd, cwd } = typeof pane === 'string' ? { cmd: pane, cwd: undefined } : pane;
  if (cmd === undefined) return undefined;
  const dir = resolvePath(cwd ?? '.', root, home);
  const i = candidates.findIndex((c) => c.cmd === cmd && resolvePath(c.dir || '.', root, home) === dir);
  return i < 0 ? undefined : i;
}

/**
 * `pk edit [project]`: the `pk add` dialog for an existing project, prefilled with its panes.
 * Writes to the `.panekiller` file when the project comes from one, else to the user config.
 */
export async function editCommand(ctx: Context, project: string | undefined): Promise<number> {
  const {
    config,
    base,
    projectId: id,
    local,
  } = loadWorkspace(ctx, project, (c, b) => findProjectByCwd(ctx.cwd, projectRoots(c, ctx.home, b)));
  if (!id) {
    // `pk edit` used to open the config; keep that outside projects, but point to the new name
    ctx.err(
      `No project contains ${ctx.cwd}; opening the config. Use pk config for that, pk add to add this directory.`,
    );
    return configCommand(ctx);
  }
  const entry = config.projects[id];
  if (!entry) throw new PkError(unknownMessage('project', id, Object.keys(config.projects)));

  const path = local?.path ?? configPath(ctx.env, ctx.home);
  const text = readFileSync(path, 'utf8');
  const at = local ? [] : ['projects', id];
  const root = resolvePath(entry.root, base, ctx.home);
  const candidates = detectScripts(root);
  const single = !Array.isArray(entry.layouts);
  const old: Layout[] = Array.isArray(entry.layouts) ? entry.layouts : [entry.layouts];

  p.intro(`pk edit ${id}`);
  const layouts: LayoutDraft[] = [];
  for (const l of old) {
    const existing: ExistingPane[] = l.panes.map((pane) => ({
      pane,
      match: matchScript(pane, candidates, root, ctx.home),
    }));
    const message = single ? 'Panes (space to toggle)' : `Panes for "${l.id}"`;
    layouts.push({ id: l.id ?? 'dev', panes: await pickPanes(candidates, root, message, existing) });
  }
  await addLayouts(layouts, candidates, root, !single);
  const before = entry.containers ?? [];
  const containers = await pickContainers(ctx.docker({ dryRun: false }), before);

  let out = text;
  if (layouts.length === old.length) {
    // only the panes change: everything else (env, editor, comments) stays untouched
    layouts.forEach((l, i) => {
      out = setAt(out, [...at, 'layouts', ...(single ? [] : [i]), 'panes'], orShell(l.panes));
    });
  } else {
    const next = layouts.map((l, i) => {
      const { id: _id, panes: _panes, ...rest } = old[i] ?? { panes: [] };
      return { id: l.id, ...rest, panes: orShell(l.panes) };
    });
    out = setAt(out, [...at, 'layouts'], next);
    if (single) out = setAt(out, [...at, 'default'], layouts[0]?.id);
  }
  if (containers && containers.join('\n') !== before.join('\n')) {
    out = setAt(out, [...at, 'containers'], containers.length ? containers : undefined);
  }
  writeFileSync(path, out);
  const parsed = parseJsonc(out, path) as { projects?: Record<string, unknown> };
  const updated = local ? parsed : parsed.projects?.[id];
  p.note(JSON.stringify({ [id]: updated }, null, 2), `Updated ${tildify(path, ctx.home)}`);
  p.outro(`Run it: pk ${id} (--fresh to rebuild a running session)`);
  return 0;
}
