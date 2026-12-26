import { AzureCliCredential, ManagedIdentityCredential } from "@azure/identity";
import type { TokenCredential } from "@azure/identity";

/** Container Apps sets this, which tells Azure apart from a developer's computer. */
export const onAzure = () => Boolean(process.env.CONTAINER_APP_NAME);

let credential: TokenCredential | undefined;

/** The app's managed identity on Azure, or your `az login` locally. */
export function azureCredential(): TokenCredential {
  credential ??= onAzure()
    ? new ManagedIdentityCredential({ clientId: process.env.AZURE_CLIENT_ID })
    : new AzureCliCredential();
  return credential;
}
