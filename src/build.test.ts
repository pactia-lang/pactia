import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { parsePactiaLock } from "@pactia/pactiac";
import { BuildError, runBuild } from "./commands/build.js";
import { OutputFormat } from "./io/write-output.js";
import { ensureVendoredPackages } from "./vendor/ensure-vendored.js";
import { packageDirName } from "./domain/package-coordinate.js";

const packageRoot = resolve(import.meta.dirname, "..");
const pactiacRoot = resolve(packageRoot, "..", "pactiac");
const pactiacPackages = join(pactiacRoot, "test", "fixtures", "packages");
const fixtureWorkspaces = join(pactiacRoot, "test", "fixtures", "workspace");

interface IsolatedWorkspace {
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
function isolatedWorkspace(fixture: string): IsolatedWorkspace {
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

function productName(outputDir: string, format: "json" | "yaml"): string | undefined {
  const content = readFileSync(join(outputDir, `input/product.${format}`), "utf8");
  if (format === "json") {
    return (JSON.parse(content) as { product: { name?: string } }).product.name;
  }

  return /^\s*name:\s*(\S+)/m.exec(content)?.[1];
}

describe("runBuild", () => {
  it("builds a kernel + rust-stack workspace as YAML by default", async () => {
    const ws = isolatedWorkspace("relay");
    try {
      const result = await runBuild({ workspaceRoot: ws.root, outputDir: ws.outputDir });

      assert.equal(result.workspaceRoot, resolve(ws.root));
      assert.ok(result.filesWritten.includes("input/product.yaml"));
      assert.equal(productName(ws.outputDir, "yaml"), "Relay");
      assert.deepEqual(result.compileWarnings, []);
    } finally {
      ws.cleanup();
    }
  });

  it("builds the website workspace as JSON when asked", async () => {
    const ws = isolatedWorkspace("website");
    try {
      const result = await runBuild({
        workspaceRoot: ws.root,
        outputDir: ws.outputDir,
        format: OutputFormat.Json,
      });

      assert.ok(result.filesWritten.includes("input/product.json"));
      assert.ok(existsSync(join(ws.outputDir, "input/modules/marketing/services/site.service.json")));
      assert.equal(productName(ws.outputDir, "json"), "PactiaLangWebsite");
    } finally {
      ws.cleanup();
    }
  });

  it("reports every compile error and keeps warnings separate", async () => {
    const ws = isolatedWorkspace("relay");
    try {
      const product = join(ws.root, "product.pactia");
      const source = readFileSync(product, "utf8");
      writeFileSync(
        product,
        source.replace("product Relay {", "product Relay {\n  @missing_a {}\n  @missing_b {}"),
      );

      await assert.rejects(
        runBuild({ workspaceRoot: ws.root, outputDir: ws.outputDir }),
        (error: unknown) => {
          assert.ok(error instanceof BuildError);
          assert.match(error.message, /missing_a/);
          assert.match(error.message, /\nerror: .*missing_b/);

          return true;
        },
      );
    } finally {
      ws.cleanup();
    }
  });

  it("vendors locked packages into .pactia/packages when missing", () => {
    if (!existsSync(pactiacPackages)) {
      return;
    }

    const workspace = mkdtempSync(join(tmpdir(), "pactia-vendor-"));
    const previousVendorRoot = process.env["PACTIA_VENDOR_ROOT"];
    process.env["PACTIA_VENDOR_ROOT"] = pactiacPackages;
    try {
      writeFileSync(
        join(workspace, "pactia.toml"),
        `[package]\nname = "demo"\nversion = "0.1.0"\n\n[dependencies]\n"@pactia/kernel" = "^1.0"\n`,
      );
      writeFileSync(
        join(workspace, "pactia.lock"),
        `lockVersion = 1\n\n[[package]]\nname = "@pactia/kernel"\nversion = "1.0.0"\ndigest = "sha256:abc"\n`,
      );
      writeFileSync(
        join(workspace, "product.pactia"),
        `pactia 1.0\n\nproduct Demo {\n  module billing {\n    service PingService {\n      @api ping {\n        method: GET,\n        path: "/ping",\n      }\n    }\n  }\n}\n`,
      );

      const kernelDir = join(pactiacPackages, packageDirName("@pactia/kernel", "1.0.0"));
      assert.ok(existsSync(kernelDir));

      const copied = ensureVendoredPackages(
        workspace,
        parsePactiaLock(readFileSync(join(workspace, "pactia.lock"), "utf8")),
      );
      assert.deepEqual(copied, ["@pactia/kernel"]);

      const vendored = join(workspace, ".pactia", "packages", packageDirName("@pactia/kernel", "1.0.0"));
      assert.ok(existsSync(join(vendored, "pactia.toml")));
      assert.ok(existsSync(join(vendored, "index.pactia")));
    } finally {
      if (previousVendorRoot === undefined) delete process.env["PACTIA_VENDOR_ROOT"];
      else process.env["PACTIA_VENDOR_ROOT"] = previousVendorRoot;
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

describe("pactia cli", () => {
  it("runs build subcommand on a workspace", () => {
    const ws = isolatedWorkspace("relay");
    try {
      const result = spawnSync(
        process.execPath,
        [resolve(packageRoot, "dist/cli.js"), "build", "-C", ws.root, "-o", ws.outputDir],
        { encoding: "utf8", env: ws.env },
      );

      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.match(result.stdout, /wrote input\/product\.yaml/);
      assert.match(result.stdout, /Finished `build`/);
    } finally {
      ws.cleanup();
    }
  });

  it("explains a missing pactia.toml instead of crashing on add", () => {
    const dir = mkdtempSync(join(tmpdir(), "pactia-add-"));
    try {
      const result = spawnSync(
        process.execPath,
        [resolve(packageRoot, "dist/cli.js"), "add", "@pactia/kernel", "-C", dir, "--offline"],
        { encoding: "utf8" },
      );

      assert.equal(result.status, 1);
      assert.match(result.stderr, /^error: No pactia\.toml in .*pactia init/m);
      assert.doesNotMatch(result.stderr, /at runAdd/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
