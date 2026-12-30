import { mergeZ3Translations, type Z3Translations } from "@t3tools/client-runtime/z3-translations";

// Metro cannot combine two files while bundling. The brand step does it before a release is built,
// which leaves these empty. Metro does not accept `with { type: "json" }` either.
const Z3_TRANSLATIONS: Readonly<
  Record<string, () => Promise<{ readonly default: Z3Translations }>>
> = {
  es: () => import("./translations-z3/es.json"),
  zh: () => import("./translations-z3/zh.json"),
  "pt-BR": () => import("./translations-z3/pt-BR.json"),
  fr: () => import("./translations-z3/fr.json"),
  de: () => import("./translations-z3/de.json"),
  ja: () => import("./translations-z3/ja.json"),
  ko: () => import("./translations-z3/ko.json"),
  pl: () => import("./translations-z3/pl.json"),
  ru: () => import("./translations-z3/ru.json"),
  sv: () => import("./translations-z3/sv.json"),
};

/** One of upstream's catalogs with Z3's texts, for both phone apps. */
export async function withZ3Translations(locale: string, upstream: unknown): Promise<unknown> {
  const load = Z3_TRANSLATIONS[locale];
  if (!load) return upstream;
  return mergeZ3Translations(upstream as Record<string, unknown>, (await load()).default);
}
