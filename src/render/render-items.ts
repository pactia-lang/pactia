import type { IrItem } from "./ir-model.js";

/**
 * Renders IR items as Markdown bullets for coding agents. Output depends only
 * on the IR, so the same IR always yields the same bytes.
 */

const HIDDEN_KEYS = new Set([
  "tag", "kind", "id", "name", "text", "guide", "provenance", "macro", "macros",
  "modifiers", "modifierTags", "fields", "body",
]);
const MACRO_PROVENANCE = "MACRO";

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Scalars as-is, arrays comma-joined, objects as `key value` pairs. */
export function formatValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(formatValue).join(", ");
  if (value !== null && typeof value === "object") {
    return Object.entries(value).map(([k, v]) => `${k} ${formatValue(v)}`).join("; ");
  }

  return String(value);
}

function code(value: string): string {
  return `\`${value}\``;
}

function originNote(item: IrItem): string {
  const macro = str(item["macro"]);
  if (macro !== undefined) return ` *(from #${macro})*`;

  return item["provenance"] === MACRO_PROVENANCE ? " *(from a macro)*" : "";
}

/**
 * Authors wrap one sentence over several `>` lines. A line continues the one
 * before it when that line has not ended a sentence and this one starts in
 * lowercase or with a parenthesis.
 */
