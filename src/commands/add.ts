import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import * as p from '@clack/prompts';
import { applyEdits, modify } from 'jsonc-parser';
import { loadConfig } from '../config/load';
import { ID_PATTERN, type Pane, RESERVED_IDS } from '../config/schema';
import type { Context } from '../context';
import type { Docker } from '../docker/client';
import { listContainers } from '../docker/containers';
import { isInside, tildify } from '../util/paths';
import { cancelled } from './prompt';

export type ScriptCandidate = {
  /** Directory relative to the root, '' for the root itself. */
  dir: string;
  script: string;
  cmd: string;
  name: string;
};

type PackageJson = { name?: string; scripts?: Record<string, string>; workspaces?: unknown };

function readPackage(dir: string): PackageJson | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson;
  } catch {
    return undefined;
  }
}

export function runner(root: string): string {
  if (existsSync(join(root, 'bun.lock')) || existsSync(join(root, 'bun.lockb'))) return 'bun run';
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm run';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  return 'npm run';
}

function workspacePatterns(pkg: PackageJson | undefined): string[] {
  const ws = pkg?.workspaces;
  const list = Array.isArray(ws) ? ws : (ws as { packages?: unknown } | undefined)?.packages;
  const patterns = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  return [...new Set([...patterns, 'apps/*', 'packages/*'])];
}

/** Expands `dir/*` and literal directories (relative to root). Other globs are not supported. */
function expandPattern(root: string, pattern: string): string[] {
  const clean = pattern.replace(/\/+$/, '');
  if (!clean.endsWith('/*')) return existsSync(join(root, clean, 'package.json')) ? [clean] : [];
  const parent = clean.slice(0, -2);
  const abs = join(root, parent);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((d) => statSync(join(abs, d)).isDirectory() && existsSync(join(abs, d, 'package.json')))
    .sort()
    .map((d) => (parent ? `${parent}/${d}` : d));
}

export const isDevScript = (name: string): boolean => /^dev(\b|[:_-]|$)/.test(name);

/** Finds all scripts in the root package.json and in workspace packages. */
export function detectScripts(root: string): ScriptCandidate[] {
  const run = runner(root);
  const rootPkg = readPackage(root);
  const dirs = ['', ...workspacePatterns(rootPkg).flatMap((pat) => expandPattern(root, pat))];
  const out: ScriptCandidate[] = [];
  for (const dir of [...new Set(dirs)]) {
    const pkg = dir ? readPackage(join(root, dir)) : rootPkg;
    for (const script of Object.keys(pkg?.scripts ?? {})) {
      const name = isDevScript(script)
        ? script.replace(/^dev[:_-]?/, '') || (dir ? basename(dir) : 'dev')
        : script;
      out.push({ dir, script, cmd: `${run} ${script}`, name });
    }
  }
  return out;
}

export type PaneEntry = Pane;

export function paneEntry(c: ScriptCandidate): PaneEntry {
  return { name: c.name, cmd: c.cmd, ...(c.dir && { cwd: c.dir }) };
}

export type LayoutDraft = { id: string; panes: PaneEntry[] };

/** Project entry: a single layout object, or an array + default when there are several. */
export const orShell = (panes: PaneEntry[]): PaneEntry[] => (panes.length ? panes : [{ name: 'shell' }]);

export function buildEntry(
  root: string,
  layouts: LayoutDraft[],
  containers: readonly string[] = [],
): Record<string, unknown> {
  const base = { root, ...(containers.length && { containers: [...containers] }) };
  if (layouts.length <= 1) return { ...base, layouts: { panes: orShell(layouts[0]?.panes ?? []) } };
  return {
    ...base,
    default: layouts[0]?.id,
    layouts: layouts.map((l) => ({ id: l.id, panes: orShell(l.panes) })),
  };
}

/** Sets the value at `path` keeping comments and formatting elsewhere. */
export function setAt(text: string, path: (string | number)[], value: unknown): string {
  const edits = modify(text, path, value, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' },
  });
  return applyEdits(text, edits);
}

/** Inserts `projects.<id>` keeping existing comments and formatting. */
export function insertProject(text: string, id: string, entry: unknown): string {
  return setAt(text, ['projects', id], entry);
}

/** How `root` is written: relative when under the config dir, else with `~`. */
export function rootFor(dir: string, configDir: string, home: string): string {
  return isInside(dir, configDir) && dir !== configDir ? relative(configDir, dir) : tildify(dir, home);
}

export function suggestId(dir: string): string {
  return (
    basename(dir)
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^[^a-z0-9]+/, '') || 'project'
  );
}

export function validateId(id: string, existing: readonly string[]): string | undefined {
  if (!ID_PATTERN.test(id)) return 'Use lowercase letters, digits, - and _ (start with a letter or digit).';
  if ((RESERVED_IDS as readonly string[]).includes(id)) return `"${id}" is reserved.`;
  if (existing.includes(id)) return `"${id}" already exists.`;
  return undefined;
}

/** A pane already in the config; `match` is the index of the detected script it runs, if any. */
export type ExistingPane = { pane: Pane; match: number | undefined };

