export const canonicalHttpOrigin = (origin: string): string | undefined => {
  try {
    const parsed = new URL(origin);
    return ["http:", "https:"].includes(parsed.protocol) &&
      (parsed.origin === origin || parsed.origin + "/" === origin)
      ? parsed.origin
      : undefined;
  } catch {
    return undefined;
  }
};

/** What `--public-url` names: the origins, none of them for `none`, or why it cannot be used. */
export function parsePublicUrl(
  values: ReadonlyArray<string>,
): { readonly origins: ReadonlyArray<string> } | { readonly problem: string } {
  const parts = values.flatMap((value) => value.split(",")).map((value) => value.trim());
  if (parts.length === 1 && parts[0] === "none") return { origins: [] };
  if (parts.includes("none")) return { problem: "--public-url none cannot be combined." };
  const origins = parts.map(canonicalHttpOrigin);
  const wrong = origins.indexOf(undefined);
  return wrong === -1
    ? { origins: [...new Set(origins.filter((origin) => origin !== undefined))] }
    : {
        problem: `"${parts[wrong]}" is not an address --public-url can use. Give the scheme, the host in lower case and any unusual port, and no path, for example --public-url https://commons.example.com.`,
      };
}

export const NEEDS_PUBLIC_URL =
  "A new commons needs the address people open. This environment was not made one. Choose the address, point it at this server, and start again with it, for example: t3 serve --commons --public-url https://commons.example.com. If the commons is reached only through T3 Connect or from this machine, pass --public-url none.";

export const alreadyUsed = (baseDir: string) =>
  `Someone already works in ${baseDir}, so it cannot become a commons. Use a machine of its own for that, or another --base-dir.`;
