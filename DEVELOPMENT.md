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
