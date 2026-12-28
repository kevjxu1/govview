// GovView on Azure: a container app, its registry, a PostgreSQL database and the permissions the app needs.
// The Key Vault and the Azure OpenAI account must already exist. See README.md for how to deploy.
targetScope = 'resourceGroup'

param location string = resourceGroup().location
param keyVaultName string
param openAiAccountName string
param openAiResourceGroup string
param openAiDeployment string

@description('The person who administers the database: their Microsoft Entra object ID and sign-in name.')
param adminObjectId string
param adminName string

@description('Optional public IP address of the administrator, allowed through the database firewall.')
param adminIpAddress string = ''

@description('Container image to run. Leave empty on the first deployment, before an image has been built.')
param image string = ''

var suffix = uniqueString(resourceGroup().id)
var databaseName = 'govview'
var identityName = 'id-govview'
var tags = { project: 'govview' }
var secretsUserRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')
var acrPullRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: keyVaultName
}

resource openAi 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = {
  name: openAiAccountName
  scope: resourceGroup(openAiResourceGroup)
}

// A separate identity, so it can be given access before the app that uses it is created.
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: identityName
  location: location
  tags: tags
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: 'acrgovview${suffix}'
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: false }
}

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-govview'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: 1 }
  }
}

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-govview'
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
  }
}

// The app's log files. The container's own disk is lost at every restart and release.
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'stgovview${suffix}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    supportsHttpsTrafficOnly: true
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
  }
}

resource fileService 'Microsoft.Storage/storageAccounts/fileServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource logShare 'Microsoft.Storage/storageAccounts/fileServices/shares@2023-05-01' = {
  parent: fileService
  name: 'logs'
  properties: { shareQuota: 5 }
}

resource logStorage 'Microsoft.App/managedEnvironments/storages@2024-03-01' = {
  parent: environment
  name: 'logs'
  properties: {
    azureFile: {
      accountName: storage.name
      accountKey: storage.listKeys().keys[0].value
      shareName: logShare.name
      accessMode: 'ReadWrite'
    }
  }
}

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: 'psql-govview-${suffix}'
  location: location
  tags: tags
  sku: { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    version: '17'
    storage: { storageSizeGB: 32 }
    backup: { backupRetentionDays: 7 }
    // Sign-in is with Microsoft Entra only; there are no database passwords.
    authConfig: {
      activeDirectoryAuth: 'Enabled'
      passwordAuth: 'Disabled'
      tenantId: subscription().tenantId
    }
  }
}

resource database 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: postgres
  name: databaseName
}

resource administrator 'Microsoft.DBforPostgreSQL/flexibleServers/administrators@2024-08-01' = {
  parent: postgres
  name: adminObjectId
  properties: {
    principalName: adminName
    principalType: 'User'
    tenantId: subscription().tenantId
  }
  dependsOn: [database]
}

// Container Apps has no small, fixed set of outbound addresses, so connections from inside Azure are allowed.
resource azureServices 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = {
  parent: postgres
  name: 'AllowAllAzureServicesAndResourcesWithinAzureIps'
  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
  dependsOn: [administrator]
}

resource adminComputer 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = if (!empty(adminIpAddress)) {
  parent: postgres
  name: 'administrator'
  properties: { startIpAddress: adminIpAddress, endIpAddress: adminIpAddress }
  // The server accepts one firewall change at a time.
  dependsOn: [azureServices]
}

resource pullImages 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(registry.id, identity.id, acrPullRole)
  scope: registry
  properties: {
    roleDefinitionId: acrPullRole
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource readSecrets 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(vault.id, identity.id, secretsUserRole)
  scope: vault
  properties: {
    roleDefinitionId: secretsUserRole
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

module useOpenAi 'openai-access.bicep' = {
  name: 'govview-openai-access'
  scope: resourceGroup(openAiResourceGroup)
  params: {
    accountName: openAiAccountName
    principalId: identity.properties.principalId
  }
}

// The app and the backfill job read the same data with the same access.
var appEnvironment = [
  { name: 'PGHOST', value: postgres.properties.fullyQualifiedDomainName }
  { name: 'PGDATABASE', value: databaseName }
  // The database role for the app's identity carries the identity's name.
  { name: 'PGUSER', value: identityName }
  { name: 'AZURE_CLIENT_ID', value: identity.properties.clientId }
  { name: 'AZURE_OPENAI_ENDPOINT', value: openAi.properties.endpoint }
  { name: 'AZURE_OPENAI_DEPLOYMENT', value: openAiDeployment }
  { name: 'CONGRESS_API_KEY', secretRef: 'congress-api-key' }
]
var appRegistries = [{ server: registry.properties.loginServer, identity: identity.id }]
var appSecrets = [
  {
    name: 'congress-api-key'
    keyVaultUrl: '${vault.properties.vaultUri}secrets/congress-api-key'
    identity: identity.id
  }
]

resource app 'Microsoft.App/containerApps@2024-03-01' = if (!empty(image)) {
  name: 'ca-govview'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: { external: true, targetPort: 3000, allowInsecure: false }
      registries: appRegistries
      secrets: appSecrets
    }
    template: {
      containers: [
        {
          name: 'govview'
          image: image
          // Azure pairs 2 GB of memory with 1 vCPU. The app's cache may use up to 1 GB of it.
          resources: { cpu: json('1.0'), memory: '2Gi' }
          env: appEnvironment
          volumeMounts: [{ volumeName: 'logs', mountPath: '/var/log/govview' }]
        }
      ]
      volumes: [
        {
          name: 'logs'
          storageType: 'AzureFile'
          storageName: logStorage.name
          // Owned by the image's "node" user. nobrl avoids lock errors on SMB.
          mountOptions: 'uid=1000,gid=1000,dir_mode=0770,file_mode=0660,nobrl'
        }
      ]
      // Exactly one copy: the 12-hour refresh runs inside the app, so it must neither stop nor run twice.
      scale: { minReplicas: 1, maxReplicas: 1 }
    }
  }
  dependsOn: [pullImages, readSecrets, useOpenAi]
}

// A one-time load of a whole Congress. It runs only when started by hand and costs nothing otherwise.
resource backfill 'Microsoft.App/jobs@2024-03-01' = if (!empty(image)) {
  name: 'caj-govview-backfill'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
      replicaTimeout: 86400
      replicaRetryLimit: 3
      registries: appRegistries
      secrets: appSecrets
    }
    template: {
      containers: [
        {
          name: 'backfill'
          image: image
          command: ['node', 'scripts/backfill.ts']
          resources: { cpu: json('1.0'), memory: '2Gi' }
          env: concat(appEnvironment, [{ name: 'NODE_OPTIONS', value: '--max-old-space-size=1536' }])
        }
      ]
    }
  }
  dependsOn: [pullImages, readSecrets, useOpenAi]
}

output registryName string = registry.name
output registryServer string = registry.properties.loginServer
output identityName string = identity.name
output identityPrincipalId string = identity.properties.principalId
output databaseHost string = postgres.properties.fullyQualifiedDomainName
output url string = empty(image) ? '' : 'https://${app!.properties.configuration.ingress.fqdn}'
