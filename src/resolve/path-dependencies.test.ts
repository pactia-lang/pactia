import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runAdd } from "../commands/add.js";
import { runBuild } from "../commands/build.js";
import { runInit } from "../commands/init.js";
import { ResolveError } from "../domain/resolve-error.js";
import { syncPathDependencies } from "./path-dependencies.js";
import { parseWorkspaceToml, removeDependency, upsertDependency, upsertPathDependency } from "./workspace-toml.js";

const MANIFEST = [
  "[package]",
  'name = "site"',
  'version = "1.0.0"',
  'kind = "surface"',
  "",
  "# Pinned on purpose.",
  "[dependencies]",
  '"@pactia/kernel" = "^1.2"',
  "",
].join("\n");

describe("pactia.toml edits", () => {
  it("parses path dependencies apart from registry ranges", () => {
    const manifest = parseWorkspaceToml(`${MANIFEST}"@acme/house" = { path = "stack/house" }\n`);

    assert.deepEqual([...manifest.dependencies], [["@pactia/kernel", "^1.2"]]);
    assert.deepEqual([...manifest.paths], [["@acme/house", "stack/house"]]);
  });

  it("changes only the dependency line and keeps keys and comments", () => {
    const added = upsertPathDependency(MANIFEST, "@acme/house", "stack/house");
    const bumped = upsertDependency(added, "@pactia/kernel", "^1.3");

    assert.equal(
      bumped,
      MANIFEST.replace('"^1.2"', '"^1.3"').replace(/\n$/, '\n"@acme/house" = { path = "stack/house" }\n'),
    );
    assert.equal(removeDependency(bumped, "@acme/house"), MANIFEST.replace('"^1.2"', '"^1.3"'));
  });

  it("adds a [dependencies] section when there is none", () => {
    const source = '[package]\nname = "x"\nversion = "0.1.0"\n';

    assert.equal(upsertDependency(source, "@pactia/kernel", "^1.2"), `${source}\n[dependencies]\n"@pactia/kernel" = "^1.2"\n`);
  });
});

function housePackage(root: string, name = "@acme/house"): string {
  const dir = join(root, "stack", "house");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "pactia.toml"), `[package]\nname = "${name}"\nversion = "0.3.0"\nkind = "stack"\n`);
  writeFileSync(join(dir, "index.pactia"), "pactia 1.0\n\nexport def @house_rule in product {\n  > A rule of the house.\n}\n");

  return dir;
}

describe("path dependencies", () => {
  it("builds from the folder on disk and keeps the lock in step with it", async () => {
    const parent = mkdtempSync(join(tmpdir(), "pactia-path-"));
    const workspace = join(parent, "site");
    const saved = process.env["PACTIA_PACKAGES_DIR"];
    process.env["PACTIA_PACKAGES_DIR"] = join(parent, "global");
    try {
      runInit({ directory: workspace, name: "Site" });
      const house = housePackage(workspace);
      writeFileSync(
        join(workspace, "product.pactia"),
        "pactia 1.0\n\nimport @acme/house;\n\nproduct Site {\n  @house_rule {\n    > Log every request.\n  }\n}\n",
      );

      const added = await runAdd({ workspaceRoot: workspace, coordinate: "@acme/house", path: "stack/house" });
      assert.equal(added.range, "path stack/house");
      assert.match(readFileSync(join(workspace, "pactia.toml"), "utf8"), /"@acme\/house" = \{ path = "stack\/house" \}/);
      const lockBefore = readFileSync(join(workspace, "pactia.lock"), "utf8");
      assert.match(lockBefore, /name = "@acme\/house"\nversion = "0.3.0"/);

      const first = await runBuild({ workspaceRoot: workspace, outputDir: join(parent, "ir") });
      assert.deepEqual(first.compileWarnings, []);
      assert.equal(first.lockWritten, false, "unchanged folder, unchanged lock");

      appendFileSync(join(house, "index.pactia"), "\nexport def @house_note in product {\n}\n");
      const second = await runBuild({ workspaceRoot: workspace, outputDir: join(parent, "ir") });
      assert.equal(second.lockWritten, true, "the digest follows the folder");
      assert.notEqual(readFileSync(join(workspace, "pactia.lock"), "utf8"), lockBefore);
    } finally {
      if (saved === undefined) delete process.env["PACTIA_PACKAGES_DIR"];
      else process.env["PACTIA_PACKAGES_DIR"] = saved;
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("rejects a folder whose manifest names another package", async () => {
    const parent = mkdtempSync(join(tmpdir(), "pactia-path-"));
    const workspace = join(parent, "site");
    try {
      runInit({ directory: workspace });
      housePackage(workspace, "@acme/other");

      await assert.rejects(
        runAdd({ workspaceRoot: workspace, coordinate: "@acme/house", path: "stack/house" }),
        (error: unknown) => error instanceof ResolveError && /declares name '@acme\/other'/.test(error.message),
      );
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe("a package that holds its own test workspace", () => {
  it("vendors the package without copying the workspace into itself", () => {
    const root = mkdtempSync(join(tmpdir(), "pactia-ancestor-"));
    try {
      const pkg = housePackage(root);
      const workspace = join(pkg, "test", "smoke");
      mkdirSync(join(pkg, "test", "fixtures"), { recursive: true });
      writeFileSync(join(pkg, "test", "fixtures", "note.txt"), "kept");
      mkdirSync(workspace, { recursive: true });
      writeFileSync(join(workspace, "product.pactia"), "pactia 1.0\n");

      const synced = syncPathDependencies(workspace, new Map([["@acme/house", "../.."]]));
      const dir = synced.get("@acme/house")?.dir ?? "";

      assert.ok(existsSync(join(dir, "index.pactia")));
      assert.ok(existsSync(join(dir, "test", "fixtures", "note.txt")), "siblings of the workspace are copied");
      assert.equal(existsSync(join(dir, "test", "smoke")), false, "the workspace itself is not");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
