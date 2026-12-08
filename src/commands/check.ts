import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { load as loadYaml } from "js-yaml";
import { collectOperations, type ApiOperation } from "../render/openapi.js";
import { findWorkspaceRoot } from "../workspace/find-workspace.js";
import { compileProduct } from "./render.js";

/**
 * Conformance v0: compares the operations the contract declares (`@api` with
 * method and path) against an implementation's published OpenAPI document.
 */

export interface CheckOptions {
  readonly workspaceRoot?: string;
  /** The implementation's OpenAPI document (JSON or YAML); relative paths start at the workspace root, like `-o`. */
  readonly openapi: string;
  readonly offline?: boolean;
}

export enum FindingLevel {
  Error = "error",
  Warning = "warning",
}

export interface Finding {
  readonly level: FindingLevel;
  readonly message: string;
}

export interface CheckResult {
  readonly checked: number;
  readonly findings: readonly Finding[];
}

export class CheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckError";
  }
}

type Json = Record<string, unknown>;
const METHODS = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];

/** Route identity ignores parameter names: `/orders/{id}` ≡ `/orders/:orderId`. */
export function routeKey(method: string, path: string): string {
  const shape = path.replace(/:[A-Za-z_]\w*/g, "{}").replace(/\{[^}]*\}/g, "{}").replace(/\/+$/, "") || "/";

  return `${method.toUpperCase()} ${shape}`;
}

function readDocument(path: string): Json {
  if (!existsSync(path)) throw new CheckError(`OpenAPI document not found: ${path}`);
  const source = readFileSync(path, "utf8");
  const parsed = path.endsWith(".json") ? (JSON.parse(source) as unknown) : loadYaml(source);
  if (parsed === null || typeof parsed !== "object" || !("paths" in parsed)) {
    throw new CheckError(`${path} is not an OpenAPI document (no 'paths')`);
  }

  return parsed as Json;
}

interface ImplementedOperation {
  readonly label: string;
  readonly operation: Json;
}

function implementationOperations(doc: Json): Map<string, ImplementedOperation> {
  const operations = new Map<string, ImplementedOperation>();
  for (const [path, item] of Object.entries((doc["paths"] ?? {}) as Json)) {
    for (const [method, operation] of Object.entries((item ?? {}) as Json)) {
      if (!METHODS.includes(method)) continue;
      operations.set(routeKey(method, path), { label: `${method.toUpperCase()} ${path}`, operation: (operation ?? {}) as Json });
    }
  }

  return operations;
}

/** The `$ref` name of a body: OpenAPI 3 nests it under `content`, Swagger 2 puts `schema` on the holder. */
function refName(holder: unknown): string | undefined {
  const node = (holder ?? {}) as Json;
  const content = (node["content"] ?? {}) as Json;
  const media = (content["application/json"] ?? Object.values(content)[0]) as Json | undefined;
  const schema = (media !== undefined ? media["schema"] : node["schema"]) as Json | undefined;
  const ref = schema?.["$ref"];

  return typeof ref === "string" ? ref.split("/").at(-1) : undefined;
}

function successSchema(operation: Json): string | undefined {
  const responses = (operation["responses"] ?? {}) as Json;
  const success = Object.keys(responses).filter((code) => /^2\d\d$/.test(code)).sort();

  return success.map((code) => refName(responses[code])).find(Boolean);
}

function requestSchema(operation: Json): string | undefined {
  const parameters = Array.isArray(operation["parameters"]) ? (operation["parameters"] as Json[]) : [];

  return refName(operation["requestBody"]) ?? refName(parameters.find((p) => p?.["in"] === "body"));
}

function compareSchema(where: string, what: string, declared: unknown, actual: string | undefined): Finding[] {
  if (declared === undefined) return [];
  if (actual === undefined) {
    return [{ level: FindingLevel.Warning, message: `${where}: declares ${what} ${String(declared)}, implementation publishes no schema` }];
  }
  if (actual !== String(declared)) {
    return [{ level: FindingLevel.Error, message: `${where}: ${what} is ${actual}, contract declares ${String(declared)}` }];
  }

  return [];
}

function checkOperation(op: ApiOperation, implementation: Json | undefined): Finding[] {
  const where = `${op.method} ${op.path} (${op.id}, module ${op.module}, service ${op.service})`;
  if (implementation === undefined) {
    return [{ level: FindingLevel.Error, message: `${where}: declared but not implemented` }];
  }
  const modifiers = (op.item["modifiers"] ?? {}) as Json;

  return [
    ...compareSchema(where, "response", modifiers["output"], successSchema(implementation)),
    ...compareSchema(where, "request body", modifiers["input"], requestSchema(implementation)),
  ];
}

export async function runCheck(options: CheckOptions): Promise<CheckResult> {
  const workspaceRoot = options.workspaceRoot ? resolve(options.workspaceRoot) : findWorkspaceRoot();
  const implementation = implementationOperations(readDocument(resolve(workspaceRoot, options.openapi)));
  const product = await compileProduct(workspaceRoot, options.offline);
  const routed = collectOperations(product).filter((op) => op.method !== "" && op.path !== "");
  const declared = new Set(routed.map((op) => routeKey(op.method, op.path)));
  const findings = routed.flatMap((op) =>
    checkOperation(op, implementation.get(routeKey(op.method, op.path))?.operation),
  );
  const undeclared = [...implementation.entries()].filter(([key]) => !declared.has(key)).map(([, impl]) => impl.label);
  for (const label of undeclared.sort()) {
    findings.push({ level: FindingLevel.Warning, message: `${label}: implemented but not declared in the contract` });
  }

  return { checked: routed.length, findings };
}
