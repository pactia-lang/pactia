import { createInterface } from "node:readline";
import type { ProductIr } from "../render/ir-model.js";
import { callTool, ToolInputError, TOOLS } from "./tools.js";

/**
 * Minimal MCP server over stdio: newline-delimited JSON-RPC 2.0 with the
 * `initialize`, `ping`, `tools/list` and `tools/call` methods. Read-only.
 */

const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const PARSE_ERROR = -32700;

interface Request {
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface McpServerOptions {
  readonly version: string;
  /** Compiles the product for each tool call, so answers follow edits to the sources. */
  readonly loadProduct: () => Promise<ProductIr>;
}

type Reply = { readonly result: unknown } | { readonly error: { readonly code: number; readonly message: string } };

async function toolCall(options: McpServerOptions, params: Request["params"]): Promise<Reply> {
  const name = typeof params?.["name"] === "string" ? params["name"] : "";
  const args = (params?.["arguments"] ?? {}) as Readonly<Record<string, unknown>>;
  if (!TOOLS.some((tool) => tool.name === name)) {
    return { error: { code: INVALID_PARAMS, message: `Unknown tool '${name}'` } };
  }
  try {
    const text = callTool(await options.loadProduct(), name, args);

    return { result: { content: [{ type: "text", text }] } };
  } catch (error) {
    // Bad input and compile failures are tool results the model can read and act on.
    const message = error instanceof ToolInputError || error instanceof Error ? error.message : String(error);

    return { result: { content: [{ type: "text", text: message }], isError: true } };
  }
}

/** Answers one request; `undefined` for notifications, which get no reply. */
export async function handleRequest(options: McpServerOptions, request: Request): Promise<Reply | undefined> {
  switch (request.method) {
    case "initialize": {
      const requested = request.params?.["protocolVersion"];
      return {
        result: {
          protocolVersion: typeof requested === "string" ? requested : DEFAULT_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "pactia", version: options.version },
          instructions: "Read get_product_rules before changing code; use get_module_rules for the area you edit.",
        },
      };
    }
    case "ping":
      return { result: {} };
    case "tools/list":
      return { result: { tools: TOOLS } };
    case "tools/call":
      return toolCall(options, request.params);
    default:
      if (request.id === undefined || request.id === null) return undefined;

      return { error: { code: METHOD_NOT_FOUND, message: `Method '${String(request.method)}' not found` } };
  }
}

function write(message: Readonly<Record<string, unknown>>): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

async function handleLine(options: McpServerOptions, line: string): Promise<void> {
  if (line.trim().length === 0) return;
  let request: Request;
  try {
    request = JSON.parse(line) as Request;
  } catch {
    write({ id: null, error: { code: PARSE_ERROR, message: "Parse error" } });

    return;
  }
  const reply = await handleRequest(options, request);
  if (reply !== undefined && request.id !== undefined && request.id !== null) {
    write({ id: request.id, ...reply });
  }
}

/** Serves until stdin closes. Logs go to stderr; stdout carries protocol messages only. */
export async function serveStdio(options: McpServerOptions): Promise<void> {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    await handleLine(options, line);
  }
}