export function continuesProse(previous: string, next: string): boolean {
  return !/[.!?:]["'`)*]*$/.test(previous.trimEnd()) && /^[a-z(]/.test(next.trimStart());
}

export function joinWrappedProse(lines: readonly string[]): string[] {
  const joined: string[] = [];
  for (const line of lines) {
    const last = joined.at(-1);
    if (last !== undefined && continuesProse(last, line)) joined[joined.length - 1] = `${last} ${line.trim()}`;
    else joined.push(line);
  }

  return joined;
}

function proseOf(item: IrItem): string[] {
  const guide = item["guide"];
  if (Array.isArray(guide)) return joinWrappedProse(guide.filter((line): line is string => typeof line === "string"));
  const text = str(item["text"]);

  return text === undefined ? [] : [text];
}

function extraFields(item: IrItem, skip: readonly string[] = []): string[] {
  return Object.entries(item)
    .filter(([key, value]) => !HIDDEN_KEYS.has(key) && !skip.includes(key) && value !== "")
    .map(([key, value]) => `${key}: ${formatValue(value)}`);
}

function modifierLines(item: IrItem): string[] {
  const lines: string[] = [];
  const modifiers = record(item["modifiers"]);
  const macros = Array.isArray(item["macros"]) ? item["macros"].map(String) : [];
  for (const [name, value] of Object.entries(modifiers)) {
    if (macros.includes(name)) lines.push(`#${name}: ${formatValue(value)}`);
    else if (name === "output") lines.push(`Returns ${code(formatValue(value))}`);
    else if (name === "input") lines.push(`Accepts ${code(formatValue(value))}`);
    else if (name === "throws") lines.push(`Errors: ${formatValue(record(value)["names"] ?? value)}`);
    else lines.push(`${name}: ${formatValue(value)}`);
  }
  if (macros.length > 0) {
    lines.push(`Shaped by: ${macros.map((m) => `#${m}`).join(", ")}`);
  }
  const bare = (item["modifierTags"] as unknown[] | undefined)?.filter((t) => !(String(t) in modifiers)) ?? [];
  if (bare.length > 0) lines.push(`Marked: ${bare.map((t) => `@@${String(t)}`).join(", ")}`);

  return lines;
}

function bullet(head: string, details: readonly string[]): string[] {
  return [`- ${head}`, ...details.map((line) => `  - ${line}`)];
}

function renderApi(item: IrItem): string[] {
  const id = str(item["id"]) ?? "operation";
  const method = str(item["method"]);
  const path = str(item["path"]);
  const route = method !== undefined || path !== undefined ? ` — ${[method, path].filter(Boolean).join(" ")}` : "";
  const summary = str(item["summary"]);
  const head = `**Operation ${code(id)}**${route}${summary ? `: ${summary}` : ""}${originNote(item)}`;

  return bullet(head, [...proseOf(item), ...modifierLines(item), ...extraFields(item, ["method", "path", "summary"])]);
}

function renderAuth(item: IrItem): string[] {
  const parts = (["roles", "scopes", "actors"] as const)
    .filter((key) => item[key] !== undefined)
    .map((key) => `${key} ${formatValue(item[key])}`);

  return bullet(`**Access:** ${parts.join("; ") || "authenticated callers"}${originNote(item)}`, proseOf(item));
}

function renderEntity(item: IrItem): string[] {
  const name = str(item["name"]) ?? "entity";
  const columns = (Array.isArray(item["fields"]) ? (item["fields"] as IrItem[]) : []).map((field) => {
    const marks = Array.isArray(field["modifierTags"]) ? ` (${(field["modifierTags"] as unknown[]).join(", ")})` : "";
    const type = `${String(field["type"] ?? "")}${field["array"] === true ? "[]" : ""}`;

    return `${code(String(field["name"]))}: ${type}${field["optional"] === true ? "?" : ""}${marks}`;
  });

  return bullet(`**Entity ${code(name)}**${originNote(item)}`, [...proseOf(item), ...extraFields(item), ...columns]);
}

/** Readable names for common kernel tags; any other tag shows as `@tag`. */
const TAG_LABELS: Readonly<Record<string, string>> = {
  stack: "Technology stack",
  test: "Acceptance test",
  rule: "Rule",
  must: "Obligation",
  event: "Event",
  error: "Error",
  enum: "Enum",
  config: "Configuration",
  security: "Security",
  tenancy: "Tenancy",
  integration: "Integration",
};

function renderGeneric(item: IrItem): string[] {
  const tag = String(item["tag"]);
  const label = str(item["id"]) ?? str(item["name"]);
  const head = `**${TAG_LABELS[tag] ?? `@${tag}`}**${label ? ` ${code(label)}` : ""}${originNote(item)}`;

  return bullet(head, [...proseOf(item), ...modifierLines(item), ...extraFields(item)]);
}

const TAG_RENDERERS: Readonly<Record<string, (item: IrItem) => string[]>> = {
  api: renderApi,
  auth: renderAuth,
  entity: renderEntity,
};

/** Nested hosts (environments in `@deploy`, surfaces in `@api`) render as indented bullets. */
function nestedLines(item: IrItem): string[] {
  const body = item["body"];
  if (!Array.isArray(body)) return [];

  return mergeWrappedProse(body as IrItem[]).flatMap(renderItem).map((line) => `  ${line}`);
}

/** One IR item → Markdown lines. Prose is guidance; tags are rules. */
export function renderItem(item: IrItem): string[] {
  return [...renderOwnLines(item), ...nestedLines(item)];
}

function renderOwnLines(item: IrItem): string[] {
  // Prose, including anonymous blocks such as `@guide { > … }`, is guidance.
  if (item["kind"] === "prose" || item["provenance"] === "GUIDANCE") {
    return [`- ${String(item["text"])}${originNote(item)}`];
  }
  if (item["tag"] === undefined) return [];
  const renderer = TAG_RENDERERS[String(item["tag"])] ?? renderGeneric;

  return renderer(item);
}

const isPlainProse = (item: IrItem): boolean => item["kind"] === "prose" && typeof item["text"] === "string";

/** Consecutive prose items from the same origin that wrap one sentence become one item. */
function mergeWrappedProse(items: readonly IrItem[]): IrItem[] {
  const merged: IrItem[] = [];
  for (const item of items) {
    const last = merged.at(-1);
    const sameOrigin = last !== undefined && isPlainProse(last) && isPlainProse(item) && last["macro"] === item["macro"];
    if (sameOrigin && continuesProse(String(last["text"]), String(item["text"]))) {
      merged[merged.length - 1] = { ...last, text: `${String(last["text"])} ${String(item["text"]).trim()}` };
    } else {
      merged.push(item);
    }
  }

  return merged;
}

export function renderItems(items: readonly IrItem[]): string[] {
  return mergeWrappedProse(items).flatMap(renderItem);
}
