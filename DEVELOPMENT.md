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

- Each request records a server-generated ID, the method, the route template (such as `/roll-calls/[id]`, or `unmatched`), the status and the latency. Never URLs, query strings, bodies, headers or tokens.
- Errors record a code (such as `HTTP_500`), plus the roll number and processing step where they apply. Never messages or stacks. Give new errors a code with `codedError`.
- Files stay plain for ages 0-6 days, are archived as `.tar.gz` from day 7 and deleted at day 30, counting from the date in the name. This runs at startup and daily at 00:05 UTC; `npm run logs:maintain` runs it by hand.
- If a log cannot be written, the server stops.

Command-line scripts print to the screen instead. So do startup messages, and Next.js still prints its own error reports, with messages and stacks, to the console.

Next.js offers no request hook, so requests are observed through Node's `http.server.*` diagnostics channels, which are experimental: run `npm test` after upgrading Node. Requests that arrive while the server is starting have no latency, and the last lines before a shutdown may be lost. Add new pages and API routes to `ROUTES` in `lib/server-logging.ts` (a test checks this).

## Amendments

An amendment roll call is summarized as the change it would make (`lib/amendment.ts` finds the texts, `lib/amendment-summary.ts` writes the summary).

- **Which amendment:** Congress.gov's roll call and amendment records.
- **Its text:** the Congressional Record on GovInfo, else the committee report, else the official description alone. The page says which was used.
- **The bill before the change:** a replacement draft printed in the Record, else the latest introduced or reported version. Versions that could already include House amendments are never used. If the rule swapped in a draft that can't be found, or the amendment changes a section the text lacks, the amendment is summarized alone and the page says so.
- **Reading:** the model reads the whole bill; long ones in parts. GovInfo cuts off the largest Record pages inside their closing tables, and the page notes that.
- Text that isn't posted yet for a vote under a week old is retried at the next refresh.

Every roll call is labeled Amendment, Bill, Joint resolution, Resolution or Other (`lib/kind.ts`).

## Representatives

`/members` lists everyone in the saved votes; `/members/{id}` shows one person's votes, using the official Bioguide ID. `member_congresses` holds each person's party and state per Congress and is updated as votes are saved. `members` holds names, districts and photos from Congress.gov, refreshed every 12 hours and at startup when someone is missing.

The lists of votes and representatives can be narrowed to one Congress (`lib/congress.ts`). Only Congresses with saved votes are offered, and pages start on the current one.

"Against own party" means voting yea while most of their party voted nay, or the reverse. Ties, "present" and independents don't count.

## Serving pages

Web pages read through `RollCallReader`, which answers from a cache in the server's memory or loads from the database. Entries expire after one minute, and the least recently used go first beyond `CACHE_MAX_MB` (default 1024). The refresh job reads the database directly.

The list is paged: `GET /api/roll-calls?sort=recent|contested|least-contested&limit=20&cursor=...` returns `items` and `nextCursor`. `limit` is at most 200. Pass `nextCursor` back to get the following page. `GET /api/members/{id}/votes` works the same way, plus `filter=all|missed|against`. Both take `congress=119`; without it they cover every Congress.
