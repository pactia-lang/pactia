import type { IrItem, ProductIr } from "./ir-model.js";

/**
 * OpenAPI 3.1 view of the contract: every `@api` with a method and path becomes
 * an operation; model entities become component schemas. Pactia facts without an
 * OpenAPI equivalent travel as `x-pactia-*` extensions. Deterministic output.
 */

type Json = Record<string, unknown>;

const SCALARS: Readonly<Record<string, Json>> = {
  UUID: { type: "string", format: "uuid" },
  STRING: { type: "string" },
  TEXT: { type: "string" },
  EMAIL: { type: "string", format: "email" },
  INT: { type: "integer" },
  INTEGER: { type: "integer" },
  FLOAT: { type: "number" },
  DECIMAL: { type: "number" },
  NUMBER: { type: "number" },
  BOOL: { type: "boolean" },
  BOOLEAN: { type: "boolean" },
  DATE: { type: "string", format: "date" },
  DATETIME: { type: "string", format: "date-time" },
  TIMESTAMP: { type: "string", format: "date-time" },
  JSON: { type: "object" },
};

export interface ApiOperation {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly module: string;
  readonly service: string;
  readonly item: IrItem;
}

/** Every operation in the product, routed or not, with where it was declared. */
export function collectOperations(product: ProductIr): readonly ApiOperation[] {
  return product.modules.flatMap((module) =>
    module.services.flatMap((service) =>
      service.body
        .filter((item) => item["tag"] === "api")
        .map((item) => ({
          id: String(item["id"] ?? ""),
          method: String(item["method"] ?? "").toUpperCase(),
          path: String(item["path"] ?? ""),
          module: module.name,
          service: service.name,
          item,
        })),
    ),
  );
}

/** `/orders/:id` and `/orders/{id}` are the same route. */
export function normalizePath(path: string): string {
  return path.replace(/:([A-Za-z_]\w*)/g, "{$1}").replace(/\/+$/, "") || "/";
}

function typeSchema(type: string, enums: ReadonlySet<string>): Json {
  const scalar = SCALARS[type.toUpperCase()];
  if (scalar !== undefined && type === type.toUpperCase()) return { ...scalar };

  return enums.has(type) || /^[A-Z]/.test(type) ? { $ref: `#/components/schemas/${type}` } : { type: "string" };
}

function entitySchema(entity: IrItem, enums: ReadonlySet<string>): Json {
  const fields = Array.isArray(entity["fields"]) ? (entity["fields"] as IrItem[]) : [];
  const properties: Json = {};
  const required: string[] = [];
  for (const field of fields) {
    const name = String(field["name"]);
    const base = typeSchema(String(field["type"] ?? "STRING"), enums);
    const marks = Array.isArray(field["modifierTags"]) ? (field["modifierTags"] as string[]) : [];
    properties[name] = field["array"] === true ? { type: "array", items: base } : base;
    if (field["optional"] !== true && !marks.includes("nullable")) required.push(name);
  }

  return { type: "object", properties, ...(required.length > 0 ? { required } : {}) };
}

function componentSchemas(product: ProductIr): Json {
  const items = product.modules.flatMap((m) => m.model);
  const enums = new Set(items.filter((i) => i["tag"] === "enum").map((i) => String(i["name"])));
  const schemas: Json = {};
  for (const item of items) {
    const name = String(item["name"] ?? "");
    if (item["tag"] === "enum") schemas[name] = { type: "string", enum: item["values"] ?? [] };
    if (item["tag"] === "entity") schemas[name] = entitySchema(item, enums);
  }

  return Object.fromEntries(Object.entries(schemas).sort(([a], [b]) => a.localeCompare(b)));
}

function ref(name: unknown): Json {
  return { content: { "application/json": { schema: { $ref: `#/components/schemas/${String(name)}` } } } };
}

function operationObject(op: ApiOperation, roles: unknown): Json {
  const modifiers = (op.item["modifiers"] ?? {}) as Json;
  const throws = ((modifiers["throws"] ?? {}) as Json)["names"];
  const output = modifiers["output"];

  return {
    operationId: op.id,
    tags: [op.service],
    ...(typeof op.item["summary"] === "string" ? { summary: op.item["summary"] } : {}),
    ...(typeof op.item["text"] === "string" ? { description: op.item["text"] } : {}),
    ...(modifiers["input"] !== undefined ? { requestBody: { required: true, ...ref(modifiers["input"]) } } : {}),
    responses: { "200": output === undefined ? { description: "OK" } : { description: "OK", ...ref(output) } },
    ...(Array.isArray(throws) ? { "x-pactia-throws": throws } : {}),
    ...(roles !== undefined ? { "x-pactia-roles": roles } : {}),
    ...(Array.isArray(op.item["macros"]) ? { "x-pactia-macros": op.item["macros"] } : {}),
    "x-pactia-source": `module ${op.module}, service ${op.service}`,
  };
}

/** The roles of the nearest `@auth` declared before an operation in its service. */
function rolesBefore(product: ProductIr, op: ApiOperation): unknown {
  const service = product.modules.find((m) => m.name === op.module)?.services.find((s) => s.name === op.service);
  const index = service?.body.indexOf(op.item) ?? -1;
  const auth = service?.body.slice(0, index).reverse().find((item) => item["tag"] === "auth");

  return auth?.["roles"];
}

export function renderOpenApi(product: ProductIr): string {
  const operations = collectOperations(product);
  const routed = operations.filter((op) => op.method !== "" && op.path !== "");
  const paths: Record<string, Json> = {};
  for (const op of [...routed].sort((a, b) => `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`))) {
    const key = normalizePath(op.path);
    paths[key] = { ...(paths[key] ?? {}), [op.method.toLowerCase()]: operationObject(op, rolesBefore(product, op)) };
  }
  const unrouted = operations.filter((op) => !routed.includes(op)).map((op) => op.id);
  const document = {
    openapi: "3.1.0",
    info: { title: product.name, version: "0.0.0", description: `Generated by pactia render from ${product.entry}.` },
    paths,
    components: { schemas: componentSchemas(product) },
    ...(unrouted.length > 0 ? { "x-pactia-unrouted": unrouted } : {}),
  };

  return `${JSON.stringify(document, null, 2)}\n`;
}
