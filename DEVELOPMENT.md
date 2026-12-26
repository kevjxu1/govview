# Developing GovView

## Run it locally

Needs Node.js 24, an Azure sign-in (`az login`) with access to an Azure OpenAI deployment, and a free [Congress.gov API key](https://api.congress.gov/sign-up/).

```powershell
npm install
Copy-Item .env.example .env.local   # then fill in your settings
npm run refresh                     # fetch and summarize roll calls
npm run dev                         # http://localhost:3000
```

Run `npm test` and `npm run typecheck` to check changes.

## Project layout

| Folder | Contents |
|---|---|
| `app` | Web pages |
| `lib` | Fetching, summarizing and storage |
| `scripts` | Command-line tasks |
| `test` | Tests |
| `infra` | Azure resources and [deployment steps](infra/README.md) |

Built with TypeScript and Next.js. Data is stored in PostgreSQL in production and in a local SQLite file otherwise.

## Server logs

`next dev` and `next start` write JSON lines (Pino) to `LOG_DIR`: `.local/logs` by default, `/var/log/govview` in the Docker image. Each UTC day and each server start gets its own file, `govview-<date>-<startup id>-<n>.jsonl`.

- Each request records a server-generated ID, the method, the route template (such as `/votes/[id]`, or `unmatched`), the status and the latency. Never URLs, query strings, bodies, headers or tokens.
- Errors record a code (such as `HTTP_500`), plus the roll number and processing step where they apply. Never messages or stacks. Give new errors a code with `codedError`.
- Files stay plain for ages 0-6 days, are archived as `.tar.gz` from day 7 and deleted at day 30, counting from the date in the name. This runs at startup and daily at 00:05 UTC; `npm run logs:maintain` runs it by hand.
- If a log cannot be written, the server stops.

Command-line scripts print to the screen instead. So do startup messages, and Next.js still prints its own error reports, with messages and stacks, to the console.

Next.js offers no request hook, so requests are observed through Node's `http.server.*` diagnostics channels, which are experimental: run `npm test` after upgrading Node. Requests that arrive while the server is starting have no latency, and the last lines before a shutdown may be lost. Add new pages and API routes to `ROUTES` in `lib/server-logging.ts` (a test checks this).

## Serving pages

Web pages read through `RollCallReader`, which answers from a cache in the server's memory or loads from the database. Entries expire after one minute, and the least recently used go first beyond `CACHE_MAX_MB` (default 1024). The refresh job reads the database directly.

The list is paged: `GET /api/roll-calls?sort=recent|contested|least-contested&limit=20&cursor=...` returns `items` and `nextCursor`. `limit` is at most 200. Pass `nextCursor` back to get the following page.
