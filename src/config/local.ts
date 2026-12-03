import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';
import type { Context } from '../context';
import { PkError } from '../util/errors';
import { loadConfig, parseJsonc } from './load';
import { type Config, formatIssues, ID_PATTERN, localProjectSchema, type Project } from './schema';

/** Project-local config file name. */
export const LOCAL_FILE = '.panekiller';

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Nearest `.panekiller` in `cwd` or any parent directory. */
export function findLocalFile(cwd: string, fileExists: (p: string) => boolean = isFile): string | undefined {
  let dir = resolvePath(cwd);
  for (;;) {
    const candidate = join(dir, LOCAL_FILE);
    if (fileExists(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Session/project id derived from a directory name: lowercased, anything outside [a-z0-9-_] becomes "-". */
export function idFromDir(dir: string): string {
  const id = basename(dir)
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^[-_]+|-+$/g, '');
  return ID_PATTERN.test(id) ? id : 'project';
}

export type LocalProject = { id: string; project: Project; path: string; dir: string };

/** Reads and validates a `.panekiller` file. `root` defaults to the file's directory. */
export function loadLocalProject(
  path: string,
  read: (p: string) => string = (p) => readFileSync(p, 'utf8'),
): LocalProject {
  const r = localProjectSchema.safeParse(parseJsonc(read(path), path));
  if (!r.success)
    throw new PkError(`Invalid project file (${path}):\n  ${formatIssues(r.error).join('\n  ')}`);
  const { $schema: _s, id, root, ...rest } = r.data;
  const dir = dirname(path);
  return { id: id ?? idFromDir(dir), project: { ...rest, root: root ?? '.' }, path, dir };
}

export type Workspace = {
  config: Config;
  /** Relative roots resolve against this directory. */
  base: string;
  /** The project to act on: the explicit one, the `.panekiller` one, or the config project containing cwd. */
  projectId?: string;
  local?: LocalProject;
};

/**
 * Config for a command run in `ctx.cwd`. A `.panekiller` file in cwd or a parent wins over the user
 * config when no project is named (or its own id is named); it is used as-is and never written into
 * the user config. Settings still come from the user config when there is one.
 */
export function loadWorkspace(
  ctx: Context,
  project: string | undefined,
  findByCwd: (config: Config, base: string) => string | undefined,
): Workspace {
  const localPath = findLocalFile(ctx.cwd);
  const local = localPath ? loadLocalProject(localPath) : undefined;
  if (local && (project === undefined || project === local.id)) {
    // read-only: someone with just the repo's file shouldn't get a starter config written for them
    const { config } = loadConfig({ env: ctx.env, home: ctx.home, readOnly: true });
    return {
      config: { ...config, projects: { [local.id]: local.project } },
      base: local.dir,
      projectId: local.id,
      local,
    };
  }
  const { config, path } = loadConfig({ env: ctx.env, home: ctx.home, notice: ctx.err });
  const base = dirname(path);
  const projectId = project ?? findByCwd(config, base);
  return { config, base, ...(projectId !== undefined && { projectId }) };
}
