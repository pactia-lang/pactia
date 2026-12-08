# Changelog

All notable package-manager changes are documented here.

Format based on [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

## [0.7.3] - 2026-12-08

### Changed

- **Build errors and warnings end with a fix hint.** A misspelled tag, macro or field names the closest declared one: `Unknown tag '@auht'. Did you mean '@auth'?`, `@api is missing required field 'method'. Is 'methd' meant to be 'method'?`. Unused imports say to remove them.

### Fixed

- **One macro mistake is one error.** A macro call with the wrong arguments, the wrong placement, or an unknown name used to print the same error 64 times, followed by `Macro expansion did not reach a fixed point`. An unknown tag no longer also reports each of its fields.

## [0.7.2] - 2026-12-08

### Fixed

- **A path dependency can point at a folder that contains the workspace**, so a package can test itself from a subfolder (`test/smoke` with `{ path = "../.." }`). The build used to fail with `cp returned EINVAL`.

## [0.7.1] - 2026-12-08

### Fixed

- **`pactia init --from` keeps quotes and backslashes** in drafted strings such as OpenAPI summaries, now that Pactia strings accept `\"` and `\\` escapes. They used to be deleted.

## [0.7.0] - 2026-12-08

### Added

- **Build errors and warnings name the `.pactia` file and line**: `error: fragments/order.service.pactia:24: Unknown tag '@bogus_tag'`, including errors inside attached fragments. A location is shown only when the compiler can trace the problem to one line.

## [0.6.2] - 2026-12-08

### Fixed

- **No empty module headings.** A module with no facts yet, such as `module core {}` from `pactia init`, rendered as a bare `## Module` heading. It is now left out until it has rules.

## [0.6.1] - 2026-12-08

### Fixed

- **Wrapped prose renders as one sentence.** A `>` line that continues the previous one (no sentence end before it, lowercase or `(` at its start) joins it in `pactia render` and `pactia mcp` output. It used to become a broken bullet of its own. Found while dogfooding pactia.io.

## [0.6.0] - 2026-12-08

### Added

- **Path dependencies**: `"@acme/house" = { path = "stack/house" }`, or `pactia add @acme/house --path stack/house`. The folder is copied fresh into `.pactia/packages/` on every add, install and build. Its lock entry follows the folder; it never enters the global cache. A fresh clone builds without unpublished packages.
- **`pactia init --from <repo>`** drafts `product.pactia` from existing agent instructions (prose) and OpenAPI 3 / Swagger 2 files (`@api`, `@entity`, `@enum`, `@@input`/`@@output`). Deterministic; files written by `pactia render` are skipped.

### Fixed

- **The install script makes no GitHub API calls.** Anonymous API calls are rate-limited, and the action failed with HTTP 403 on shared CI runners. An explicit tag is used as given; `latest` follows the `releases/latest` redirect.
- **`pactia add`, `update` and `remove` keep `pactia.toml` as written.** They rewrote the whole file and dropped comments and keys such as `kind`. Now only the dependency line changes.
- **`pactia check` reads Swagger 2 documents**: response `schema` and `in: body` parameters.

## [0.5.1] - 2026-12-08

### Fixed

- **Native binaries print their real version.** `pactia --version` printed `0.0.0` because the binary ships without `package.json`; the version is now embedded at build time and the smoke test checks it.
- **`pactia check --openapi` resolves a relative path from the workspace root**, like `-o`.

### Added

- **Action self-test** workflow: the action must pass on a conforming workspace and fail on drift and on stale instructions.

## [0.5.0] - 2026-12-08

### Added

- **GitHub Action** (`uses: pactia-lang/pactia@v0.5.0`): installs pactia, builds the workspace, fails when rendered agent instructions are stale and, given `openapi`, runs `pactia check`.
- **`pactia check --openapi <file>`**: conformance v0. Compares the contract's routed `@api` operations with an implementation's OpenAPI document (JSON or YAML): missing operations and schema mismatches are errors; undeclared operations and missing schemas are warnings. Exits 1 on errors.
- **`pactia render --target openapi`** writes `openapi.json` (OpenAPI 3.1): routed operations, entity and enum schemas, and `x-pactia-*` extensions for roles, errors, macros and source.
- **`pactia mcp`**: a read-only stdio MCP server over the compiled IR. Tools: `get_product_rules`, `get_module_rules`, `get_service`, `find_api` (includes the guidance of the macros that shaped the operation) and `list_provenance`. The product recompiles per call.
- **`pactia render`** writes agent instructions from the compiled IR:
  - Targets: `AGENTS.md`, `CLAUDE.md`, Cursor rules (`.cursor/rules/*.mdc`) and Copilot instructions (`.github/copilot-instructions.md`, plus path-scoped `.github/instructions/*.instructions.md`).
  - Modules whose folder exists get scoped files.
  - Output is deterministic and every fact names its origin.
  - `--check` fails on stale files. See the README.

### Fixed

- **`pactia build` writes YAML by default**, as the README already said. Use `--json` for JSON.
- **Compiler warnings are printed as `warning:`** on success and on failure; they were lost on success and mixed into the error text on failure. A failed build lists every error on its own `error:` line.
- **No stack traces for user errors.** Every error prints as `error: <message>` (set `PACTIA_DEBUG=1` for the stack). `pactia add` in a folder without `pactia.toml` says to run `pactia init`.
- **No silent fallback to test fixtures.** A workspace next to a `pactiac` checkout resolved packages from `../pactiac/test/fixtures/packages` before GitHub, and got unpublished trees with placeholder digests. Development indexes are now opt-in through `PACTIA_VENDOR_ROOT` only.
- **`npm test` ignores `~/.pactia`.** The test script points `PACTIA_PACKAGES_DIR` and `PACTIA_VERSION_CACHE_DIR` at fresh temp dirs.
- **Hermetic build tests.** Tests copy pactiac fixture workspaces to a temp dir and ignore `~/.pactia/packages`. They no longer depend on an untracked `../examples` folder or write into pactiac's fixtures.

### Changed

- `pactia init` defaults to the current directory.
- `pactia add @scope/name` pins `^major.minor` of the resolved version (e.g. `^1.2`) instead of `^1.0`.

## [0.4.0] - 2026-06-30

### Added

- **`pactia remove` / `pactia rm`** — removes a dependency from `pactia.toml [dependencies]` and cleans the vendored package directory.
- **`PACKAGE_IMPORT_UNRESOLVED` validation** in `publish --dry-run` — catches `import @pkg` in `index.pactia` when `@pkg` is not declared in `pactia.toml [dependencies]`.
- **`pactia outdated`** and **`pactia clean`** documented in spec `packages.md` command table.
- **`--json`** global flag documented.

- **`pactia outdated`** — compares lock versions against available git tags, shows newer versions
- **`pactia clean`** — removes `.pactia/packages/` and build output (`out/` or custom `-o`)
- **`--json` flag** — structured JSON output on `outdated`, `why`, `build` for CI scripting
- **Config auto-copy in install script** — `install-pactia.sh` downloads `config.example.toml` to `~/.pactia/config.toml` on first install
- **Topology package validation** — `publish --dry-run` validates topology package structure, manifest closure, `mixed-exports = true` opt-in, and profile consistency
- **Lock digest for topology packages** — `hashDirectoryMarker` covers `pactia.toml` + `index.pactia` + `export "./…"` closure files
- **`publish -C <subdir>`** — support for monorepo subdirectory package slices

### Changed

- **Lock-is-truth** confirmed — `pactia build` reads lock only; only `add`/`update` write the lockfile
- **Native binary builds** for all 5 platforms (linux-x64, linux-arm64, darwin-x64, darwin-arm64, windows-x64)
- **Context index** — `context.index.json` entries use `name` (aligned with pactiac `context[]` IR)

## [0.2.0] - 2026-06-24

Package manager v0.2 — install workflow, config-driven remotes, context bundle on build.

### Added

- **`pactia install`** — replaces `fetch`; vendors dependencies from `pactia.lock` into `.pactia/packages/`
- **`pactia update [coord]`** — re-resolve and refresh lock entries (optional single coordinate)
- **`pactia why <coord>`** — show why a package is in the lockfile and where it is vendored
- **`pactia publish --dry-run`** — validate package layout and metadata without uploading
- **`~/.pactia/config.toml`** — remotes and host URL templates; no hardcoded registry URLs in the CLI
- **Dual coordinates** — `@pactia/<name>` and `@github.com/<org>/<repo>` (and other configured hosts)
- **HTTP archive download** — GitHub/GitLab tags API, version index cache (`~/.pactia/cache/`), git clone fallback
- **Pre-release semver** — resolve and compare pre-release versions in lock resolution
- Global `--help` / `-h` and `--version` / `-v`
- **`pactia build` context index** — `context.index.json` with per-file digests; bundles context files under `out/input/context/` by default (`--no-bundle-context` to skip copy); rewrites IR and index paths to bundle-relative `context/...` for portable agent handoff
- Windows and macOS install scripts (`install-pactia.ps1`, install notes)

### Changed

- **Lock-is-truth** — `install` and `build` install from `pactia.lock` only; no silent re-resolve
- **`pactia add`** — vendors into `.pactia/packages/` in the same step as lock update
- **`pactia init`** — minimal `product.pactia` with prose and an empty `module core` (compilable after `pactia add`); dropped `--stack` / `ProductStack`
- Split `lock-resolver` and CLI arg parsing into focused modules
- Workspace discovery walks to filesystem root when searching for `pactia.toml`

### Removed

- **`pactia fetch`** command — use `pactia install`

## [0.1.0] - 2026-06-18

Initial `pactia` release — `init`, `add`, `build`, lockfile vendoring, native binaries.

### Added

- `pactia init`, `pactia add`, `pactia build` with `@pactia/pactiac` compile integration
- `pactia.toml` + `pactia.lock` workspace manifests
- Native binaries for Linux, macOS, and Windows (Bun compile, bundles pactiac)

[Unreleased]: https://github.com/pactia-lang/pactia/compare/v0.7.1...HEAD
[0.7.1]: https://github.com/pactia-lang/pactia/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/pactia-lang/pactia/compare/v0.6.2...v0.7.0
[0.6.2]: https://github.com/pactia-lang/pactia/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/pactia-lang/pactia/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/pactia-lang/pactia/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/pactia-lang/pactia/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/pactia-lang/pactia/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/pactia-lang/pactia/compare/v0.2.0...v0.4.0
[0.2.0]: https://github.com/pactia-lang/pactia/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/pactia-lang/pactia/releases/tag/v0.1.0
