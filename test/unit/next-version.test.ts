import { describe, expect, test } from 'bun:test';
import { type Bump, bumpType, isReleasable, nextVersion } from '../../scripts/next-version';

describe('bumpType', () => {
  test.each<[string[], Bump]>([
    [['fix: a', 'docs: b'], 'patch'],
    [['chore: x'], 'patch'],
    [[], 'patch'],
    [['fix: a', 'feat(switch): picker'], 'minor'],
    [['feat!: drop node 18'], 'major'],
    [['refactor(config)!: rename keys'], 'major'],
    [['feat: x\n\nBREAKING CHANGE: y'], 'major'],
    [['fix: mention feat: in body\n\nfeat: nope'], 'patch'],
  ])('%p → %s', (messages, want) => {
    expect(bumpType(messages)).toBe(want);
  });
});

describe('nextVersion', () => {
  test.each<[string, Bump, string]>([
    ['0.1.3', 'patch', '0.1.4'],
    ['0.1.3', 'minor', '0.2.0'],
    ['0.1.3', 'major', '0.2.0'],
    ['1.2.3', 'major', '2.0.0'],
    ['1.2.3', 'minor', '1.3.0'],
  ])('%s + %s → %s', (current, bump, want) => {
    expect(nextVersion(current, bump)).toBe(want);
  });

  test('rejects prereleases', () => {
    expect(() => nextVersion('1.0.0-rc.1', 'patch')).toThrow('not a plain semver');
  });
});

test('isReleasable: only files that land in the npm package', () => {
  expect(isReleasable(['dist/pk.js'])).toBe(true);
  expect(isReleasable(['README.md', 'test/x.ts'])).toBe(true);
  expect(isReleasable(['package.json'])).toBe(true);
  expect(isReleasable(['src/main.ts', 'test/unit/a.test.ts', '.github/workflows/ci.yml'])).toBe(false);
  expect(isReleasable(['assets/demo.gif', 'SPEC.md', ''])).toBe(false);
});
