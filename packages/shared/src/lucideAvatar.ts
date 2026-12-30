/**
 * foxnet thread avatars: a lucide icon drawn as a standalone SVG, so a `lucide` avatar can be
 * stored as an image asset that every client shows the same way (the mobile app has no lucide
 * package). `lucideIcons.json` holds each icon's SVG body from `@iconify-json/lucide`, with the
 * shared stroke attributes moved to the root element.
 *
 * Colours match web's project icons (`projectIconColors.ts`): Tailwind's 600 shade, and 400 in
 * dark mode through a `prefers-color-scheme` rule. Browsers apply the rule themselves; the
 * mobile app resolves it with `resolveProjectFaviconColorScheme`.
 */

import type { ProjectIconColor } from "@t3tools/contracts/project";
import lucideIcons from "./lucideIcons.json" with { type: "json" };

const ICONS: Readonly<Record<string, string>> = lucideIcons.icons;
const ALIASES: Readonly<Record<string, string>> = lucideIcons.aliases;

const COLORS: Readonly<
  Record<ProjectIconColor, { readonly light: string; readonly dark: string }>
> = {
  gray: { light: "#4a5565", dark: "#99a1af" },
  red: { light: "#e7000b", dark: "#ff6467" },
  orange: { light: "#f54900", dark: "#ff8904" },
  amber: { light: "#e17100", dark: "#ffb900" },
  yellow: { light: "#d08700", dark: "#fdc700" },
  lime: { light: "#5ea500", dark: "#9ae600" },
  green: { light: "#00a63e", dark: "#05df72" },
  emerald: { light: "#009966", dark: "#00d492" },
  teal: { light: "#009689", dark: "#00d5be" },
  cyan: { light: "#0092b8", dark: "#00d3f2" },
  sky: { light: "#0084d1", dark: "#00bcff" },
  blue: { light: "#155dfc", dark: "#51a2ff" },
  indigo: { light: "#4f39f6", dark: "#7c86ff" },
  violet: { light: "#7f22fe", dark: "#a684ff" },
  purple: { light: "#9810fa", dark: "#c27aff" },
  fuchsia: { light: "#c800de", dark: "#ed6aff" },
  pink: { light: "#e60076", dark: "#fb64b6" },
  rose: { light: "#ec003f", dark: "#ff637e" },
};

export function hasLucideIcon(name: string): boolean {
  return ICONS[ALIASES[name] ?? name] !== undefined;
}

/** The icon as SVG markup in `color`, or null for a name the bundled set doesn't have. */
export function lucideAvatarSvg(name: string, color: ProjectIconColor): string | null {
  const body = ICONS[ALIASES[name] ?? name];
  if (body === undefined) return null;
  const { light, dark } = COLORS[color] ?? COLORS.gray;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" ` +
    `fill="none" stroke="${light}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
    `<style>@media (prefers-color-scheme: dark){svg{stroke:${dark}}.f{fill:${dark}}}</style>` +
    `${body.replaceAll('fill="currentColor"', `fill="${light}" class="f"`)}</svg>`
  );
}
