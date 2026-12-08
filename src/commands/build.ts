import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileWorkspace, parsePactiaLock, Provenance } from "@pactia/pactiac";
import type { ProvenanceGap } from "@pactia/pactiac";
import { buildContextArtifacts, ContextBuildError } from "../context/build-context-artifacts.js";
import { writeCompileOutput, OutputFormat } from "../io/write-output.js";
import { installLockedPackages } from "../resolve/lock-resolver.js";
import { ensureVendoredPackages, VendorError } from "../vendor/ensure-vendored.js";
import { findWorkspaceRoot, WorkspaceError } from "../workspace/find-workspace.js";

export interface BuildOptions {
  readonly workspaceRoot?: string;
  readonly outputDir?: string;
  readonly bundleContext?: boolean;
  readonly offline?: boolean;
  readonly format?: OutputFormat;
}

export interface BuildResult {
  readonly workspaceRoot: string;
  readonly outputDir: string;
  readonly filesWritten: readonly string[];
  readonly vendoredPackages: readonly string[];
  readonly lockWritten: boolean;
  readonly contextIndexPath?: string;
  readonly contextWarnings: readonly string[];
  /** Compiler warnings: the IR was written, but these deserve a look. */
  readonly compileWarnings: readonly string[];
}

export class BuildError extends Error {
  /** Compiler warnings to show alongside the errors. */
  readonly warnings: readonly string[];

  constructor(message: string, warnings: readonly string[] = []) {
    super(message);
    this.name = "BuildError";
    this.warnings = warnings;
  }
}

/** Errors surface as NOT_DERIVABLE gaps; every other gap is a warning. Traced gaps read `file:line: message`. */
function gapMessages(gaps: readonly ProvenanceGap[], errors: boolean): string[] {
  const messages = gaps
    .filter((gap) => (gap.provenance === Provenance.NotDerivable) === errors)
    .map((gap) => (gap.location !== undefined ? `${gap.location.file}:${gap.location.line}: ${gap.message}` : gap.message));

  return [...new Set(messages)];
}

const DEFAULT_OUTPUT_DIR = "out";

export async function runBuild(options: BuildOptions = {}): Promise<BuildResult> {
  let workspaceRoot: string;
  try {
    workspaceRoot = options.workspaceRoot
      ? resolve(options.workspaceRoot)
      : findWorkspaceRoot();
  } catch (error) {
    throw error instanceof WorkspaceError ? error : new BuildError(String(error));
  }

  const resolved = await installLockedPackages(workspaceRoot, options.offline);

  let vendoredPackages: readonly string[] = [];
  if (resolved.lock.packages.length > 0) {
    try {
      vendoredPackages = ensureVendoredPackages(workspaceRoot, resolved.lock);
    } catch (error) {
      if (error instanceof VendorError) {
        throw new BuildError(error.message);
      }
      throw error;
    }
  }

  const lockPath = join(workspaceRoot, "pactia.lock");
  if (resolved.lock.packages.length > 0 && !existsSync(lockPath)) {
    throw new BuildError("pactia.lock is missing after resolution");
  }

  if (resolved.lock.packages.length > 0) {
    parsePactiaLock(readFileSync(lockPath, "utf8"));
  }

  const compileResult = compileWorkspace(workspaceRoot);
  const compileWarnings = gapMessages(compileResult.diagnostics, false);
  if (compileResult.files.size === 0) {
    const errors = gapMessages(compileResult.diagnostics, true);
    // One error per line; the CLI prefixes the first with "error: ".
    const message = errors.length > 0 ? errors.join("\nerror: ") : "Compile produced no output";
    throw new BuildError(message, compileWarnings);
  }

  const outputDir = resolve(workspaceRoot, options.outputDir ?? DEFAULT_OUTPUT_DIR);
  let filesWritten = [
    ...writeCompileOutput(
      compileResult.files,
      outputDir,
      options.format ?? OutputFormat.Yaml,
    ),
  ];

  let contextIndexPath: string | undefined;
  const contextWarnings: string[] = [];
  const hasContextIr = [...compileResult.files.values()].some((content) =>
    content.includes('"context"'),
  );
  if (hasContextIr) {
    try {
      const contextResult = buildContextArtifacts({
        workspaceRoot,
        outputDir,
        lock: resolved.lock,
        bundleContext: options.bundleContext ?? true,
      });
      contextIndexPath = contextResult.indexPath;
      contextWarnings.push(...contextResult.warnings);
      filesWritten.push(
        contextResult.indexPath,
        ...contextResult.bundledFiles,
        ...contextResult.rewrittenIrPaths,
      );
    } catch (error) {
      if (error instanceof ContextBuildError) {
        throw new BuildError(error.message);
      }
      throw error;
    }
  }

  return {
    workspaceRoot,
    outputDir,
    filesWritten,
    vendoredPackages,
    lockWritten: resolved.written,
    contextIndexPath,
    contextWarnings,
    compileWarnings,
  };
}
