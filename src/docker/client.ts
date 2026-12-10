import { execFileSync } from 'node:child_process';
import { shellQuote } from '../tmux/client';

export type Docker = {
  /** Read-only query. Returns stdout, or null if docker is missing or exits non-zero (daemon down). */
  query(args: string[]): string | null;
  /** Mutating command. Throws DockerError on failure. In dry-run mode it is printed instead. */
  exec(args: string[]): string;
};

/** Not a PkError: container trouble is reported as a warning, the session still opens. */
export class DockerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DockerError';
  }
}

export type DockerOptions = {
  dryRun?: boolean;
  /** Receives dry-run lines. */
  print?: (line: string) => void;
};

export function formatDockerCommand(args: string[]): string {
  return ['docker', ...args].map(shellQuote).join(' ');
}

function stderrOf(e: unknown): string {
  const s = (e as { stderr?: unknown }).stderr;
  return (typeof s === 'string' ? s : Buffer.isBuffer(s) ? s.toString('utf8') : '').trim();
}

export function createDocker(opts: DockerOptions = {}): Docker {
  const print = opts.print ?? ((line: string) => process.stdout.write(`${line}\n`));
  const run = (args: string[]): string =>
    execFileSync('docker', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // explicit env: Bun otherwise resolves the binary with the PATH from process start
      env: process.env,
    });

  return {
    query(args) {
      try {
        return run(args);
      } catch {
        return null;
      }
    },
    exec(args) {
      if (opts.dryRun) {
        print(formatDockerCommand(args));
        return '';
      }
      try {
        return run(args);
      } catch (e) {
        throw new DockerError(`docker ${args[0]} failed: ${stderrOf(e) || String(e)}`);
      }
    },
  };
}
