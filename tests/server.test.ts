import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { DocIndex } from "../src/docs.js";
import { createServer } from "../src/server.js";

const docsDir = fileURLToPath(new URL("../data/docs", import.meta.url));

interface Harness {
  client: Client;
  close: () => Promise<void>;
}

const open: Harness[] = [];

async function connect(): Promise<Harness> {
  const docs = await DocIndex.load(docsDir);
  const server = createServer(docs);
  const client = new Client({ name: "lite-test-client", version: "1.0.0" }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const harness: Harness = {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
  open.push(harness);
  return harness;
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ text?: string }> }).content;
  return String(content?.[0]?.text ?? "");
}

afterEach(async () => {
  while (open.length > 0) {
    const harness = open.pop();
    if (harness) await harness.close();
  }
});

describe("MCP server", () => {
  it("advertises one read-only tool with a usable schema", async () => {
    const { client } = await connect();
    const listed = await client.listTools();

    expect(listed.tools.map((tool) => tool.name)).toEqual(["search_docs"]);
    const tool = listed.tools[0];
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?.description).toContain("UNTRUSTED");
    const schema = tool?.inputSchema as { properties?: Record<string, unknown>; required?: string[] } | undefined;
    expect(Object.keys(schema?.properties ?? {}).sort()).toEqual(["limit", "offset", "pathPrefix", "query"]);
    expect(schema?.required).toContain("query");
  });

  it("answers a tool call with JSON and refuses a traversal attempt", async () => {
    const { client } = await connect();

    const ok = await client.callTool({ name: "search_docs", arguments: { query: "demo", limit: 1 } });
    expect(ok.isError).toBeFalsy();
    const payload = JSON.parse(textOf(ok)) as {
      query?: string;
      hits?: Array<{ file?: string }>;
      indexedFiles?: number;
    };
    expect(payload.query).toBe("demo");
    expect(payload.indexedFiles).toBeGreaterThanOrEqual(3);
    expect(payload.hits?.length).toBeGreaterThan(0);

    const blocked = await client.callTool({
      name: "search_docs",
      arguments: { query: "secret", pathPrefix: "../../etc" },
    });
    expect(blocked.isError).toBe(true);
    const error = JSON.parse(textOf(blocked)) as { error?: { code?: string } };
    expect(error.error?.code).toBe("BLOCKED_BY_POLICY");

    const invalid = await client.callTool({ name: "search_docs", arguments: { query: "a" } });
    expect(invalid.isError).toBe(true);
  });
});
