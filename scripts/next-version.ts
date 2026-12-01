// Prints `version=<next>` for $GITHUB_OUTPUT, or `version=` when nothing published changed since the last tag.
// Bump from conventional commits since that tag: breaking → major (minor while 0.x), feat → minor, else patch.
import { readFileSync } from 'node:fs';

export type Bump = 'major' | 'minor' | 'patch';

/** Files that end up in the npm package (see `files` in package.json). */
const PUBLISHED = [/^dist\//, /^schema\.json$/, /^README\.md$/, /^LICENSE$/, /^package\.json$/];

export const isReleasable = (files: readonly string[]): boolean =>
  files.some((f) => PUBLISHED.some((re) => re.test(f)));

export function bumpType(messages: readonly string[]): Bump {
  if (messages.some((m) => /^\w+(\([^)]*\))?!:/.test(m) || /^BREAKING[ -]CHANGE:/m.test(m))) return 'major';
  if (messages.some((m) => /^feat(\([^)]*\))?:/.test(m))) return 'minor';
  return 'patch';
}

export function nextVersion(current: string, bump: Bump): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!m) throw new Error(`not a plain semver version: ${current}`);
  const [major, minor, patch] = m.slice(1).map(Number) as [number, number, number];
  if (bump === 'major' && major > 0) return `${major + 1}.0.0`;
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`;
  return `${major}.${minor + 1}.0`;
}

function git(...args: string[]): string | undefined {
  const r = Bun.spawnSync(['git', ...args]);
  return r.exitCode === 0 ? r.stdout.toString().trim() : undefined;
}

if (import.meta.main) {
  const tag = git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*');
  const current =
    tag?.slice(1) ?? (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
  const range = tag ? `${tag}..HEAD` : 'HEAD';
  const files = (git(...(tag ? ['diff', '--name-only', tag, 'HEAD'] : ['ls-files'])) ?? '').split('\n');
  const messages = (git('log', '--format=%B%x00', range) ?? '').split('\0').map((m) => m.trim());
  const version = isReleasable(files) ? nextVersion(current, bumpType(messages)) : '';
  console.error(`last tag: ${tag ?? 'none'}, next: ${version || 'nothing to release'}`);
  console.log(`version=${version}`);
}
