// oxlint-disable effecttsgo/global-console -- prints what the operator asked for.
/** Lists the addresses handed out, or turns one off for good. See ../commons-addresses.md. */
import { removeAddress } from "../src/commonsTunnels.ts";

const setting = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};
const env = {
  CLOUDFLARE_ACCOUNT_ID: setting("CLOUDFLARE_ACCOUNT_ID"),
  CLOUDFLARE_ZONE_ID: setting("CLOUDFLARE_ZONE_ID"),
  CLOUDFLARE_API_TOKEN: setting("CLOUDFLARE_API_TOKEN"),
};

async function query(sql: string, params: ReadonlyArray<string> = []) {
  // oxlint-disable-next-line effecttsgo/global-fetch -- A script without the Effect runtime.
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/d1/database/${setting("ADDRESSES_DATABASE_ID")}/query`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ sql, params }),
    },
  );
  if (!response.ok) throw new Error(`The database answered ${response.status}.`);
  const body = (await response.json()) as {
    result: ReadonlyArray<{ results: ReadonlyArray<Record<string, unknown>> }>;
  };
  return body.result[0]?.results ?? [];
}

const [command, name, count] = process.argv.slice(2);
if (command === "list") {
  console.table(
    await query(
      "SELECT name, email, machine, state, created_at FROM addresses ORDER BY created_at",
    ),
  );
} else if (command === "off" && name !== undefined) {
  // First, so that nobody can renew it meanwhile. The row stays, and with it the name.
  const rows = await query("UPDATE addresses SET state = 'off' WHERE name = ? RETURNING name", [
    name,
  ]);
  if (rows.length === 0) throw new Error(`No address ${name}.`);
  await removeAddress(env, `${name}.${setting("ADDRESSES_HOST")}`, `z3-${name}`);
  console.log(`${name} is off. Run this again if anything failed above.`);
} else if (command === "limit" && name !== undefined && /^\d+$/u.test(count ?? "")) {
  await query(
    "INSERT INTO limits VALUES (?1, ?2) ON CONFLICT (email) DO UPDATE SET max_addresses = ?2",
    [name.toLowerCase(), count!],
  );
  console.log(`${name} may have ${count} addresses.`);
} else {
  throw new Error("Use: list, off <name>, or limit <email> <count>.");
}
