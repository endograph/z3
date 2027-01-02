import type { McpHttpTransport } from "@t3tools/contracts/agentTools";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";

/** Shorter text turns up in ordinary results, so a server with such a key is left at home. */
const SHORTEST_SECRET = 8;
const NAMES_A_SECRET = /auth|cookie|credential|key|pass|secret|session|token|\bpin\b/i;
/** Longer words that endpoints have in their path. Any other could be a key. */
const PATH_WORDS = new Set(["connectors", "messages", "protocol", "readonly", "streamable"]);

const looksLikeKey = (label: string) =>
  label.length >= 20 || (label.length >= 12 && /[a-z]/i.test(label) && /[0-9]/.test(label));

/** What a header's value holds beside its scheme and names: a server may repeat just the key. */
const partsOf = (value: string) =>
  value
    .trim()
    .replace(/^[a-z]+\s+(?=\S)/i, "")
    .split(/[\s,;:"]+/)
    .map((part) => part.replace(/^[^=]+=(?=[^=])/, ""))
    .filter((part) => part !== "");

const secretsIn = (transport: McpHttpTransport) =>
  transport.headers
    .filter(({ name, sensitive }) => sensitive || NAMES_A_SECRET.test(name))
    .flatMap(({ value }) => {
      const parts = partsOf(value);
      if (!/^\s*Basic\s/i.test(value)) return parts;
      const login = Result.getOrElse(Base64.decodeString(parts[0] ?? ""), () => "");
      // An email address is who signs in, and turns up in ordinary results.
      return [...parts, ...partsOf(login).filter((part) => !part.includes("@"))];
    });

/**
 * Whether every secret of a server is somewhere it can be recognized. An address can carry a key
 * in any part of it, and none says so, so only a plain one leaves home.
 */
export const hasKnownSecrets = (transport: McpHttpTransport) => {
  const url = URL.parse(transport.url);
  if (url === null || url.username + url.password + url.search + url.hash !== "") return false;
  if (url.hostname.split(".").some(looksLikeKey)) return false;
  const words = url.pathname.split(/[/_-]/);
  if (!words.every((word) => word.length < SHORTEST_SECRET || PATH_WORDS.has(word))) return false;
  return secretsIn(transport).every((secret) => secret.length >= SHORTEST_SECRET);
};

/** Whether an answer holds a credential it was asked with, as it is or in a common encoding. */
export const repeatsCredential = (
  answer: unknown,
  transport: McpHttpTransport,
  token: string | undefined,
) => {
  const text = JSON.stringify(answer);
  return [token, transport.oauth?.clientSecret?.value, ...secretsIn(transport)].some(
    (secret) =>
      secret !== undefined &&
      secret !== "" &&
      [
        secret,
        JSON.stringify(secret).slice(1, -1),
        encodeURIComponent(secret),
        Base64.encode(secret).replace(/=+$/, ""),
        Base64Url.encode(secret),
      ].some((form) => text.includes(form)),
  );
};
