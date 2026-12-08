import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ProductIr } from "../render/ir-model.js";
import { handleRequest, type McpServerOptions } from "./server.js";

const product: ProductIr = {
  name: "Fleet",
  entry: "product.pactia",
  body: [{ kind: "prose", text: "Customers see only their own vehicles.", provenance: "GUIDANCE" }],
  modules: [
    {
      name: "fleet",
      path: "modules/fleet/",
      body: [],
      model: [{ tag: "entity", name: "Vehicle", fields: [{ name: "id", type: "UUID" }], provenance: "Pactia" }],
      services: [
        {
          name: "FleetService",
          body: [
            { kind: "prose", text: "Default page size 20.", provenance: "GUIDANCE", macro: "list" },
            { kind: "prose", text: "Unrelated note.", provenance: "GUIDANCE" },
            { tag: "api", id: "list_vehicles", method: "GET", path: "/api/v1/vehicles", macros: ["list"], provenance: "Pactia" },
          ],
        },
      ],
    },
  ],
};

const options: McpServerOptions = { version: "test", loadProduct: async () => product };

async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const reply = await handleRequest(options, { id: 1, method: "tools/call", params: { name, arguments: args } });
  assert.ok(reply && "result" in reply);
  const result = reply.result as { content: { text: string }[]; isError?: boolean };

  return { text: result.content[0]?.text ?? "", isError: result.isError === true };
}

describe("pactia mcp", () => {
  it("negotiates the protocol and lists read-only tools", async () => {
    const init = await handleRequest(options, { id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
    assert.deepEqual((init as { result: { protocolVersion: string } }).result.protocolVersion, "2025-03-26");
    const list = await handleRequest(options, { id: 2, method: "tools/list" });
    const tools = (list as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    assert.deepEqual(tools, ["get_product_rules", "get_module_rules", "get_service", "find_api", "list_provenance"]);
  });

  it("finds an operation by route and includes its macros' guidance only", async () => {
    const { text, isError } = await call("find_api", { query: "get /api/v1/vehicles" });
    assert.equal(isError, false);
    assert.match(text, /Operation `list_vehicles`/);
    assert.match(text, /Default page size 20\. \*\(from #list\)\*/);
    assert.doesNotMatch(text, /Unrelated note/);
  });

  it("returns module rules with the data model, and readable errors for unknown names", async () => {
    assert.match((await call("get_module_rules", { module: "fleet" })).text, /Entity `Vehicle`/);
    const missing = await call("get_service", { service: "Nope" });
    assert.equal(missing.isError, true);
    assert.match(missing.text, /Services: FleetService/);
  });

  it("filters facts by provenance and ignores notifications", async () => {
    assert.match((await call("list_provenance", { kind: "guidance" })).text, /GUIDANCE facts \(3\)/);
    assert.equal(await handleRequest(options, { method: "notifications/initialized" }), undefined);
    const unknown = await handleRequest(options, { id: 9, method: "resources/list" });
    assert.ok(unknown && "error" in unknown);
  });
});
