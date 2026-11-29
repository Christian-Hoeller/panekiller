import * as p from '@clack/prompts';
import { PkError } from '../util/errors';

/** Unwraps a clack answer; on Ctrl-C/Esc prints "Cancelled." and exits 0. */
export function cancelled<T>(v: T): Exclude<T, symbol> {
  if (p.isCancel(v)) {
    p.cancel('Cancelled.');
    throw new PkError('Cancelled.', 0);
  }
  return v as Exclude<T, symbol>;
}
