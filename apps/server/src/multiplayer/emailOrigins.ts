import * as Config from "effect/Config";
const canonicalHttpOrigin = (origin: string): string | undefined => {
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

export const emailOrigins = Config.String("T3CODE_EMAIL_ORIGINS").pipe(
  Config.withDefault(""),
  Config.map(
    (raw) =>
      new Set(
        raw
          .split(",")
          .map((value) => value.trim())
          .map(canonicalHttpOrigin)
          .filter((value) => value !== undefined),
      ),
  ),
);
