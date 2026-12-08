import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { compileWorkspace, Provenance } from "@pactia/pactiac";
import { readProductIr, type ProductIr } from "../render/ir-model.js";
import { INSTRUCTION_TARGETS, RenderTarget, renderFiles, type RenderedFile } from "../render/render-targets.js";
import { installLockedPackages } from "../resolve/lock-resolver.js";
import { ensureVendoredPackages } from "../vendor/ensure-vendored.js";
import { findWorkspaceRoot } from "../workspace/find-workspace.js";

export interface RenderOptions {
  readonly workspaceRoot?: string;
  /** Where instruction files are written; defaults to the workspace root. */
  readonly outputDir?: string;
  readonly targets?: readonly RenderTarget[];
  /** Compare with files on disk instead of writing. */
  readonly check?: boolean;
  readonly offline?: boolean;
}

export interface RenderResult {
  readonly outputDir: string;
  readonly files: readonly RenderedFile[];
  /** Paths written, or (with `check`) paths that are missing or out of date. */
  readonly changed: readonly string[];
}

export class RenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RenderError";
  }
}

export const ALL_TARGETS: readonly RenderTarget[] = Object.values(RenderTarget);

/** Parses `agents`, `claude`, `cursor`, `copilot` or `all` (comma-separated). */
export function parseRenderTargets(value: string | undefined): readonly RenderTarget[] {
  if (value === undefined) return [RenderTarget.Agents];
  const names = value.split(",").map((part) => part.trim()).filter(Boolean);
  if (names.includes("all")) return INSTRUCTION_TARGETS;
  const known = new Set<string>(ALL_TARGETS);
  const unknown = names.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new RenderError(`Unknown render target '${unknown.join(", ")}'. Use ${ALL_TARGETS.join(", ")} or all (the four instruction formats).`);
  }

  return names as RenderTarget[];
}

/** Compiles the workspace in memory (lock, vendor, compile) and returns the IR view. */
export async function compileProduct(workspaceRoot: string, offline: boolean | undefined): Promise<ProductIr> {
  const resolved = await installLockedPackages(workspaceRoot, offline);
  if (resolved.lock.packages.length > 0) ensureVendoredPackages(workspaceRoot, resolved.lock);
  const result = compileWorkspace(workspaceRoot);
  if (result.files.size === 0) {
    const errors = result.diagnostics.filter((d) => d.provenance === Provenance.NotDerivable);
    throw new RenderError(
      `the product does not compile; run \`pactia build\` for details.\nerror: ${errors.map((e) => e.message).join("\nerror: ")}`,
    );
  }

  return readProductIr(result.files);
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

function differs(path: string, content: string): boolean {
  return !existsSync(path) || readFileSync(path, "utf8") !== content;
}

/** Renders agent instruction files from the compiled IR. Same IR, same bytes. */
export async function runRender(options: RenderOptions = {}): Promise<RenderResult> {
  const workspaceRoot = options.workspaceRoot ? resolve(options.workspaceRoot) : findWorkspaceRoot();
  const outputDir = resolve(workspaceRoot, options.outputDir ?? ".");
  const product = await compileProduct(workspaceRoot, options.offline);
  const scopedModules = new Set(
    product.modules.filter((m) => isDirectory(join(outputDir, m.path))).map((m) => m.name),
  );
  const files = (options.targets ?? [RenderTarget.Agents]).flatMap((target) =>
    renderFiles({ product, target, scopedModules }),
  );
  const changed = files.filter((file) => differs(join(outputDir, file.path), file.content)).map((f) => f.path);

  if (!options.check) {
    for (const file of files.filter((f) => changed.includes(f.path))) {
      const path = join(outputDir, file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.content, "utf8");
    }
  }

  return { outputDir, files, changed };
}
