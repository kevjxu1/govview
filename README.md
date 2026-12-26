# GovView

Plain-language view of the latest and most contested U.S. House votes. This is a prototype: it runs on your own computer and can be deployed to Azure.

## Run it

Needs Node.js 24, an Azure sign-in (`az login`) with access to an Azure OpenAI deployment, and a free [Congress.gov API key](https://api.congress.gov/sign-up/).

```powershell
npm install
Copy-Item .env.example .env.local   # then fill in your endpoint, deployment and key
npm run refresh                     # fetch and summarize; a new database starts with the latest 20 roll calls
npm run dev                         # http://localhost:3000
```

While the app is running it refreshes every 12 hours. Without an AI setup, votes still appear and summaries show as pending.

| Command | What it does |
|---|---|
| `npm test` | Tests for reading votes, choosing bill text, the database and resuming |
| `npm run typecheck` | Type check |
| `npm run build` then `npm start` | Production build |

## Where the data comes from

| Data | Source | Key needed |
|---|---|---|
| List of votes | Congress.gov API (`/v3/house-vote`) | Free key (`CONGRESS_API_KEY`) |
| Counts and each member's vote | `clerk.house.gov/evs/{year}/roll{number}.xml` | No |
| Bill text versions and official summaries | GovInfo bill status files | No |
| Summaries | Your Azure OpenAI deployment | Azure sign-in |

## How fetching works

A new database starts with the latest 20 roll calls. Each refresh:

1. Fetches every roll call after the last one fetched successfully (the `fetch_state` table), with no limit.
2. If one fails, carries on with the rest but holds that position, so the next refresh retries from there. Five failures in a row end the run.
3. Downloads the latest 10 again to pick up corrections.
4. Retries summaries still marked pending.

## Data

Production uses PostgreSQL. Local testing uses SQLite in `data/govview.db`, with no setup: delete that file to start over, and older layouts are converted automatically. The app uses PostgreSQL whenever `PGHOST` is set, and on Azure it refuses to start without it. The tests cover both, using PGlite (PostgreSQL that runs inside Node).

| Table | One row per |
|---|---|
| `roll_calls` | Roll call |
| `party_votes` | Roll call and party |
| `member_votes` | Roll call and member |
| `summaries` | Summarized text (`content` is plain text) |
| `fetch_state` | Chamber: how far fetching has reached |
| `meta` | Last refresh and last error times |

## How summaries work

- The text used is the latest version dated on or before the vote. Uncertain matches are marked provisional.
- The AI writes a draft, then checks it against the text in a second pass.
- When a text only edits wording that isn't shown, the one-line summary is fixed wording, because the model tends to guess the effect.
- What each vote decided, and all counts and names, come from code and the vote record, not from AI.
- If Azure's content filter declines a text, the official Congressional Research Service summary is shown.

## Deploy to Azure

Runs as a container on Azure Container Apps with PostgreSQL, defined in `infra/`. It needs an existing Key Vault holding a `congress-api-key` secret, and an existing Azure OpenAI deployment.

```powershell
$group = "rg-govview"
$me = az ad signed-in-user show --query "{id:id, name:userPrincipalName}" -o json | ConvertFrom-Json
$settings = "keyVaultName=<vault>", "openAiAccountName=<account>", "openAiResourceGroup=<group>",
  "openAiDeployment=<deployment>", "adminObjectId=$($me.id)", "adminName=$($me.name)", "adminIpAddress=<your public IP>"

# 1. Create everything except the app, then build the image in Azure.
$out = az deployment group create -g $group -f infra/main.bicep -p $settings --query properties.outputs -o json | ConvertFrom-Json
az acr build -r $out.registryName.value -t govview:v1 .

# 2. Give the app's identity its database role (once).
$env:PGHOST = $out.databaseHost.value; $env:PGUSER = $me.name
$env:APP_NAME = $out.identityName.value; $env:APP_PRINCIPAL_ID = $out.identityPrincipalId.value
node scripts/grant-app-access.ts
Remove-Item Env:PGHOST, Env:PGUSER, Env:APP_NAME, Env:APP_PRINCIPAL_ID

# 3. Create the app. For later releases, build a new tag and run only this step.
az deployment group create -g $group -f infra/main.bicep -p $settings "image=$($out.registryServer.value)/govview:v1"
```

Anything in Azure can reach the database's sign-in page, because Container Apps has no small fixed set of addresses. Signing in still requires a Microsoft Entra identity with a database role.

## Known limits

- **AI summaries can still be wrong.** The second pass does not catch everything, especially on very long bills.
- Amendment votes get no summary.
- Votes without a yes or no (attendance checks, Speaker elections) are skipped.
- No Senate votes and no representative tracking yet.
