import { AzureCliCredential, ManagedIdentityCredential } from "@azure/identity";
import type { TokenCredential } from "@azure/identity";

/** App Service sets this, which tells Azure apart from a developer's computer. */
export const onAzure = () => Boolean(process.env.WEBSITE_SITE_NAME);

let credential: TokenCredential | undefined;

/** The app's managed identity on Azure, or your `az login` locally. */
export function azureCredential(): TokenCredential {
  credential ??= onAzure() ? new ManagedIdentityCredential() : new AzureCliCredential();
  return credential;
}
