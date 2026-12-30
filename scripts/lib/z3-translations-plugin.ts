// oxlint-disable effecttsgo/node-builtin-import -- a bundler plugin has no Effect runtime.
import * as NodeFS from "node:fs";

import {
  mergeZ3Translations,
  type Z3Translations,
} from "../../packages/client-runtime/src/z3Translations.ts";

const UPSTREAM_CATALOG = /[\\/]src[\\/]i18n[\\/]translations[\\/][\w-]+\.json$/;

/** Puts Z3's texts into upstream's catalogs as they are bundled, so each language stays one file. */
export function z3TranslationsPlugin() {
  return {
    name: "z3:translations",
    enforce: "pre" as const,
    transform(this: { readonly addWatchFile: (file: string) => void }, code: string, id: string) {
      if (!UPSTREAM_CATALOG.test(id)) return null;
      const file = id.replace(/translations(?=[\\/][\w-]+\.json$)/, "translations-z3");
      if (!NodeFS.existsSync(file)) return null;
      this.addWatchFile(file);
      const z3: Z3Translations = JSON.parse(NodeFS.readFileSync(file, "utf8"));
      return { code: JSON.stringify(mergeZ3Translations(JSON.parse(code), z3)), map: null };
    },
  };
}
