import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { isolatedWorkspace } from "../test-support/fixture-workspace.js";
import { FindingLevel, routeKey, runCheck } from "./check.js";
import { runRender } from "./render.js";
import { RenderTarget } from "../render/render-targets.js";

describe("pactia check --openapi", () => {
  it("treats parameter names and trailing slashes as the same route", () => {
    assert.equal(routeKey("get", "/orders/:orderId/"), routeKey("GET", "/orders/{id}"));
    assert.notEqual(routeKey("GET", "/orders"), routeKey("POST", "/orders"));
  });

  it("passes against the contract's own OpenAPI rendering, resolving a relative path from the workspace", async () => {
    const ws = isolatedWorkspace("relay");
    try {
      await runRender({ workspaceRoot: ws.root, outputDir: join(ws.root, "impl"), targets: [RenderTarget.OpenApi] });
      const result = await runCheck({ workspaceRoot: ws.root, openapi: "impl/openapi.json" });

      assert.equal(result.checked, 2);
      assert.deepEqual(result.findings, []);
    } finally {
      ws.cleanup();
    }
  });

  it("reports missing operations, schema drift and undeclared routes", async () => {
    const ws = isolatedWorkspace("relay");
    try {
      const impl = join(ws.outputDir, "..", "impl.yaml");
      writeFileSync(
        impl,
        [
          "openapi: 3.0.3",
          "paths:",
          "  /api/v1/orders:",
          "    get:",
          "      responses:",
          '        "200":',
          "          content:",
          "            application/json:",
          '              schema: { $ref: "#/components/schemas/OrderPage" }',
          "  /api/v1/orders/{orderId}:",
          "    delete:",
          '      responses: { "204": { description: gone } }',
        ].join("\n"),
      );
      const result = await runCheck({ workspaceRoot: ws.root, openapi: impl });
      const lines = result.findings.map((f) => `${f.level}: ${f.message}`);

      assert.deepEqual(lines, [
        "error: GET /api/v1/orders (list_orders, module orders, service OrderService): response is OrderPage, contract declares OrderListResponse",
        "error: POST /api/v1/orders (create_order, module orders, service OrderService): declared but not implemented",
        "warning: DELETE /api/v1/orders/{orderId}: implemented but not declared in the contract",
      ]);
      assert.equal(result.findings.filter((f) => f.level === FindingLevel.Error).length, 2);
    } finally {
      ws.cleanup();
    }
  });
});
