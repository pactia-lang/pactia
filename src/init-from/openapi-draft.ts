/**
 * Drafts Pactia from OpenAPI 3.x / Swagger 2 documents: operations become `@api`
 * tags grouped into services by their first tag; object schemas become `@entity`
 * and string enums `@enum`. Only `$ref` request and response bodies become
 * `@@input` / `@@output`. Deterministic: same documents, same draft.
 */

type Json = Record<string, unknown>;

export interface DraftOperation {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly summary?: string;
  readonly input?: string;
  readonly output?: string;
}

export interface DraftField {
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean;
}

export interface ApiDraft {
  readonly services: ReadonlyMap<string, readonly DraftOperation[]>;
  readonly entities: ReadonlyMap<string, readonly DraftField[]>;
  readonly enums: ReadonlyMap<string, readonly string[]>;
}

const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"];

const asJson = (value: unknown): Json => (value !== null && typeof value === "object" ? (value as Json) : {});

/** `listOrders`, `list-orders` → `list_orders`. */
export function snakeIdentifier(raw: string): string {
  const snake = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();

  return /^[a-z]/.test(snake) ? snake : `op_${snake}`;
}

/** `order-item`, `order_item` → `OrderItem`. */
export function typeName(raw: string): string {
  const name = raw
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

  return /^[A-Z]/.test(name) ? name : `T${name}`;
}

/** A one-line Pactia string literal: `\\` and `"` are escaped, whitespace runs collapse. */
export function pactiaString(raw: string): string {
  return `"${raw.replace(/\s+/g, " ").trim().replace(/["\\]/g, (c) => `\\${c}`)}"`;
}

function refName(schema: unknown): string | undefined {
  const ref = asJson(schema)["$ref"];

  return typeof ref === "string" ? typeName(ref.split("/").at(-1) ?? "") : undefined;
}

const FORMATS: Readonly<Record<string, string>> = { uuid: "uuid", "date-time": "datetime", date: "date", email: "email" };
const TYPES: Readonly<Record<string, string>> = { integer: "int", number: "float", boolean: "bool", object: "json" };

function fieldType(schema: Json): string {
  const ref = refName(schema);
  if (ref !== undefined) return ref;
  if (schema["type"] === "array") return `${fieldType(asJson(schema["items"]))}[]`;
  const format = FORMATS[String(schema["format"] ?? "")];
  if (schema["type"] === "string" || schema["type"] === undefined) return format ?? "string";

  return TYPES[String(schema["type"])] ?? "string";
}

function jsonSchema(holder: unknown): unknown {
  const node = asJson(holder);
  const content = asJson(node["content"]);
  const json = content["application/json"] ?? Object.values(content)[0];

  return json !== undefined ? asJson(json)["schema"] : node["schema"];
}

function requestType(operation: Json): string | undefined {
  const parameters = Array.isArray(operation["parameters"]) ? operation["parameters"].map(asJson) : [];
  const body = parameters.find((parameter) => parameter["in"] === "body");

  return refName(jsonSchema(operation["requestBody"])) ?? refName(body?.["schema"]);
}

function responseType(operation: Json): string | undefined {
  const responses = asJson(operation["responses"]);
  const success = Object.keys(responses).filter((code) => /^2\d\d$/.test(code)).sort();

  return success.map((code) => refName(jsonSchema(responses[code]))).find((name) => name !== undefined);
}

function fallbackId(method: string, path: string): string {
  // `/api/v1/orders/{id}` → `get_orders_by_id`: version prefixes add nothing to the name.
  const parts = path
    .split("/")
    .filter((part) => part !== "" && part !== "api" && !/^v\d+$/.test(part))
    .map((part) => part.replace(/^[{:](\w+)}?$/, "by_$1"));

  return snakeIdentifier([method, ...parts].join("_"));
}

interface DraftBuilder {
  readonly services: Map<string, DraftOperation[]>;
  readonly entities: Map<string, DraftField[]>;
  readonly enums: Map<string, string[]>;
  readonly ids: Set<string>;
}

function uniqueId(builder: DraftBuilder, wanted: string): string {
  let id = wanted;
  for (let n = 2; builder.ids.has(id); n += 1) id = `${wanted}_${n}`;
  builder.ids.add(id);

  return id;
}

