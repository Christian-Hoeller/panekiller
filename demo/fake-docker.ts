// Fake docker for the demo GIFs: the few commands pk uses plus a `docker ps` table.
// State lives in demo/docker.json (reset by deleting it).
//   bun demo/fake-docker.ts <ps [-a] | inspect | start | stop> ...
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Container = { name: string; image: string; running: boolean; port: number };

const file = join(import.meta.dir, 'docker.json');
const initial: Container[] = [
  { name: 'blog-db', image: 'postgres:17', running: true, port: 5432 },
  { name: 'shop-db', image: 'postgres:17', running: false, port: 5432 },
  { name: 'shop-redis', image: 'redis:7', running: false, port: 6379 },
  { name: 'new-app-db', image: 'postgres:17', running: false, port: 5432 },
];
const state: Container[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : initial;
const save = () => writeFileSync(file, JSON.stringify(state));

const [cmd, ...args] = process.argv.slice(2);
const named = args.filter((a) => state.some((c) => c.name === a));

switch (cmd) {
  case 'ps': {
    if (args.includes('-a')) {
      for (const c of state) console.log(c.name);
      break;
    }
    const rows = state.filter((c) => c.running);
    const pad = (s: string, n: number) => s.padEnd(n);
    console.log(`${pad('NAMES', 12)}${pad('IMAGE', 13)}${pad('STATUS', 15)}PORTS`);
    for (const c of rows) {
      const ports = `0.0.0.0:${c.port}->${c.port}/tcp`;
      console.log(`${pad(c.name, 12)}${pad(c.image, 13)}${pad('Up 2 seconds', 15)}${ports}`);
    }
    break;
  }
  case 'inspect':
    for (const c of state.filter((x) => named.includes(x.name))) {
      const bindings = { [`${c.port}/tcp`]: [{ HostIp: '', HostPort: String(c.port) }] };
      console.log(`/${c.name}\t${c.running}\t${JSON.stringify(bindings)}`);
    }
    break;
  case 'start':
  case 'stop':
    for (const c of state) if (named.includes(c.name)) c.running = cmd === 'start';
    for (const n of named) console.log(n);
    save();
    break;
  default:
    console.error(`fake docker: unsupported command ${cmd}`);
    process.exit(1);
}
