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
