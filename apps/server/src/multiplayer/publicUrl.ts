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

/**
 * What `--public-url` names: the origins, none of them for `none`, whether `auto` asks for one of
 * ours, or why it cannot be used.
 */
export function parsePublicUrl(
  values: ReadonlyArray<string>,
):
  | { readonly origins: ReadonlyArray<string>; readonly isAutomatic: boolean }
  | { readonly problem: string } {
  const named = values.flatMap((value) => value.split(",")).map((value) => value.trim());
  const parts = named.filter((part) => part !== "auto");
  const isAutomatic = parts.length < named.length;
  if (named.length === 1 && named[0] === "none") return { origins: [], isAutomatic };
  if (parts.includes("none")) return { problem: "--public-url none cannot be combined." };
  const origins = parts.map(canonicalHttpOrigin);
  const wrong = origins.indexOf(undefined);
  return wrong === -1
    ? { origins: [...new Set(origins.filter((origin) => origin !== undefined))], isAutomatic }
    : {
        problem: `"${parts[wrong]}" is not an address --public-url can use. Give the scheme, the host in lower case and any unusual port, and no path, for example --public-url https://commons.example.com.`,
      };
}

export const NEEDS_PUBLIC_URL =
  "A new commons needs the address people open. This environment was not made one. Start again with t3 serve --commons --public-url auto to get one below onz3.app, which you approve in a browser. Or point an address of your own at this server and pass it, for example --public-url https://commons.example.com. If the commons is reached only through T3 Connect or from this machine, pass --public-url none.";

export const alreadyUsed = (baseDir: string) =>
  `Someone already works in ${baseDir}, so it cannot become a commons. Use a machine of its own for that, or another --base-dir.`;
