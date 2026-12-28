import { AzureCliCredential, ManagedIdentityCredential } from "@azure/identity";
import type { TokenCredential } from "@azure/identity";

// Container Apps sets one of these in apps and jobs, which tells Azure apart from a developer's computer.
export const onAzure = () => Boolean(process.env.CONTAINER_APP_NAME || process.env.CONTAINER_APP_JOB_NAME);

let credential: TokenCredential | undefined;

/** The app's managed identity on Azure, or your `az login` locally. */
export function azureCredential(): TokenCredential {
  credential ??= onAzure()
    ? new ManagedIdentityCredential({ clientId: process.env.AZURE_CLIENT_ID })
    : new AzureCliCredential();
  return credential;
}
