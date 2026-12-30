/** The Cloudflare side of an address: one tunnel and the DNS record that leads to it. */
export interface CloudflareAccess {
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_ZONE_ID: string;
  /** May edit tunnels in the account and DNS records in the zone, and nothing else. */
  CLOUDFLARE_API_TOKEN: string;
}

// oxlint-disable-next-line effecttsgo/extends-native-error -- Standalone Worker and script, no Effect.
class CloudflareError extends Error {
  readonly status: number;
  // Without the answer's text, which for a tunnel holds its token.
  constructor(method: string, status: number) {
    super(`Cloudflare: ${method} ${status}`);
    this.status = status;
  }
}

async function call<A>(env: CloudflareAccess, method: string, path: string, body?: unknown) {
  // oxlint-disable-next-line effecttsgo/global-fetch -- Standalone Worker uses the Cloudflare Fetch API.
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new CloudflareError(method, response.status);
  return ((await response.json()) as { result: A }).result;
}

const tunnelsOf = (env: CloudflareAccess) => `/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/cfd_tunnel`;
const recordsOf = (env: CloudflareAccess) => `/zones/${env.CLOUDFLARE_ZONE_ID}/dns_records`;

/** The tunnel of this name, made if it is missing. A failed attempt may have left one. */
export async function ensureTunnel(env: CloudflareAccess, name: string): Promise<string> {
  const query = new URLSearchParams({ name, is_deleted: "false" });
  const found = await call<ReadonlyArray<{ id: string; name: string }>>(
    env,
    "GET",
    `${tunnelsOf(env)}?${query}`,
  );
  const existing = found.find((tunnel) => tunnel.name === name);
  if (existing !== undefined) return existing.id;
  // Configured by the host, which alone knows the port its server got.
  const body = { name, config_src: "local" };
  return (await call<{ id: string }>(env, "POST", tunnelsOf(env), body)).id;
}

async function findRecords(env: CloudflareAccess, host: string) {
  const query = new URLSearchParams({ name: host });
  const found = await call<ReadonlyArray<{ id: string; name: string; content: string }>>(
    env,
    "GET",
    `${recordsOf(env)}?${query}`,
  );
  // These get deleted, so not on the word of the filter alone.
  return found.filter(({ name }) => name === host);
}

export async function ensureRecord(env: CloudflareAccess, host: string, tunnelId: string) {
  const content = `${tunnelId}.cfargotunnel.com`;
  const [record] = await findRecords(env, host);
  if (record?.content === content) return;
  if (record !== undefined) throw new Error("The name leads elsewhere");
  await call(env, "POST", recordsOf(env), {
    type: "CNAME",
    name: host,
    content,
    proxied: true,
  });
}

export const tunnelToken = (env: CloudflareAccess, tunnelId: string) =>
  call<string>(env, "GET", `${tunnelsOf(env)}/${tunnelId}/token`);

/** Makes every token handed out for this tunnel useless, and ends what is connected with one. */
export async function replaceToken(env: CloudflareAccess, tunnelId: string) {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  await call(env, "PATCH", `${tunnelsOf(env)}/${tunnelId}`, {
    tunnel_secret: btoa(String.fromCharCode(...secret)),
  });
  await call(env, "DELETE", `${tunnelsOf(env)}/${tunnelId}/connections`);
}

const ignoreMissing = (error: unknown) => {
  if (!(error instanceof CloudflareError) || error.status !== 404) throw error;
};

/** A tunnel cannot be deleted before the last connection is gone, which takes a moment. */
async function deleteTunnel(env: CloudflareAccess, id: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call(env, "DELETE", `${tunnelsOf(env)}/${id}`);
    } catch (error) {
      if (!(error instanceof CloudflareError) || error.status !== 400 || attempt === 5) throw error;
      // oxlint-disable-next-line effecttsgo/global-timers -- Standalone Worker and script, no Effect.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
}

/** Takes an address off the internet. Safe to repeat. */
export async function removeAddress(env: CloudflareAccess, host: string, tunnelName: string) {
  for (const record of await findRecords(env, host))
    await call(env, "DELETE", `${recordsOf(env)}/${record.id}`).catch(ignoreMissing);
  const query = new URLSearchParams({ name: tunnelName, is_deleted: "false" });
  const tunnels = await call<ReadonlyArray<{ id: string; name: string }>>(
    env,
    "GET",
    `${tunnelsOf(env)}?${query}`,
  );
  for (const { id, name } of tunnels) {
    if (name !== tunnelName) continue;
    await replaceToken(env, id)
      .then(() => deleteTunnel(env, id))
      .catch(ignoreMissing);
  }
}
