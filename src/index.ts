#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DocIndex } from "./docs.js";
import { StarterError } from "./errors.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.js";

/**
 * stdio entry point.
 *
 * stdout carries JSON-RPC frames and nothing else — every log line goes to
 * stderr. Mixing the two is the classic reason a working server "shows nothing"
 * in Claude Desktop, so it is enforced here rather than remembered.
 */

const DEFAULT_DOCS_DIR = fileURLToPath(new URL("../data/docs", import.meta.url));

const HELP = `${SERVER_NAME} ${SERVER_VERSION} — a minimal, runnable MCP server

Usage
  mcp-starter-lite [--docs <dir>] [--help] [--version]

Options
  --docs <dir>   Folder of .md/.mdx/.txt files to index (default: ./data/docs,
                 or the DOCS_DIR environment variable)
  --help         This text
  --version      Print the version

Examples
  npm run demo                      # in-memory demo, no client needed
  node dist/index.js                # serve MCP over stdio
  DOCS_DIR=~/notes node dist/index.js

The server exposes one tool, search_docs. It reads files, never writes, and
needs no API key, database or network.`;

interface CliOptions {
  docsDir?: string;
  help: boolean;
  version: boolean;
}

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = { help: false, version: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--version" || arg === "-v") {
      options.version = true;
    } else if (arg === "--docs" || arg === "-d") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new StarterError("INVALID_INPUT", "--docs expects a directory path.");
      }
      options.docsDir = value;
      index += 1;
    } else {
      throw new StarterError("INVALID_INPUT", `unknown argument "${arg}". Try --help.`);
    }
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stderr.write(`${HELP}\n`);
    return;
  }
  if (options.version) {
    process.stderr.write(`${SERVER_VERSION}\n`);
    return;
  }

  const docsDir = options.docsDir ?? process.env.DOCS_DIR ?? DEFAULT_DOCS_DIR;
  const docs = await DocIndex.load(docsDir);
  if (docs.size === 0) {
    process.stderr.write(
      `${JSON.stringify({ level: "warn", event: "no_documents", docsDir, hint: "Point DOCS_DIR at a folder of .md files." })}\n`,
    );
  }

  const server = createServer(docs);
  await server.connect(new StdioServerTransport());
  process.stderr.write(
    `${JSON.stringify({ level: "info", event: "stdio_ready", server: SERVER_NAME, version: SERVER_VERSION, docsDir, documents: docs.size })}\n`,
  );

  const shutdown = async (signal: string): Promise<void> => {
    process.stderr.write(`${JSON.stringify({ level: "info", event: "shutdown", signal })}\n`);
    await server.close().catch(() => undefined);
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  const code = error instanceof StarterError ? error.code : "INTERNAL";
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${JSON.stringify({ level: "error", event: "startup_failed", code, message })}\n`);
  process.exit(1);
});
