import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseRenderTargets, RenderError, runRender } from "../commands/render.js";
import { isolatedWorkspace } from "../test-support/fixture-workspace.js";
import { renderItem, renderItems } from "./render-items.js";
import { productDocument, RenderTarget } from "./render-targets.js";

const GOLDEN = join(import.meta.dirname, "testdata", "relay.AGENTS.md");

describe("renderItem", () => {
  it("renders prose as guidance and names the macro that supplied it", () => {
    assert.deepEqual(renderItem({ kind: "prose", text: "Newest first.", provenance: "GUIDANCE", macro: "list" }), [
      "- Newest first. *(from #list)*",
    ]);
  });

  it("renders an operation with route, summary, prose and modifiers", () => {
    const lines = renderItem({
      tag: "api",
      id: "list_vehicles",
      method: "GET",
      path: "/api/v1/vehicles",
      summary: "List vehicles",
      text: "Newest first.",
      macros: ["paginated"],
      modifiers: { paginated: { page_size: 20 }, output: "VehicleListResponse", throws: { names: ["Forbidden"] } },
      modifierTags: ["output", "throws"],
      provenance: "Pactia",
    });

    assert.deepEqual(lines, [
      "- **Operation `list_vehicles`** — GET /api/v1/vehicles: List vehicles",
      "  - Newest first.",
      "  - #paginated: page_size 20",
      "  - Returns `VehicleListResponse`",
      "  - Errors: Forbidden",
      "  - Shaped by: #paginated",
    ]);
  });

  it("renders entity columns with types and annotations", () => {
    const lines = renderItem({
      tag: "entity",
      name: "Vehicle",
      fields: [
        { name: "id", type: "UUID", array: false, optional: false, modifierTags: ["pk"] },
        { name: "tags", type: "Tag", array: true, optional: true },
      ],
      provenance: "Pactia",
    });

    assert.deepEqual(lines, ["- **Entity `Vehicle`**", "  - `id`: UUID (pk)", "  - `tags`: Tag[]?"]);
  });

  it("labels macro-supplied tags and renders nested hosts as indented bullets", () => {
    const lines = renderItem({
      tag: "deploy",
      id: "orders",
      provenance: "MACRO",
      macro: "house",
      body: [{ tag: "environment", id: "staging", replicas: 2, provenance: "Pactia" }],
    });

    assert.deepEqual(lines, [
      "- **@deploy** `orders` *(from #house)*",
      "  - **@environment** `staging`",
      "    - replicas: 2",
    ]);
  });
});

