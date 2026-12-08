import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { load as loadYaml } from "js-yaml";
import { isRenderedByPactia, markdownToPactiaLines } from "./markdown-prose.js";
import { draftFromOpenApi, isOpenApiDocument, renderApiModule } from "./openapi-draft.js";

/**
 * `pactia init --from <repo>`: a first draft of product.pactia from what the
 * repository already has. No LLM; a human reviews the result.
 */

const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md", ".cursorrules", ".github/copilot-instructions.md", ".windsurfrules"];
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "out", "target", "vendor", ".pactia", "coverage", ".venv"]);
const OPENAPI_NAME = /^(openapi|swagger)([.-][\w.-]+)?\.(json|ya?ml)$|\.openapi\.(json|ya?ml)$/i;
const MAX_DEPTH = 4;

export interface ProductDraft {
  readonly source: string;
  /** Repository-relative files the draft was built from, in the order used. */
  readonly sources: readonly string[];
  /** True when the draft uses kernel tags and needs `pactia add kernel`. */
  readonly needsKernel: boolean;
}

function walk(root: string, dir: string, depth: number, skip: string, found: string[]): void {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (path === skip) continue;
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat?.isDirectory() && depth < MAX_DEPTH && !SKIP_DIRS.has(name)) walk(root, path, depth + 1, skip, found);
    if (stat?.isFile() && OPENAPI_NAME.test(name)) found.push(relative(root, path));
  }
}

function instructionFiles(root: string): string[] {
  const cursorDir = join(root, ".cursor", "rules");
  const cursorRules = existsSync(cursorDir)
    ? readdirSync(cursorDir).filter((name) => name.endsWith(".mdc")).sort().map((name) => `.cursor/rules/${name}`)
    : [];

  return [...INSTRUCTION_FILES, ...cursorRules].filter((file) => existsSync(join(root, file)));
}

function parseDocument(path: string): unknown {
  try {
    const text = readFileSync(path, "utf8");

    return path.endsWith(".json") ? JSON.parse(text) : loadYaml(text);
  } catch {
    return undefined;
  }
}

function proseSections(root: string): { readonly lines: string[]; readonly used: string[] } {
  const lines: string[] = [];
  const used: string[] = [];
  for (const file of instructionFiles(root)) {
    const text = readFileSync(join(root, file), "utf8");
    const body = isRenderedByPactia(text) ? [] : markdownToPactiaLines(text);
    if (body.length === 0) continue;
    used.push(file);
    lines.push(...(lines.length > 0 ? [""] : []), `// From ${file}`, ...body);
  }

  return { lines, used };
}

const indent = (lines: readonly string[]): string[] => lines.map((line) => (line.length > 0 ? `  ${line}` : line));

export function draftProduct(repoRoot: string, productName: string, workspaceRoot: string): ProductDraft {
  const root = resolve(repoRoot);
  const prose = proseSections(root);
  const candidates: string[] = [];
  walk(root, root, 0, resolve(workspaceRoot), candidates);
  const documents = candidates.map((file) => ({ file, doc: parseDocument(join(root, file)) }));
  const apis = documents.filter((entry) => isOpenApiDocument(entry.doc));
  const api = renderApiModule(draftFromOpenApi(apis.map((entry) => entry.doc as Record<string, unknown>)));
  const intro = [
    `> ${productName} — draft from \`pactia init --from\`. Review every line, then delete this one.`,
    ...(apis.length > 0 ? [`// API drafted from ${apis.map((entry) => entry.file).join(", ")}`] : []),
  ];
  const body = [...intro, ...(prose.lines.length > 0 ? ["", ...prose.lines] : []), ...(api.length > 0 ? ["", ...api] : [])];
  const source = [
    "pactia 1.0",
    "",
    ...(api.length > 0 ? ["import @pactia/kernel;", ""] : []),
    `product ${productName} {`,
    ...indent(body),
    "}",
    "",
  ].join("\n");

  return { source, sources: [...prose.used, ...apis.map((entry) => entry.file)], needsKernel: api.length > 0 };
}
