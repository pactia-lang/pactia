export interface WorkspaceToml {
  readonly name: string;
  readonly version: string;
  /** Registry dependencies: coordinate → semver range. */
  readonly dependencies: ReadonlyMap<string, string>;
  /** Path dependencies, `"@x/y" = { path = "stack/y" }`: coordinate → folder relative to the workspace. */
  readonly paths: ReadonlyMap<string, string>;
}

const PATH_DEPENDENCY = /^\{\s*path\s*=\s*["']([^"']+)["']\s*\}$/;

type TomlSection = "none" | "package" | "dependencies";

function unquote(value: string): string {
  return value.trim().replace(/^["']|["']$/g, "");
}

export class WorkspaceTomlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceTomlError";
  }
}

export function parseWorkspaceToml(source: string): WorkspaceToml {
  let name = "unnamed";
  let version = "0.1.0";
  let sectionFound = false;
  const dependencies = new Map<string, string>();
  const paths = new Map<string, string>();
  let section: TomlSection = "none";

  for (const rawLine of source.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;

    if (line === "[package]") {
      section = "package";
      sectionFound = true;
      continue;
    }
    if (line === "[dependencies]") {
      section = "dependencies";
      continue;
    }
    if (line.startsWith("[")) {
      const lower = line.toLowerCase();
      if (lower === "[package]") {
        console.warn(`pactia.toml: section header '${line}' has wrong case — use '[package]'`);
      } else if (lower === "[dependencies]") {
        console.warn(`pactia.toml: section header '${line}' has wrong case — use '[dependencies]'`);
      }
      section = "none";
      continue;
    }

    const kv = /^([^=]+)=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = unquote(kv[1]!.trim());
    const value = unquote(kv[2]!.trim());

    if (section === "package") {
      if (key === "name") name = value;
      if (key === "version") version = value;
    } else if (section === "dependencies") {
      const path = PATH_DEPENDENCY.exec(kv[2]!.trim());
      if (path) paths.set(key, path[1]!);
      else dependencies.set(key, value);
    }
  }

  if (!sectionFound) {
    throw new WorkspaceTomlError(
      "pactia.toml is missing required [package] section",
    );
  }

  return { name, version, dependencies, paths };
}

export function serializeWorkspaceToml(
  manifest: Omit<WorkspaceToml, "paths"> & { readonly paths?: WorkspaceToml["paths"] },
): string {
  const lines = [
    "[package]",
    `name = "${manifest.name}"`,
    `version = "${manifest.version}"`,
    "",
    "[dependencies]",
  ];
  const entries = [
    ...[...manifest.dependencies].map(([coordinate, range]) => dependencyLine(coordinate, range)),
    ...[...(manifest.paths ?? new Map<string, string>())].map(([coordinate, path]) => pathDependencyLine(coordinate, path)),
  ];
  lines.push(...entries.sort((left, right) => left.localeCompare(right)));

  return `${lines.join("\n")}\n`;
}

const dependencyLine = (coordinate: string, range: string): string => `"${coordinate}" = "${range}"`;
const pathDependencyLine = (coordinate: string, path: string): string => `"${coordinate}" = { path = "${path}" }`;

function dependencyKey(line: string): string | undefined {
  const kv = /^([^=#]+)=/.exec(line.trim());

  return kv ? unquote(kv[1]!.trim()) : undefined;
}

/**
 * Rewrites only the `[dependencies]` entry for `coordinate`; every other line,
 * comment and key (such as `kind`) stays as written.
 */
function editDependency(source: string, coordinate: string, line: string | undefined): string {
  parseWorkspaceToml(source);
  const lines = source.replace(/\n$/, "").split("\n");
  const header = lines.findIndex((l) => l.trim() === "[dependencies]");
  if (header === -1) {
    return line === undefined ? source : `${lines.join("\n")}\n\n[dependencies]\n${line}\n`;
  }
  let end = lines.findIndex((l, i) => i > header && l.trim().startsWith("["));
  if (end === -1) end = lines.length;
  const existing = lines.findIndex((l, i) => i > header && i < end && dependencyKey(l) === coordinate);
  if (existing === -1 && line === undefined) return source;
  if (existing !== -1) {
    lines.splice(existing, 1, ...(line === undefined ? [] : [line]));
  } else if (line !== undefined) {
    let last = end;
    while (last > header + 1 && lines[last - 1]!.trim() === "") last -= 1;
    lines.splice(last, 0, line);
  }

  return `${lines.join("\n")}\n`;
}

export function upsertDependency(source: string, coordinate: string, range: string): string {
  return editDependency(source, coordinate, dependencyLine(coordinate, range));
}

export function upsertPathDependency(source: string, coordinate: string, path: string): string {
  return editDependency(source, coordinate, pathDependencyLine(coordinate, path));
}

export function removeDependency(source: string, coordinate: string): string {
  return editDependency(source, coordinate, undefined);
}
