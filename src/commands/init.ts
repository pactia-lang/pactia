import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderMinimalProductPactia } from "../templates/init-template.js";
import { serializeWorkspaceToml } from "../resolve/workspace-toml.js";
import { draftProduct } from "../init-from/draft-product.js";

export interface InitOptions {
  readonly directory: string;
  readonly name?: string;
  /** Draft product.pactia from this repository's agent instructions and OpenAPI files. */
  readonly from?: string;
}

export interface InitResult {
  readonly workspaceRoot: string;
  readonly productName: string;
  /** Files the draft was built from (with `from`). */
  readonly draftedFrom: readonly string[];
  /** The draft uses kernel tags: run `pactia add kernel` before building. */
  readonly needsKernel: boolean;
}

export class InitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InitError";
  }
}

function toProductName(directory: string, explicit?: string): string {
  if (explicit) {
    return explicit.replace(/[^A-Za-z0-9_]/g, "");
  }
  const base = directory.split("/").pop() ?? "Product";
  const parts = base.split(/[-_]/).filter((part) => part.length > 0);
  if (parts.length === 0) return "Product";
  return parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

export function runInit(options: InitOptions): InitResult {
  const workspaceRoot = resolve(options.directory);
  if (existsSync(workspaceRoot) && existsSync(join(workspaceRoot, "pactia.toml"))) {
    throw new InitError(`Workspace already exists at '${workspaceRoot}'`);
  }

  mkdirSync(workspaceRoot, { recursive: true });
  const slug = workspaceRoot.split("/").pop() ?? "product";
  const productName = toProductName(slug, options.name);

  const toml = serializeWorkspaceToml({
    name: slug,
    version: "0.1.0",
    dependencies: new Map(),
  });

  if (options.from !== undefined && !existsSync(options.from)) {
    throw new InitError(`--from: no such directory '${options.from}'`);
  }
  const draft = options.from === undefined ? undefined : draftProduct(options.from, productName, workspaceRoot);

  writeFileSync(join(workspaceRoot, "pactia.toml"), toml, "utf8");
  writeFileSync(
    join(workspaceRoot, "product.pactia"),
    draft?.source ?? renderMinimalProductPactia(productName),
    "utf8",
  );

  return {
    workspaceRoot,
    productName,
    draftedFrom: draft?.sources ?? [],
    needsKernel: draft?.needsKernel ?? false,
  };
}
