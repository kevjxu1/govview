/**
 * Run once after deploying: gives the web app's identity its own database role, limited to the govview database.
 * Needs PGHOST, PGUSER (the database administrator), APP_NAME and APP_PRINCIPAL_ID, plus `az login`.
 */
import pg from "pg";
import { azureCredential } from "../lib/azure.ts";

const { APP_NAME, APP_PRINCIPAL_ID } = process.env;
if (!/^[a-z0-9-]+$/.test(APP_NAME ?? "") || !APP_PRINCIPAL_ID) throw new Error("Set APP_NAME and APP_PRINCIPAL_ID.");

const token = (await azureCredential().getToken("https://ossrdbms-aad.database.windows.net/.default"))!.token;

async function inDatabase(database: string, statements: (client: pg.Client) => Promise<void>) {
  const client = new pg.Client({ database, password: token, ssl: { rejectUnauthorized: true } });
  await client.connect();
  try {
    await statements(client);
  } finally {
    await client.end();
  }
}

// Roles for Microsoft Entra identities can only be created from the `postgres` database.
await inDatabase("postgres", async (client) => {
  const existing = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [APP_NAME]);
  if (!existing.rowCount) {
    await client.query("SELECT pgaadauth_create_principal_with_oid($1, $2, 'service', false, false)", [
      APP_NAME,
      APP_PRINCIPAL_ID,
    ]);
  }
});

await inDatabase("govview", async (client) => {
  await client.query(`GRANT CONNECT, CREATE, TEMPORARY ON DATABASE govview TO "${APP_NAME}"`);
  await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO "${APP_NAME}"`);
});

console.log(`Database access is ready for ${APP_NAME}.`);
