import type { IrItem, ModuleIr, ProductIr } from "../render/ir-model.js";
import { renderItems } from "../render/render-items.js";

/** Read-only MCP tools over the compiled IR. Every answer is Markdown. */

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

type Args = Readonly<Record<string, unknown>>;

const stringArg = (name: string, description: string): Record<string, unknown> => ({
  type: "object",
  properties: { [name]: { type: "string", description } },
  required: [name],
  additionalProperties: false,
});

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: "get_product_rules",
    description: "Product-wide rules and guidance: stack, tenancy, policies. Read this before changing any code.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_module_rules",
    description: "Every rule for one module: module facts, data model and all its services.",
    inputSchema: stringArg("module", "Module name, e.g. orders"),
  },
  {
    name: "get_service",
    description: "Rules for one service: access, operations, macros, tests.",
    inputSchema: stringArg("service", "Service name, e.g. OrderService"),
  },
  {
    name: "find_api",
    description: "Find operations by id, path or method+path, e.g. list_orders, /api/v1/orders or 'GET /api/v1/orders'.",
    inputSchema: stringArg("query", "Operation id, path, or 'METHOD /path'"),
  },
  {
    name: "list_provenance",
    description: "List facts by provenance label: Pactia, MACRO, GUIDANCE, PACKAGE.",
    inputSchema: stringArg("kind", "Provenance label"),
  },
];

function requireString(args: Args, name: string): string {
  const value = args[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ToolInputError(`'${name}' must be a non-empty string`);
  }

  return value.trim();
}

function block(title: string, lines: readonly string[]): string {
  return [`## ${title}`, "", ...(lines.length > 0 ? lines : ["(none)"])].join("\n");
}

function moduleText(module: ModuleIr): string {
  return [
    block(`Module ${module.name}`, renderItems(module.body)),
    block("Data model", renderItems(module.model)),
    ...module.services.map((s) => block(`Service ${s.name}`, renderItems(s.body))),
  ].join("\n\n");
}

function names<T extends { readonly name: string }>(items: readonly T[]): string {
  return items.map((item) => item.name).join(", ") || "(none)";
}

function findModule(product: ProductIr, args: Args): string {
  const name = requireString(args, "module");
  const module = product.modules.find((m) => m.name === name);
  if (module === undefined) throw new ToolInputError(`No module '${name}'. Modules: ${names(product.modules)}`);

  return moduleText(module);
}

function findService(product: ProductIr, args: Args): string {
  const name = requireString(args, "service");
  const services = product.modules.flatMap((m) => m.services.map((s) => ({ module: m.name, ...s })));
  const service = services.find((s) => s.name === name);
  if (service === undefined) throw new ToolInputError(`No service '${name}'. Services: ${names(services)}`);

  return block(`Service ${service.name} (module ${service.module})`, renderItems(service.body));
}

function matchesApi(item: IrItem, query: string): boolean {
  if (item["tag"] !== "api") return false;
  const route = `${String(item["method"] ?? "")} ${String(item["path"] ?? "")}`.trim().toLowerCase();
  const q = query.toLowerCase();

  return item["id"] === query || String(item["path"] ?? "").toLowerCase() === q || route === q;
}

/** Prose from the macros that shaped an operation, so the answer is self-contained. */
function macroGuidance(body: readonly IrItem[], api: IrItem): readonly IrItem[] {
  const macros = Array.isArray(api["macros"]) ? api["macros"].map(String) : [];

  return body.filter((item) => item["kind"] === "prose" && macros.includes(String(item["macro"])));
}

function findApi(product: ProductIr, args: Args): string {
  const query = requireString(args, "query");
  const hits = product.modules.flatMap((m) =>
    m.services.flatMap((s) => s.body.filter((item) => matchesApi(item, query)).map((item) => ({ m, s, item }))),
  );
  if (hits.length === 0) return `No operation matches '${query}'.`;

  return hits
    .map(({ m, s, item }) => block(`${s.name} in module ${m.name}`, renderItems([...macroGuidance(s.body, item), item])))
    .join("\n\n");
}

function allItems(product: ProductIr): readonly IrItem[] {
  return [
    ...product.body,
    ...product.modules.flatMap((m) => [...m.body, ...m.model, ...m.services.flatMap((s) => s.body)]),
  ];
}

function listProvenance(product: ProductIr, args: Args): string {
  const kind = requireString(args, "kind").toUpperCase();
  const wanted = kind === "PACTIA" ? "Pactia" : kind;
  const items = allItems(product).filter((item) => item["provenance"] === wanted);

  return block(`${wanted} facts (${items.length})`, renderItems(items));
}

const HANDLERS: Readonly<Record<string, (product: ProductIr, args: Args) => string>> = {
  get_product_rules: (product) => block(`${product.name} product rules`, renderItems(product.body)) +
    `\n\nModules: ${names(product.modules)}`,
  get_module_rules: findModule,
  get_service: findService,
  find_api: findApi,
  list_provenance: listProvenance,
};

/** Runs one tool. Throws ToolInputError for bad input or unknown names. */
export function callTool(product: ProductIr, name: string, args: Args): string {
  const handler = HANDLERS[name];
  if (handler === undefined) throw new ToolInputError(`Unknown tool '${name}'`);

  return handler(product, args);
}
