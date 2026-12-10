# Configuration

Everything is optional. The defaults are what the demo uses.

## Documents folder

Which files get indexed is the only thing you normally set.

| Way | Example |
| --- | --- |
| Environment variable | `DOCS_DIR=~/notes node dist/index.js` |
| CLI flag (wins over the env var) | `node dist/index.js --docs ~/notes` |
| Default | `data/docs` inside the package |

The folder is read at startup and kept in memory. Add a file, restart the
server. A rebuild is not needed for content, only for code.

### What gets indexed

- Extensions: `.md`, `.mdx`, `.markdown`, `.txt`
- Up to 200 files, 128 KB each, subfolders included
- Hidden files and folders (`.git`, `.env`, anything starting with a dot) are
  skipped, as are `node_modules` folders and symlinks that leave the root

If the folder cannot be read the process exits with `INVALID_CONFIG` instead of
serving an empty index — an empty index is a much harder failure to notice.

## Ranking

The score is term frequency with boosts: a term in the body counts 1, in a
heading 2, in the document title 4. Occurrences are capped at 25 per term so a
single spammy file cannot outrank everything. Ties break by file name, so the
same query always returns the same order.

Stopwords (`the`, `how`, `your`, …) and words shorter than two characters are
dropped. If every word is dropped the call fails with `INVALID_INPUT` rather
than returning every document.

This is intentionally not a search engine. For a few hundred human-written
files it is fast and predictable; swap `DocIndex` for embeddings when you need
semantic recall, and keep the tool contract.

## Snippets

A snippet is about 420 characters around the first match, whitespace collapsed,
with `…` where the text was cut. It always arrives inside
`<<UNTRUSTED source="document" file="…">>` / `<<END UNTRUSTED>>` markers, and
`warnings[]` holds any injection findings for that excerpt.

The line number is 1-based and points at the first match, so an editor jump or a
`sed -n` check lands on the right place.

## Pagination

`limit` (1-20) and `offset` (0-5000) page through the ranked hits. The result
carries `total` and `nextOffset`:

```json
{ "total": 7, "offset": 0, "limit": 5, "nextOffset": 5 }
```

`nextOffset: null` means the last page. Requesting an offset past `total`
returns `hits: []` and `nextOffset: null` — an empty page is not an error.

## Logging

Every line is one JSON object on stderr:

```json
{"level":"info","event":"stdio_ready","server":"mcp-server-starter-lite","version":"0.1.0","docsDir":"/app/data/docs","documents":3}
```

Useful events: `stdio_ready`, `no_documents`, `shutdown`, `startup_failed`.
There is no log level switch and no log file in this edition; the production kit
adds structured audit records with argument digests and secret redaction.

## Errors the client can see

| Code | When |
| --- | --- |
| `INVALID_INPUT` | query too short, empty path, bad CLI flag |
| `BLOCKED_BY_POLICY` | `..`, absolute path, `~`, backslash, control character, dot-file |
| `NOT_FOUND` | `pathPrefix` valid but no such file |
| `INVALID_CONFIG` | documents folder missing or unreadable at startup |

Each arrives as `{ "error": { "code", "message" } }` with `isError: true`, so a
model can report the refusal instead of inventing an answer.

## Troubleshooting

**The client shows no tools.** Check the absolute path in the client config and
run the same command in a terminal: a startup error is printed on stderr as
`startup_failed` with a code.

**`npm run demo` cannot find documents.** Run it from the package root, or pass
`DOCS_DIR`.

**Searches return nothing.** Confirm the file extension is one of the four
above and that the folder is not all dot-files. `indexedFiles` in any result
tells you what the server actually loaded.