const paneLabel = (pane: Pane): string => (typeof pane === 'string' ? pane : (pane.cmd ?? 'shell'));

/**
 * Multiselect over detected scripts plus existing panes that match none of them.
 * Without existing panes dev* scripts are preselected, otherwise exactly the existing ones.
 * Kept panes come first in their old order (unchanged, so env/name survive), new picks after.
 */
export async function pickPanes(
  candidates: ScriptCandidate[],
  root: string,
  message: string,
  existing: ExistingPane[] = [],
): Promise<PaneEntry[]> {
  if (!candidates.length && !existing.length) {
    const cmd = cancelled(await p.text({ message: `${message} (no scripts found; empty = plain shell)` }));
    return cmd?.trim() ? [cmd.trim()] : [];
  }
  const extra = existing.filter((e) => e.match === undefined);
  const initialValues = existing.length
    ? [
        ...existing.flatMap((e) => (e.match === undefined ? [] : [e.match])),
        ...extra.map((_, i) => candidates.length + i),
      ]
    : candidates.flatMap((c, i) => (isDevScript(c.script) ? [i] : []));
  const picked = new Set(
    cancelled(
      await p.multiselect({
        message,
        required: false,
        initialValues: [...new Set(initialValues)],
        options: [
          ...candidates.map((c, i) => ({
            value: i,
            label: c.cmd,
            hint: c.dir ? relative(root, join(root, c.dir)) : 'root',
          })),
          ...extra.map((e, i) => ({
            value: candidates.length + i,
            label: paneLabel(e.pane),
            hint: 'from config',
          })),
        ],
      }),
    ),
  );
  const kept = existing.filter((e) => picked.has(e.match ?? candidates.length + extra.indexOf(e)));
  const added = candidates.flatMap((c, i) =>
    picked.has(i) && !existing.some((e) => e.match === i) ? [paneEntry(c)] : [],
  );
  return [...kept.map((e) => e.pane), ...added];
}

/**
 * "Add another layout?" loop. The first time, a lone unnamed layout gets an id
 * (`named` = it already has a real one).
 */
export async function addLayouts(
  layouts: LayoutDraft[],
  candidates: ScriptCandidate[],
  root: string,
  named = false,
): Promise<void> {
  while (cancelled(await p.confirm({ message: 'Add another layout?', initialValue: false }))) {
    const first = layouts[0];
    if (layouts.length === 1 && first && !named) {
      first.id = cancelled(
        await p.text({
          message: 'Id of the first layout',
          initialValue: first.id,
          validate: (v) => validateId(v ?? '', []),
        }),
      );
    }
    named = true;
    const taken = layouts.map((l) => l.id);
    const lid = cancelled(
      await p.text({ message: 'Layout id', validate: (v) => validateId(v ?? '', taken) }),
    );
    layouts.push({ id: lid, panes: await pickPanes(candidates, root, `Panes for "${lid}"`) });
  }
}

/**
 * Multiselect over all docker containers (plus configured ones docker doesn't know), `existing` preselected.
 * Undefined when there is nothing to offer (no docker, no containers): nothing is asked then.
 */
export async function pickContainers(
  docker: Docker,
  existing: readonly string[] = [],
): Promise<string[] | undefined> {
  const all = listContainers(docker) ?? [];
  const extra = existing.filter((n) => !all.some((c) => c.name === n));
  if (!all.length && !extra.length) return undefined;
  return cancelled(
    await p.multiselect({
      message: 'Docker containers to start with it (stops others on the same ports)',
      required: false,
      initialValues: [...existing],
      options: [
        ...all.map((c) => ({
          value: c.name,
          label: c.name,
          hint: `${c.running ? 'running' : 'stopped'}${c.ports.length ? `, ${c.ports.join(' ')}` : ''}`,
        })),
        ...extra.map((n) => ({ value: n, label: n, hint: 'not found' })),
      ],
    }),
  );
}

export async function addCommand(ctx: Context): Promise<number> {
  const { config, path, text } = loadConfig({ env: ctx.env, home: ctx.home, notice: ctx.err });
  const existing = Object.keys(config.projects);
  const candidates = detectScripts(ctx.cwd);

  p.intro('pk add');
  const id = cancelled(
    await p.text({
      message: 'Project id',
      initialValue: suggestId(ctx.cwd),
      validate: (v) => validateId(v ?? '', existing),
    }),
  );
  const layouts: LayoutDraft[] = [
    { id: 'dev', panes: await pickPanes(candidates, ctx.cwd, 'Panes (space to toggle)') },
  ];
  await addLayouts(layouts, candidates, ctx.cwd);
  const containers = await pickContainers(ctx.docker({ dryRun: false }));

  const entry = buildEntry(rootFor(ctx.cwd, dirname(path), ctx.home), layouts, containers);
  writeFileSync(path, insertProject(text, id, entry));
  p.note(JSON.stringify({ [id]: entry }, null, 2), `Added to ${tildify(path, ctx.home)}`);
  p.outro(`Run it: pk ${id}`);
  return 0;
}
