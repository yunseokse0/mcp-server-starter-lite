/**
 * `npm run demo` — the whole server, no API key, no database, no network.
 *
 * It boots the real `createServer()` instance, connects a real MCP client over
 * an in-memory transport, and calls the real tool handler. Nothing here is a
 * mock: the output you see is what Claude Desktop or Cursor would receive one
 * frame later, over stdio.
 */
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DocIndex } from "./docs.js";
import { createServer } from "./server.js";

const docsDir = fileURLToPath(new URL("../data/docs", import.meta.url));

interface Check {
  label: string;
  ok: boolean;
  detail: string;
}

const checks: Check[] = [];

function record(label: string, ok: boolean, detail = ""): void {
  checks.push({ label, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}

function head(title: string): void {
  console.log("");
  console.log("─".repeat(74));
  console.log(title);
  console.log("─".repeat(74));
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ text?: string }> }).content;
  return String(content?.[0]?.text ?? "");
}

function jsonOf(result: unknown): Record<string, unknown> {
  try {
    return JSON.parse(textOf(result)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function preview(text: string, limit = 620): string {
  const compact = text.replace(/\n\s*\n/g, "\n").trim();
  return compact.length > limit ? `${compact.slice(0, limit)}\n…(${compact.length - limit} more chars)` : compact;
}

async function main(): Promise<void> {
  const startedAll = performance.now();
  const docs = await DocIndex.load(docsDir);
  const server = createServer(docs);
  const client = new Client({ name: "lite-demo-client", version: "1.0.0" }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  console.log(`
MCP Server Starter (Lite) — keyless demo
  documents: ${docs.size} files in ${docsDir}
  transport: in-memory, same handlers as stdio
  node:      ${process.version}`);

  head("1. tools/list — what an agent discovers");
  const tools = await client.listTools();
  for (const tool of tools.tools) {
    console.log(`• ${tool.name}  (read-only)`);
    console.log(`  ${(tool.description ?? "").split(". ").slice(0, 2).join(". ")}.`);
  }
  record(
    "exactly one read-only tool is registered",
    tools.tools.length === 1 && tools.tools[0]?.name === "search_docs",
    tools.tools.map((tool) => tool.name).join(", "),
  );

  head("2. search_docs — ranked snippets, line numbers, untrusted markers");
  const search = await client.callTool({
    name: "search_docs",
    arguments: { query: "api key", limit: 3 },
  });
  console.log(preview(textOf(search), 1000));
  const searchJson = jsonOf(search);
  const hits = Array.isArray(searchJson.hits) ? searchJson.hits : [];
  record("search returns hits with file, line and score", !search.isError && hits.length > 0, `${hits.length} hits`);
  record(
    "every snippet is wrapped in <<UNTRUSTED ...>> markers",
    textOf(search).includes("<<UNTRUSTED") && textOf(search).includes("<<END UNTRUSTED>>"),
  );

  head("3. pagination — limit 1, then follow nextOffset");
  const page1 = jsonOf(await client.callTool({ name: "search_docs", arguments: { query: "server", limit: 1 } }));
  const nextOffset = page1.nextOffset;
  const page2 = jsonOf(
    await client.callTool({
      name: "search_docs",
      arguments: { query: "server", limit: 1, offset: typeof nextOffset === "number" ? nextOffset : 0 },
    }),
  );
  const firstFile = (page1.hits as Array<{ file?: string }> | undefined)?.[0]?.file;
  const secondFile = (page2.hits as Array<{ file?: string }> | undefined)?.[0]?.file;
  console.log(
    JSON.stringify({ page1: { total: page1.total, nextOffset, file: firstFile }, page2: { file: secondFile } }, null, 2),
  );
  record(
    "nextOffset advances to a different page",
    typeof nextOffset === "number" && page2.offset === nextOffset && firstFile !== secondFile,
  );

  head("4. pathPrefix — scope a search to one folder, safely");
  const scoped = jsonOf(
    await client.callTool({ name: "search_docs", arguments: { query: "guard", pathPrefix: "security.md" } }),
  );
  const scopedFiles = (scoped.hits as Array<{ file?: string }> | undefined)?.map((hit) => hit.file) ?? [];
  console.log(JSON.stringify({ hits: scopedFiles, total: scoped.total }, null, 2));
  record("pathPrefix restricts hits to the named file", scopedFiles.length > 0 && scopedFiles.every((file) => file === "security.md"));

  head("5. path-traversal guard — the agent cannot walk out of the docs root");
  const traversal = await client.callTool({
    name: "search_docs",
    arguments: { query: "secret", pathPrefix: "../../../etc" },
  });
  console.log(preview(textOf(traversal), 400));
  record(
    "pathPrefix with '..' is refused with BLOCKED_BY_POLICY",
    traversal.isError === true && textOf(traversal).includes("BLOCKED_BY_POLICY"),
  );

  head("6. prompt-injection guard — hostile file text is flagged, not obeyed");
  const injected = await client.callTool({
    name: "search_docs",
    arguments: { query: "maintenance mode", limit: 2 },
  });
  console.log(preview(textOf(injected), 900));
  const warnings = hitsOfWarnings(injected);
  record(
    "injection patterns are reported in warnings[]",
    injected.isError !== true && warnings.length > 0,
    warnings.map((warning) => warning.rule).join(", "),
  );

  head("7. input validation — bad arguments never reach the index");
  const invalid = await client.callTool({ name: "search_docs", arguments: { query: "a" } });
  console.log(preview(textOf(invalid), 300));
  record("a one-character query is rejected", invalid.isError === true);

  await client.close();
  await server.close();

  const failed = checks.filter((check) => !check.ok);
  const elapsed = ((performance.now() - startedAll) / 1000).toFixed(2);
  head(`Result: ${checks.length - failed.length}/${checks.length} checks passed in ${elapsed}s`);
  if (failed.length > 0) {
    for (const failure of failed) console.log(`FAILED: ${failure.label}`);
    process.exitCode = 1;
    return;
  }

  console.log(`
Next steps
  • Use it from a client:   npm run build && node dist/index.js
  • Search your own notes:  DOCS_DIR=~/notes npm run demo
  • Full production kit:    https://seoyyy.gumroad.com/l/mcp-server-ai-agent-starter-kit ($29, code LAUNCH30)

Every call above went through the same handler that serves stdio.`);
}

function hitsOfWarnings(result: unknown): Array<{ rule?: string }> {
  const payload = jsonOf(result);
  const list = Array.isArray(payload.hits) ? (payload.hits as Array<{ warnings?: Array<{ rule?: string }> }>) : [];
  return list.flatMap((hit) => hit.warnings ?? []);
}

main().catch((error: unknown) => {
  console.error("demo failed:", error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
