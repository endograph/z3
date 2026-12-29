import { loadRepoEnv } from "../../../scripts/lib/public-config.ts";

interface BuildOptions {
  readonly transform?: { readonly define?: Readonly<Record<string, string>> };
}

/** Build values of the private beta, read by `src/connection/betaPass.ts`. Empty turns it off. */
export default function betaPassValues() {
  const env = loadRepoEnv();
  return {
    name: "z3-beta-pass-values",
    options(options: BuildOptions) {
      return {
        ...options,
        transform: {
          ...options.transform,
          define: {
            ...options.transform?.define,
            __BETA_PASS_ISSUER__: JSON.stringify(env.T3CODE_BETA_PASS_ISSUER?.trim() ?? ""),
            __BETA_PASS_PUBLIC_KEYS__: JSON.stringify(
              env.T3CODE_BETA_PASS_PUBLIC_KEYS?.trim() ?? "",
            ),
          },
        },
      };
    },
  };
}
