# GovView

Plain-language view of the latest and most contested U.S. House votes, to help people hold their elected officials to account.

## What it does

- Lists recent House roll calls (votes recorded name by name), sorted by recency or by how close they were.
- Shows an AI-written summary of each measure, a link to the source text, and totals by party.
- Shows how every member voted.

## How it works

The app checks for new roll calls on a schedule, downloads each vote and the bill text behind it, summarizes the text, and saves the results for the website to read.

| Part | Uses |
|---|---|
| Website and scheduled worker | TypeScript, Next.js, React |
| List of votes | Congress.gov API |
| Members' votes | House Clerk |
| Bill text | GovInfo |
| Summaries | Azure OpenAI |
| Database | PostgreSQL in production, SQLite for local testing |
| Hosting | Azure Container Apps |

Vote counts and names come from official records, not from AI.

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

## Limitations

- **AI summaries can be wrong.** Check the source text for anything important.
- Some votes, such as those on amendments, have no summary.
- It covers the House only, with no tracking of individual representatives yet.
- It is a prototype and is not affiliated with the U.S. government.
