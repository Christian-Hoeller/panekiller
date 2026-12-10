import { type Docker, DockerError } from './client';

/** `ports` are the published host ports as `5432/tcp`. */
export type Container = { name: string; running: boolean; ports: string[] };

const INSPECT_FORMAT = '{{.Name}}\t{{.State.Running}}\t{{json .HostConfig.PortBindings}}';

type PortBindings = Record<string, { HostIp?: string; HostPort?: string }[] | null> | null;

/** Parses `docker inspect --format INSPECT_FORMAT` output. Unpublished and random (`""`) host ports are dropped. */
export function parseInspect(out: string): Container[] {
  const containers: Container[] = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [name = '', running = '', json = 'null'] = line.split('\t');
    let bindings: PortBindings = null;
    try {
      bindings = JSON.parse(json) as PortBindings;
    } catch {
      // unexpected format: treat as no published ports
    }
    const ports = new Set<string>();
    for (const [key, list] of Object.entries(bindings ?? {})) {
      const proto = key.split('/')[1] ?? 'tcp';
      for (const b of list ?? []) if (b.HostPort) ports.add(`${b.HostPort}/${proto}`);
    }
    containers.push({ name: name.replace(/^\//, ''), running: running === 'true', ports: [...ports] });
  }
  return containers;
}

/** All containers, running or not. Null when docker is missing or the daemon is down. */
export function listContainers(docker: Docker): Container[] | null {
  const names = docker.query(['ps', '-a', '--format', '{{.Names}}']);
  if (names === null) return null;
  const list = names.split('\n').filter(Boolean);
  if (!list.length) return [];
  const out = docker.query(['inspect', '--format', INSPECT_FORMAT, ...list]);
  return out === null ? null : parseInspect(out);
}

export type ContainerPlan = {
  /** Wanted but unknown to docker. */
  missing: string[];
  /** Running containers that publish a host port a wanted container needs. */
  stop: { name: string; ports: string[] }[];
  start: string[];
  /** Wanted and already running. */
  running: string[];
};

/** What it takes to get `wanted` running: stop everything else that holds one of their host ports. */
export function planContainers(wanted: readonly string[], all: readonly Container[]): ContainerPlan {
  const byName = new Map(all.map((c) => [c.name, c]));
  const unique = [...new Set(wanted)];
  const found = unique.flatMap((n) => byName.get(n) ?? []);
  const names = new Set(found.map((c) => c.name));
  const needed = new Set(found.filter((c) => !c.running).flatMap((c) => c.ports));
  return {
    missing: unique.filter((n) => !byName.has(n)),
    stop: all
      .filter((c) => c.running && !names.has(c.name))
      .map((c) => ({ name: c.name, ports: c.ports.filter((p) => needed.has(p)) }))
      .filter((c) => c.ports.length > 0),
    start: found.filter((c) => !c.running).map((c) => c.name),
    running: found.filter((c) => c.running).map((c) => c.name),
  };
}

export type UpReport = { out: (text: string) => void; warn: (text: string) => void };

/**
 * Starts `wanted`, stopping other running containers that publish the same host ports first.
 * Never throws for docker trouble: problems go to `warn`. Returns false when something went wrong.
 */
export function upContainers(docker: Docker, wanted: readonly string[], report: UpReport): boolean {
  if (!wanted.length) return true;
  const all = listContainers(docker);
  if (!all) {
    report.warn('Containers skipped: docker is not installed or its daemon is not running.');
    return false;
  }
  const plan = planContainers(wanted, all);
  if (plan.missing.length) report.warn(`No such container: ${plan.missing.join(', ')}`);
  try {
    if (plan.stop.length) {
      for (const s of plan.stop) report.out(`Stopping ${s.name} (blocks ${s.ports.join(', ')})`);
      docker.exec(['stop', ...plan.stop.map((s) => s.name)]);
    }
    if (plan.start.length) {
      report.out(`Starting ${plan.start.join(', ')}`);
      docker.exec(['start', ...plan.start]);
    }
  } catch (e) {
    if (!(e instanceof DockerError)) throw e;
    report.warn(e.message);
    return false;
  }
  return plan.missing.length === 0;
}
