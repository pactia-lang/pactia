# pactia

[![CI](https://github.com/pactia-lang/pactia/actions/workflows/ci.yml/badge.svg)](https://github.com/pactia-lang/pactia/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/pactia-lang/pactia/branch/main/graph/badge.svg)](https://codecov.io/gh/pactia-lang/pactia)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.4.0-blue.svg)](https://github.com/pactia-lang/pactia/releases)

Package manager for Pactia workspaces. Resolves dependencies, vendors packages, and runs builds. Invokes [pactiac](https://github.com/pactia-lang/pactiac) (the compiler) under the hood.

## Commands

```bash
pactia init [<dir>] [--name <ProductName>] [--from <repo-dir>]
pactia add <@scope/name> [range | --path <package-dir>] [-C <workspace-dir>]
pactia install [-C <workspace-dir>]
pactia update [<@scope/name>] [-C <workspace-dir>]
pactia render [--target agents|claude|cursor|copilot|openapi|all] [-C <workspace-dir>] [-o <out-dir>] [--check]
pactia check --openapi <file> [-C <workspace-dir>]
pactia mcp [-C <workspace-dir>]
pactia build [-C <workspace-dir>] [-o <output-dir>] [--no-bundle-context] [--json|--format json]
pactia why <@scope/name> [-C <workspace-dir>] [--json]
pactia publish --dry-run [-C <package-dir>]
pactia outdated [-C <workspace-dir>] [--json]
pactia clean [-C <workspace-dir>] [-o <output-dir>]
```

## Start from an existing repo: `pactia init --from`

`pactia init contract --from .` drafts `contract/product.pactia` from what the repository already has:

- `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.windsurfrules`, `.github/copilot-instructions.md` and `.cursor/rules/*.mdc` become `>` prose. Headings and code blocks become `//` comments. Files that `pactia render` wrote are skipped.
- OpenAPI 3 and Swagger 2 files (`openapi.*`, `swagger.*`, `*.openapi.*`, up to four folders deep) become a `module api`: one service per OpenAPI tag, one `@api` per operation, `@entity` and `@enum` per schema, and `@@input` / `@@output` for `$ref` bodies.

The draft is deterministic and uses no LLM. It is a starting point for review, not a contract. When it contains operations, run `pactia add kernel` before `pactia build`. `pactia check --openapi` against the same documents then reports no drift.

## Agent instructions: `pactia render`

`pactia render` compiles the workspace and writes the product's rules where coding agents read them:

| Target | Files |
| --- | --- |
| `agents` (default) | `AGENTS.md` |
| `claude` | `CLAUDE.md` |
| `cursor` | `.cursor/rules/pactia.mdc` (`alwaysApply: true`) |
| `copilot` | `.github/copilot-instructions.md` |
| `openapi` | `openapi.json`: the contract's routed operations and data model as OpenAPI 3.1 |

`all` means the four instruction targets; ask for `openapi` by name.

- Use `-o <dir>` to write somewhere other than the workspace root, for example the repository root when the `.pactia` files live in a subfolder.
- When a module's folder (e.g. `modules/orders/`) exists under that directory, the module's rules go to a scoped file instead of the root one: `modules/orders/AGENTS.md`, `.cursor/rules/pactia-orders.mdc` with `globs`, or `.github/instructions/pactia-orders.instructions.md` with `applyTo`.
- Output depends only on the compiled IR: same sources, same bytes, no timestamps. Facts render in source order and name their origin, for example *(from #list)*.
- `pactia render --check` writes nothing and exits 1 if any file is missing or stale. Run it in CI or a pre-commit hook.

## Conformance: `pactia check`

`pactia check --openapi <file>` compares the operations the contract declares (every `@api` with a method and path) against the OpenAPI document an implementation publishes, in JSON or YAML. Like `-o`, a relative path starts at the workspace root:

- **error**: a declared operation is missing, or its response or request body schema differs from `@@output` / `@@input`.
- **warning**: the implementation publishes no schema for a declared input or output, or serves an operation the contract does not declare.

Routes match by shape, so `/orders/:id` and `/orders/{orderId}` are the same. Each finding names the operation, module and service. The command exits 1 on any error:

```text
error: GET /api/v1/orders/:id (get_order, module orders, service OrderService): declared but not implemented
warning: DELETE /api/v1/orders/{id}: implemented but not declared in the contract
3 declared operation(s) checked: 1 error(s), 1 warning(s)
```

`pactia render --target openapi` writes the contract's own view of the API, so a contract always passes against its own rendering.

### In CI

The repository is also a GitHub Action. It installs a pactia release, builds the workspace, runs `render --check` and, when `openapi` is set, `pactia check`:

```yaml
- uses: actions/checkout@v4
- uses: pactia-lang/pactia@v0.7.1
  with:
    workspace: pactia          # folder with pactia.toml (default ".")
    render-targets: agents     # empty skips the stale-instructions check
    render-output: ..          # where the rendered files are committed, relative to the workspace
    openapi: ../build/openapi.json  # relative to the workspace; empty skips conformance
```

## MCP server: `pactia mcp`

`pactia mcp` serves the compiled product over stdio as a read-only [MCP](https://modelcontextprotocol.io) server. Any MCP client can ask for exactly the rules it needs:

| Tool | Returns |
| --- | --- |
| `get_product_rules` | Product-wide rules and guidance, plus the module list |
| `get_module_rules` | One module: its facts, data model and every service |
| `get_service` | One service: access, operations, macros, tests |
| `find_api` | Operations matching an id, a path or `METHOD /path`, with the guidance of the macros that shaped them |
| `list_provenance` | Facts by label: `Pactia`, `MACRO`, `GUIDANCE`, `PACKAGE` |

The product is recompiled for each call, so answers follow edits to the `.pactia` sources. Example client configuration:

```json
{ "mcpServers": { "pactia": { "command": "pactia", "args": ["mcp", "-C", "/path/to/workspace"] } } }
```

`pactia add` and `pactia update` resolve semver ranges and write `pactia.lock`; without an explicit range, `add` pins `^major.minor` of the version it resolved. `pactia install` and `pactia build` use the lock only (pinned versions, digest verify). `pactia why` explains a locked dependency chain. `pactia publish --dry-run` checks a package tree before you tag. `pactia outdated` compares lock versions against available git tags. `pactia clean` removes `.pactia/packages/` and build output.

Default build output is **YAML** (`.yaml` files). Use `--json` to produce JSON (`.json` files). `--json` also enables structured JSON output for `build`, `why`, and `outdated` (CI-friendly). Dependencies download into `~/.pactia/packages/` and copy into `.pactia/packages/`. Configure remotes in `~/.pactia/config.toml` (see `config/config.example.toml`). Set `PACTIA_VENDOR_ROOT` for a local package index during development.

Release packages with `git tag v{version} && git push` after a successful dry-run.

## Package storage

After `pactia install` (or `pactia build`, which install-then-compiles), packages live in two places:

- **`~/.pactia/packages/`** — global cache where install downloads or copies packages (git clone, or from `PACTIA_VENDOR_ROOT`)
- **`<workspace>/.pactia/packages/`** — workspace vendor: copies of locked packages used by pactiac when compiling this project

Directory names encode coordinate and version: `@pactia/kernel@1.0.0` → `@pactia--kernel@1.0.0/` (scope `/` becomes `--`).

Example global cache entry:

```
~/.pactia/packages/@pactia--kernel@1.0.0/
  pactia.toml
  index.pactia
  .digest
```

When vendoring, pactia looks for packages in this order: workspace `.pactia/packages/`, then `~/.pactia/packages/`, then `PACTIA_VENDOR_ROOT` if set.

## Workspace layout

Folder names are **convention only**. Assembly is **import + attach** in `product.pactia` — fragment paths can point anywhere.

```
my-product/
  pactia.toml
  pactia.lock
  product.pactia        # package imports + fragment imports + attach tree
  context/              # optional — external files for context { path: … }
  modules/…             # common convention (PPM)
  fragments/…         # common convention (relay, marketplace)
  .pactia/packages/
  out/
    input/              # IR tree (YAML by default, .yaml files; use --json for .json)
```

## Manifest

```toml
[package]
name = "marketplace"
version = "0.1.0"

[dependencies]
"@pactia/kernel" = "^1.2"
"@pactia/rust-stack" = "^1.0"
"@acme/house" = { path = "stack/house" }
```

Stack binding is in source (`#rust-stack` in `product.pactia`), not in TOML.

**Path dependencies** point at a package folder in the same repository, for a house stack or theme you don't publish: `pactia add @acme/house --path stack/house`. The folder needs `pactia.toml` (whose `name` must match) and `index.pactia`. Every `add`, `install` and `build` copies it fresh into `.pactia/packages/`, so the compiler sees what is on disk. Its lock entry follows the folder's version and content. Path packages never enter the global cache.

`pactia add`, `update` and `remove` change only the dependency line. Other keys and comments in `pactia.toml` stay as written.

## Imports and attach

Multi-file workspaces use **import + attach** in `product.pactia`:

- **Package imports** (`import { @api, #database, … } from @pactia/kernel`) — each file imports the symbols it uses. `pactia.toml` / `pactia.lock` pin versions; vendored packages land in `.pactia/packages/`.
- **Fragment imports** (`import { CatalogAdminService } from ./fragments/…`) — register `export module` / `export service` / `export model` symbols for attach.

Fragment files carry their own `@pactia/*` imports — no centralization in `product.pactia`. On `pactia build`, pactiac collects imports from all files and splices attach bodies into one program. Context attachments lower to `context[]` with `name`; `pactia build` writes `context.index.yaml` (or `.json` with `--json`) using the same `name` field.

```pactia
// product.pactia
import { @api, @auth, #database } from @pactia/kernel;
import { CatalogAdminService } from ./fragments/catalog-admin.service.pactia;

product Marketplace {
  module(catalog) {
    service(CatalogAdminService) { model(catalog_model) }
  }
}
```

```pactia
// fragments/catalog-admin.service.pactia — no @pactia/* import
export service CatalogAdminService {
  #database
  @auth { roles: [CatalogOperator] }
  @api create_product { method: POST, path: "/api/v1/products", }
}
```

Canonical example: [marketplace](https://github.com/pactia-lang/examples/tree/main/marketplace). Full rules: [spec — Package imports vs fragment imports](https://github.com/pactia-lang/spec/blob/main/docs/language-spec.md#package-imports-vs-fragment-imports).

## Library packages

```
@pactia/html-css-js/
  pactia.toml           # [package] name, version
  index.pactia          # export defs (macros, tags, modifiers)
```

No generated JSON manifest. Publish ships `pactia.toml + index.pactia`.

## Native binary (no Node required)

Build a standalone `pactia` executable with [Bun](https://bun.sh) compile. The binary **bundles pactiac** at build time (sibling `../pactiac` checkout required, same as CI).

```bash
cd ../pactiac && npm ci && npm run build
cd ../pactia && npm ci
bun run build:bin:linux-x64          # one platform
bun run build:bin                    # all platforms (release)
bun run test:bin                     # build + smoke (website + init/build)
./dist/pactia-linux-x64 build -C ./my-product
```

Release assets (`pactia-linux-x64`, `pactia-darwin-arm64`, …) are published on [GitHub Releases](https://github.com/pactia-lang/pactia/releases) when you push a version tag (`v*`).

### Linux and macOS

The install script picks the right asset (Intel vs Apple Silicon on Mac):

```bash
curl -fsSL https://raw.githubusercontent.com/pactia-lang/pactia/main/scripts/install-pactia.sh | bash
./scripts/install-pactia.sh v0.2.0
```

Installs to `~/.local/bin/pactia`. Ensure that directory is on your `PATH` (e.g. in `~/.zshrc` on macOS).

### Windows

PowerShell (installs to `%USERPROFILE%\.local\bin\pactia.exe` and updates user `PATH`):

```powershell
irm https://raw.githubusercontent.com/pactia-lang/pactia/main/scripts/install-pactia.ps1 | iex
```

Or download `pactia-windows-x64.exe` from [Releases](https://github.com/pactia-lang/pactia/releases), rename to `pactia.exe`, and place it on your `PATH`.

The `pactia` binary includes the compiler — `pactia build` works out of the box. For the compiler CLI only, see [pactiac](https://github.com/pactia-lang/pactiac).

For development and programmatic use, `npm run build` → `dist/cli.js` remains available.

## Development

Requires a sibling [pactiac](https://github.com/pactia-lang/pactiac) checkout (`../pactiac`) — same layout as CI.

```bash
cd pactiac && npm install && npm run build
cd ../pactia && npm install && npm run build
npm run hooks:install   # optional — pre-commit and pre-push run npm test
npm test
```

### Project layout

```
pactia/
  src/
    cli.ts
    commands/         init, add, install, update, build, why, publish, outdated, clean
    vendor/           lock → .pactia/packages/
    workspace/        find pactia.toml + product.pactia
  scripts/
    install-hooks.sh
    install-pactia.sh
    install-pactia.ps1
    smoke-binary.sh
  .githooks/          pre-commit (test), pre-push (test)
  .github/workflows/  CI on Node 20 and 22; release on tags
```

## License

MIT — see [LICENSE](LICENSE).