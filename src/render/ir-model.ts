/**
 * A read-only view of compiled Pactia IR, assembled from the JSON slices that
 * pactiac emits (`manifest.json`, `product.json`, module, model and service files).
 */

export type IrItem = Readonly<Record<string, unknown>>;

export interface ServiceIr {
  readonly name: string;
  readonly body: readonly IrItem[];
}

export interface ModuleIr {
  readonly name: string;
  /** Workspace-relative folder of the module, e.g. `modules/fleet/`. */
  readonly path: string;
  readonly body: readonly IrItem[];
  readonly model: readonly IrItem[];
  readonly services: readonly ServiceIr[];
}

export interface ProductIr {
  readonly name: string;
  readonly entry: string;
  readonly body: readonly IrItem[];
  readonly modules: readonly ModuleIr[];
}

export class IrReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IrReadError";
  }
}

interface ManifestModule {
  readonly name: string;
  readonly path: string;
  readonly module?: string;
  readonly model?: string;
  readonly services?: readonly { readonly name: string; readonly file: string }[];
}

const INPUT_PREFIX = "input/";

function parseSlice(files: ReadonlyMap<string, string>, path: string): Record<string, unknown> {
  const content = files.get(`${INPUT_PREFIX}${path}`) ?? files.get(path);
  if (content === undefined) {
    throw new IrReadError(`IR slice '${path}' is missing`);
  }

  return JSON.parse(content) as Record<string, unknown>;
}

function bodyOf(slice: Record<string, unknown>, root: string): readonly IrItem[] {
  const node = slice[root] as { body?: unknown } | undefined;

  return Array.isArray(node?.body) ? (node.body as IrItem[]) : [];
}

function nameOf(slice: Record<string, unknown>, root: string, fallback: string): string {
  const node = slice[root] as { name?: unknown } | undefined;

  return typeof node?.name === "string" ? node.name : fallback;
}

function readModule(files: ReadonlyMap<string, string>, entry: ManifestModule): ModuleIr {
  const base = entry.path.endsWith("/") ? entry.path : `${entry.path}/`;
  const optionalBody = (file: string | undefined, root: string): readonly IrItem[] =>
    file === undefined ? [] : bodyOf(parseSlice(files, `${base}${file}`), root);
  const services = (entry.services ?? []).map((service) => {
    const slice = parseSlice(files, `${base}${service.file}`);

    return { name: nameOf(slice, "service", service.name), body: bodyOf(slice, "service") };
  });

  return {
    name: entry.name,
    path: base,
    body: optionalBody(entry.module, "module"),
    model: optionalBody(entry.model, "model"),
    services,
  };
}

/** Builds the product view from the compiled slice map (`input/…` keys, JSON contents). */
export function readProductIr(files: ReadonlyMap<string, string>): ProductIr {
  const manifest = parseSlice(files, "manifest.json")["manifest"] as
    | { entry?: string; modules?: ManifestModule[] }
    | undefined;
  const product = parseSlice(files, "product.json");

  return {
    name: nameOf(product, "product", "Product"),
    entry: manifest?.entry ?? "product.pactia",
    body: bodyOf(product, "product"),
    modules: (manifest?.modules ?? []).map((entry) => readModule(files, entry)),
  };
}
