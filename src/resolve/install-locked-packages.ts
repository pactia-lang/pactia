import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  hashDirectoryMarker,
  parsePactiaLock,
  type PactiaLockManifest,
} from "@pactia/pactiac";
import { ResolveError, ResolveErrorCode } from "../domain/resolve-error.js";
import { materializePackageCache } from "../install/install-package.js";
import { findIndexedPackage } from "./package-index.js";
import {
  buildPackageIndex,
  lockEntryMap,
  readPackageDependencies,
  writeLockIfChanged,
} from "./lock-support.js";
import { syncPathDependencies, type PathPackage } from "./path-dependencies.js";
import type { ResolvedLock } from "./lock-types.js";
import { satisfiesSemver } from "./semver.js";
import { parseWorkspaceToml } from "./workspace-toml.js";

function readWorkspaceLock(workspaceRoot: string): PactiaLockManifest {
  const lockPath = join(workspaceRoot, "pactia.lock");
  if (!existsSync(lockPath)) {
    throw new ResolveError(
      ResolveErrorCode.LockMissing,
      "pactia.lock is missing; run pactia add or pactia update to create it",
    );
  }
  return parsePactiaLock(readFileSync(lockPath, "utf8"));
}

function validateDirectDependencies(
  workspace: ReturnType<typeof parseWorkspaceToml>,
  lock: PactiaLockManifest,
): void {
  const entries = lockEntryMap(lock);
  for (const [coordinate, range] of workspace.dependencies) {
    const entry = entries.get(coordinate);
    if (!entry) {
      throw new ResolveError(
        ResolveErrorCode.LockStale,
        `'${coordinate}' is in pactia.toml but missing from pactia.lock; run pactia add or pactia update`,
      );
    }
    if (!satisfiesSemver(entry.version, range)) {
      throw new ResolveError(
        ResolveErrorCode.LockStale,
        `locked version '${entry.version}' of '${coordinate}' does not satisfy '${range}'; run pactia update`,
      );
    }
  }
}

export class OfflineError extends Error {
  constructor(
    public readonly coordinate: string,
    public readonly version: string,
  ) {
    super(
      `package '${coordinate}@${version}' not in local cache; run without --offline to fetch`,
    );
    this.name = "OfflineError";
  }
}

/** Install packages pinned in pactia.lock without re-resolving versions. */
export async function installLockedPackages(
  workspaceRoot: string,
  offline?: boolean,
): Promise<ResolvedLock> {
  const tomlPath = join(workspaceRoot, "pactia.toml");
  const workspace = parseWorkspaceToml(readFileSync(tomlPath, "utf8"));

  if (workspace.dependencies.size === 0 && workspace.paths.size === 0) {
    return { lock: { packages: [] }, written: false, fetched: [] };
  }

  const pathPackages = syncPathDependencies(workspaceRoot, workspace.paths);
  const lock = readWorkspaceLock(workspaceRoot);
  validateDirectDependencies(workspace, lock);
  const refreshed = new Map<string, { version: string; digest: string }>();

  const entries = lockEntryMap(lock);
  const index = buildPackageIndex(workspaceRoot);
  const fetched: string[] = [];
  const visited = new Set<string>();
  const activePath = new Set<string>();
  const queue = [...workspace.dependencies.keys(), ...workspace.paths.keys()];

  while (queue.length > 0) {
    const coordinate = queue.shift()!;
    if (visited.has(coordinate)) {
      continue;
    }
    visited.add(coordinate);
    activePath.add(coordinate);

    const local = pathPackages.get(coordinate);
    if (local !== undefined) {
      queue.push(...pathPackageDependencies(local, entries.get(coordinate), refreshed, visited));
      activePath.delete(coordinate);
      continue;
    }

    const entry = entries.get(coordinate);
    if (!entry) {
      throw new ResolveError(
        ResolveErrorCode.LockStale,
        `'${coordinate}' is required but missing from pactia.lock; run pactia update`,
      );
    }

    const indexed = findIndexedPackage(index, coordinate, entry.version);
    const hadLocal = indexed?.rootDir !== undefined;

    if (offline && !hadLocal) {
      throw new OfflineError(coordinate, entry.version);
    }

    const cacheDir = await materializePackageCache(
      coordinate,
      entry.version,
      indexed?.rootDir,
      offline,
    );
    if (!hadLocal) {
      fetched.push(`${coordinate}@${entry.version}`);
    }

    const digest = hashDirectoryMarker(cacheDir);
    if (digest !== entry.digest) {
      throw new ResolveError(
        ResolveErrorCode.LockDigestMismatch,
        `digest mismatch for '${coordinate}@${entry.version}': lock has ${entry.digest}, installed tree has ${digest}`,
      );
    }

    for (const [depCoordinate] of readPackageDependencies(cacheDir)) {
      if (activePath.has(depCoordinate)) {
        console.warn(
          `warning: circular dependency detected: ${[...activePath].join(" → ")} → ${depCoordinate}`,
        );
        continue;
      }
      if (!visited.has(depCoordinate)) {
        queue.push(depCoordinate);
      }
    }

    activePath.delete(coordinate);
  }

  for (const lockEntry of lock.packages) {
    if (!visited.has(lockEntry.name)) {
      throw new ResolveError(
        ResolveErrorCode.LockStale,
        `'${lockEntry.name}' is listed in pactia.lock but is not required; run pactia update`,
      );
    }
  }

  return withRefreshedPathEntries(workspaceRoot, lock, refreshed, fetched);
}

/**
 * A path package is whatever is on disk: when its version or content moved,
 * the lock entry follows instead of failing the build.
 */
function pathPackageDependencies(
  local: PathPackage,
  entry: { version: string; digest: string } | undefined,
  refreshed: Map<string, { version: string; digest: string }>,
  visited: ReadonlySet<string>,
): string[] {
  const digest = hashDirectoryMarker(local.dir);
  if (entry?.version !== local.version || entry.digest !== digest) {
    refreshed.set(local.coordinate, { version: local.version, digest });
  }

  return [...readPackageDependencies(local.dir).keys()].filter((dep) => !visited.has(dep));
}

function withRefreshedPathEntries(
  workspaceRoot: string,
  lock: PactiaLockManifest,
  refreshed: ReadonlyMap<string, { version: string; digest: string }>,
  fetched: readonly string[],
): ResolvedLock {
  if (refreshed.size === 0) return { lock, written: false, fetched };
  const names = new Set([...lock.packages.map((entry) => entry.name), ...refreshed.keys()]);
  const packages = [...names].sort((a, b) => a.localeCompare(b)).map((name) => {
    const next = refreshed.get(name);
    const previous = lock.packages.find((entry) => entry.name === name);

    return next !== undefined ? { name, version: next.version, digest: next.digest } : previous!;
  });
  const next: PactiaLockManifest = { packages };

  return { lock: next, written: writeLockIfChanged(workspaceRoot, next), fetched };
}
