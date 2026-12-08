import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parsePackageToml } from "@pactia/pactiac";
import { packageDirName } from "../domain/package-coordinate.js";
import { ResolveError, ResolveErrorCode } from "../domain/resolve-error.js";
import { workspaceVendorDir } from "../vendor/cache-paths.js";

/**
 * Path dependencies (`"@acme/house" = { path = "stack/house" }`) are copied
 * fresh into `.pactia/packages/` on every add, install and build, so the
 * compiler sees exactly what is on disk. They never enter the global cache,
 * and their lock digest follows the folder's content.
 */

export interface PathPackage {
  readonly coordinate: string;
  readonly version: string;
  /** The vendored copy under `.pactia/packages/`. */
  readonly dir: string;
}

const NOT_COPIED = new Set([".git", ".pactia", "node_modules"]);

function readPathPackage(workspaceRoot: string, coordinate: string, path: string): { dir: string; version: string } {
  const dir = resolve(workspaceRoot, path);
  const manifestPath = join(dir, "pactia.toml");
  if (!existsSync(manifestPath) || !existsSync(join(dir, "index.pactia"))) {
    throw new ResolveError(
      ResolveErrorCode.ManifestMissing,
      `path dependency '${coordinate}': '${path}' needs pactia.toml and index.pactia`,
    );
  }
  const manifest = parsePackageToml(readFileSync(manifestPath, "utf8"));
  if (manifest.name !== coordinate) {
    throw new ResolveError(
      ResolveErrorCode.PackageNotFound,
      `path dependency '${coordinate}': '${path}/pactia.toml' declares name '${manifest.name}'`,
    );
  }

  return { dir, version: manifest.version };
}

function copyPackage(from: string, to: string, workspaceRoot: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const path = join(from, entry.name);
    if (NOT_COPIED.has(entry.name) || path === workspaceRoot) continue;
    if (entry.isDirectory()) copyPackage(path, join(to, entry.name), workspaceRoot);
    else cpSync(path, join(to, entry.name));
  }
}

export function syncPathDependencies(
  workspaceRoot: string,
  paths: ReadonlyMap<string, string>,
): ReadonlyMap<string, PathPackage> {
  const synced = new Map<string, PathPackage>();
  for (const [coordinate, path] of paths) {
    const source = readPathPackage(workspaceRoot, coordinate, path);
    const dest = join(workspaceVendorDir(workspaceRoot), packageDirName(coordinate, source.version));
    rmSync(dest, { recursive: true, force: true });
    copyPackage(source.dir, dest, resolve(workspaceRoot));
    synced.set(coordinate, { coordinate, version: source.version, dir: dest });
  }

  return synced;
}
