# Deploying GovView to Azure

`main.bicep` describes the Azure resources: a container app, its image registry, a PostgreSQL database and a storage account whose file share keeps the app's [log files](../DEVELOPMENT.md#server-logs) at `/var/log/govview`. It needs an existing Key Vault holding a `congress-api-key` secret, and an existing Azure OpenAI deployment.

Run these from the repository root.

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

## Backfill a Congress

The job `caj-govview-backfill` loads and summarizes every roll call of one Congress (the 119th unless `BACKFILL_CONGRESS` says otherwise). It runs in Azure, so your computer can be off. It only runs when you start it, and deploying `main.bicep` updates its image along with the app's.

It saves all votes first, then summarizes bills, then amendments. It skips amendments if fewer than 70% have both the amendment's text and the bill's. It stops after $25 of AI use (`BACKFILL_MAX_DOLLARS`), counted across restarts. Starting it again does only what is left.

```powershell
# Optional: double the model's speed limit (thousands of tokens a minute) while it runs.
$model = "-g", "<openai group>", "-n", "<account>", "--deployment-name", "<deployment>",
  "--model-name", "gpt-4.1-mini", "--model-version", "2025-04-14", "--model-format", "OpenAI", "--sku-name", "GlobalStandard"
az cognitiveservices account deployment create @model --sku-capacity 200

az containerapp job start -g rg-govview -n caj-govview-backfill

# Check progress
az containerapp job execution list -g rg-govview -n caj-govview-backfill -o table
az containerapp job logs show -g rg-govview -n caj-govview-backfill --container backfill --tail 50

# Stop it, if needed
az containerapp job stop -g rg-govview -n caj-govview-backfill --job-execution-name <name>

# Restore the speed limit when it is done
az cognitiveservices account deployment create @model --sku-capacity 100
```
