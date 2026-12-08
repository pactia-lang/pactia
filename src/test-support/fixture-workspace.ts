import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Test-only helpers: pactiac fixture workspaces, isolated from ~/.pactia. */

const packageRoot = resolve(import.meta.dirname, "..", "..");
export const pactiacRoot = resolve(packageRoot, "..", "pactiac");
export const pactiacPackages = join(pactiacRoot, "test", "fixtures", "packages");
const fixtureWorkspaces = join(pactiacRoot, "test", "fixtures", "workspace");

export interface IsolatedWorkspace {
  readonly root: string;
  readonly outputDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly cleanup: () => void;
}

/**
 * Copies a pactiac fixture workspace into a temp dir and points package
 * resolution at the checked-in fixture packages only, so the result never
 * depends on ~/.pactia or on folders outside the repo.
 */
export function isolatedWorkspace(fixture: string): IsolatedWorkspace {
  const base = mkdtempSync(join(tmpdir(), "pactia-build-"));
  const root = join(base, fixture);
  cpSync(join(fixtureWorkspaces, fixture), root, { recursive: true });
  // pactiac fixtures may omit [package]; pactia requires it.
  const tomlPath = join(root, "pactia.toml");
  const toml = readFileSync(tomlPath, "utf8");
  if (!toml.includes("[package]")) {
    writeFileSync(tomlPath, `[package]\nname = "${fixture}"\nversion = "0.1.0"\n\n${toml}`);
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PACTIA_PACKAGES_DIR: join(base, "global-packages"),
    PACTIA_VENDOR_ROOT: pactiacPackages,
  };
  const saved = { packages: process.env["PACTIA_PACKAGES_DIR"], vendor: process.env["PACTIA_VENDOR_ROOT"] };
  process.env["PACTIA_PACKAGES_DIR"] = env["PACTIA_PACKAGES_DIR"];
  process.env["PACTIA_VENDOR_ROOT"] = env["PACTIA_VENDOR_ROOT"];

  return {
    root,
    outputDir: join(base, "out"),
    env,
    cleanup: () => {
      restoreEnv("PACTIA_PACKAGES_DIR", saved.packages);
      restoreEnv("PACTIA_VENDOR_ROOT", saved.vendor);
      rmSync(base, { recursive: true, force: true });
    },
  };
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

