// Upstream's translations and Z3's own are separate files in the source, and one in what is built.
import * as NodeFS from "node:fs";

import { mergeZ3Translations } from "../../packages/client-runtime/src/z3Translations.ts";

/** Where Z3's texts for one of upstream's catalogs are. */
export const z3Catalog = (file) => file.replace("/i18n/translations/", "/i18n/translations-z3/");

/** A catalog with Z3's texts. In a tree the brand step has changed, they are already in it. */
export function readCatalog(path) {
  const catalog = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  const z3 = z3Catalog(path);
  if (!NodeFS.existsSync(z3)) return catalog;
  return mergeZ3Translations(catalog, JSON.parse(NodeFS.readFileSync(z3, "utf8")));
}
