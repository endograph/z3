import { loadRepoEnv } from "../../../scripts/lib/public-config.ts";

interface BuildOptions {
  readonly transform?: { readonly define?: Readonly<Record<string, string>> };
}

/** The hosts of copied links, read by `src/state/copyLinks.ts`. Empty in a source build. */
export default function linkHostValues() {
  const env = loadRepoEnv();
  return {
    name: "z3-link-host-values",
    options(options: BuildOptions) {
      return {
        ...options,
        transform: {
          ...options.transform,
          define: {
            ...options.transform?.define,
            __Z3_JOIN_HOST__: JSON.stringify(env.Z3_JOIN_HOST?.trim() ?? ""),
            __Z3_SHARED_HOST__: JSON.stringify(env.Z3_SHARED_HOST?.trim() ?? ""),
          },
        },
      };
    },
  };
}