describe("productDocument", () => {
  it("leaves out modules that have no facts yet", () => {
    const text = productDocument({
      product: {
        name: "Ledger",
        entry: "product.pactia",
        body: [{ kind: "prose", text: "Money is integer cents.", provenance: "GUIDANCE" }],
        modules: [{ name: "core", path: "modules/core/", body: [], model: [], services: [] }],
      },
      target: RenderTarget.Agents,
      scopedModules: new Set(),
    });

    assert.doesNotMatch(text, /Module `core`/);
    assert.match(text, /## Product rules\n\n- Money is integer cents\.\n$/);
  });
});

describe("wrapped prose", () => {
  it("joins lines that continue a sentence and keeps separate sentences apart", () => {
    const lines = renderItems([
      { kind: "prose", text: "Progressive enhancement: core content is", provenance: "GUIDANCE", macro: "site" },
      { kind: "prose", text: "readable without JavaScript.", provenance: "GUIDANCE", macro: "site" },
      { kind: "prose", text: "assets are bundled.", provenance: "GUIDANCE", macro: "other" },
      { tag: "guide", id: "ux", guide: ["Layout: 1200px, bands", "(two columns above 60rem).", "Sentence case."] },
    ]);

    assert.deepEqual(lines, [
      "- Progressive enhancement: core content is readable without JavaScript. *(from #site)*",
      "- assets are bundled. *(from #other)*",
      "- **@guide** `ux`",
      "  - Layout: 1200px, bands (two columns above 60rem).",
      "  - Sentence case.",
    ]);
  });
});

describe("openapi target", () => {
  it("emits routed operations, component schemas and x-pactia extensions", async () => {
    const ws = isolatedWorkspace("relay");
    try {
      await runRender({ workspaceRoot: ws.root, outputDir: ws.outputDir, targets: [RenderTarget.OpenApi] });
      const doc = JSON.parse(readFileSync(join(ws.outputDir, "openapi.json"), "utf8")) as {
        openapi: string;
        paths: Record<string, Record<string, Record<string, unknown>>>;
        components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
      };

      assert.equal(doc.openapi, "3.1.0");
      const list = doc.paths["/api/v1/orders"]?.["get"];
      assert.equal(list?.["operationId"], "list_orders");
      assert.deepEqual(list?.["x-pactia-roles"], ["Operator"]);
      assert.deepEqual(doc.components.schemas["OrderListResponse"]?.properties?.["orders"], {
        type: "array",
        items: { $ref: "#/components/schemas/OrderListItem" },
      });
    } finally {
      ws.cleanup();
    }
  });
});

describe("parseRenderTargets", () => {
  it("defaults to agents, accepts lists and all, rejects unknown names", () => {
    assert.deepEqual(parseRenderTargets(undefined), [RenderTarget.Agents]);
    assert.deepEqual(parseRenderTargets("claude,cursor"), [RenderTarget.Claude, RenderTarget.Cursor]);
    assert.equal(parseRenderTargets("all").length, 4, "all means the instruction formats");
    assert.deepEqual(parseRenderTargets("openapi"), [RenderTarget.OpenApi]);
    assert.throws(() => parseRenderTargets("vim"), RenderError);
  });
});

describe("runRender", () => {
  it("matches the golden AGENTS.md for the relay fixture and is byte-stable", async () => {
    const ws = isolatedWorkspace("relay");
    try {
      const first = await runRender({ workspaceRoot: ws.root, outputDir: ws.outputDir });
      const written = readFileSync(join(ws.outputDir, "AGENTS.md"), "utf8");
      const second = await runRender({ workspaceRoot: ws.root, outputDir: ws.outputDir });

      assert.deepEqual(first.changed, ["AGENTS.md"]);
      assert.deepEqual(second.changed, [], "same IR, same bytes");
      if (process.env["UPDATE_GOLDEN"]) writeFileSync(GOLDEN, written);
      assert.equal(written, readFileSync(GOLDEN, "utf8"));
    } finally {
      ws.cleanup();
    }
  });

  it("scopes a module to its own file when the module folder exists", async () => {
    const ws = isolatedWorkspace("relay");
    try {
      mkdirSync(join(ws.outputDir, "modules", "orders"), { recursive: true });
      await runRender({ workspaceRoot: ws.root, outputDir: ws.outputDir, targets: [RenderTarget.Cursor] });

      const root = readFileSync(join(ws.outputDir, ".cursor/rules/pactia.mdc"), "utf8");
      const scoped = readFileSync(join(ws.outputDir, ".cursor/rules/pactia-orders.mdc"), "utf8");
      assert.match(root, /^---\ndescription: .*\nalwaysApply: true\n---\n/);
      assert.doesNotMatch(root, /Operation `list_orders`/, "module rules are not repeated at the root");
      assert.match(scoped, /\nglobs: modules\/orders\/\*\*\nalwaysApply: false\n/);
      assert.match(scoped, /Operation `list_orders`/);
    } finally {
      ws.cleanup();
    }
  });

  it("reports stale files in check mode without writing", async () => {
    const ws = isolatedWorkspace("relay");
    try {
      const check = await runRender({ workspaceRoot: ws.root, outputDir: ws.outputDir, check: true });

      assert.deepEqual(check.changed, ["AGENTS.md"]);
      assert.equal(existsSync(join(ws.outputDir, "AGENTS.md")), false);
    } finally {
      ws.cleanup();
    }
  });
});