function addOperation(builder: DraftBuilder, method: string, path: string, operation: Json): void {
  const tags = Array.isArray(operation["tags"]) ? operation["tags"].map(String) : [];
  const service = `${typeName(tags[0] ?? "Api")}Service`;
  const summary = operation["summary"] ?? operation["description"];
  const draft: DraftOperation = {
    id: uniqueId(builder, snakeIdentifier(String(operation["operationId"] ?? fallbackId(method, path)))),
    method: method.toUpperCase(),
    path,
    ...(typeof summary === "string" && summary.trim() !== "" ? { summary: summary.split("\n")[0]!.trim() } : {}),
    ...(requestType(operation) !== undefined ? { input: requestType(operation) } : {}),
    ...(responseType(operation) !== undefined ? { output: responseType(operation) } : {}),
  };
  builder.services.set(service, [...(builder.services.get(service) ?? []), draft]);
}

function addSchema(builder: DraftBuilder, rawName: string, schema: Json): void {
  const name = typeName(rawName);
  if (Array.isArray(schema["enum"])) {
    builder.enums.set(name, schema["enum"].map(String));

    return;
  }
  const properties = asJson(schema["properties"]);
  if (schema["type"] !== "object" && Object.keys(properties).length === 0) return;
  const required = new Set(Array.isArray(schema["required"]) ? schema["required"].map(String) : []);
  builder.entities.set(
    name,
    Object.entries(properties).map(([field, value]) => ({
      name: /^[A-Za-z_]\w*$/.test(field) ? field : snakeIdentifier(field),
      type: fieldType(asJson(value)),
      nullable: !required.has(field) || asJson(value)["nullable"] === true,
    })),
  );
}

/** True when the parsed value looks like an OpenAPI or Swagger document. */
export function isOpenApiDocument(value: unknown): value is Json {
  const doc = asJson(value);

  return ("openapi" in doc || "swagger" in doc) && typeof doc["paths"] === "object";
}

export function draftFromOpenApi(documents: readonly Json[]): ApiDraft {
  const builder: DraftBuilder = { services: new Map(), entities: new Map(), enums: new Map(), ids: new Set() };
  for (const doc of documents) {
    for (const [path, item] of Object.entries(asJson(doc["paths"]))) {
      for (const [method, operation] of Object.entries(asJson(item))) {
        if (METHODS.includes(method)) addOperation(builder, method, path, asJson(operation));
      }
    }
    const schemas = { ...asJson(doc["definitions"]), ...asJson(asJson(doc["components"])["schemas"]) };
    for (const [name, schema] of Object.entries(schemas)) addSchema(builder, name, asJson(schema));
  }

  return builder;
}

const enumValue = (value: string): string => (/^[A-Za-z_]\w*$/.test(value) ? value : pactiaString(value));

function modelLines(draft: ApiDraft): string[] {
  const enums = [...draft.enums].map(([name, values]) => [
    `@enum ${name} {`,
    `  values: [${values.map(enumValue).join(", ")}],`,
    "}",
  ]);
  const entities = [...draft.entities].map(([name, fields]) => [
    `@entity ${name} {`,
    ...fields.flatMap((f) => [...(f.nullable ? ["  @@nullable"] : []), `  ${f.name}: ${f.type},`]),
    "}",
  ]);

  return [...enums, ...entities].flatMap((block, i) => (i === 0 ? block : ["", ...block]));
}

function operationLines(op: DraftOperation): string[] {
  return [
    ...(op.input !== undefined ? [`@@input ${op.input}`] : []),
    ...(op.output !== undefined ? [`@@output ${op.output}`] : []),
    `@api ${op.id} {`,
    `  method: ${op.method},`,
    `  path: ${pactiaString(op.path)},`,
    ...(op.summary !== undefined ? [`  summary: ${pactiaString(op.summary)},`] : []),
    "}",
  ];
}

const indent = (lines: readonly string[], spaces: number): string[] =>
  lines.map((line) => (line.length > 0 ? `${" ".repeat(spaces)}${line}` : line));

/** The `module api { ... }` block, unindented. Empty when the documents declare nothing. */
export function renderApiModule(draft: ApiDraft): string[] {
  if (draft.services.size === 0 && draft.entities.size === 0 && draft.enums.size === 0) return [];
  const model = modelLines(draft);
  const services = [...draft.services].map(([name, ops]) => [
    `service ${name} {`,
    ...indent(ops.flatMap((op, i) => (i === 0 ? operationLines(op) : ["", ...operationLines(op)])), 2),
    "}",
  ]);
  const body = [
    ...(model.length > 0 ? ["model api_model {", ...indent(model, 2), "}"] : []),
    ...services.flatMap((block) => ["", ...block]),
  ];

  return ["module api {", ...indent(body[0] === "" ? body.slice(1) : body, 2), "}"];
}
