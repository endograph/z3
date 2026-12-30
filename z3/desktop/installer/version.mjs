// Year, month and day, then the release of that day: 2026.1228.1. Always higher than the last one
// and never equal to a T3 Code version. Updates compare it as semver, so no part starts with 0.
export const VERSION_PATTERN = /^20\d\d\.(?:[1-9]|1[0-2])\d\d\.[1-9]\d*$/u;

export function nextVersion(tags, now = new Date()) {
  const day = `${now.getUTCFullYear()}.${(now.getUTCMonth() + 1) * 100 + now.getUTCDate()}`;
  const used = tags
    .filter((tag) => tag.startsWith(`v${day}.`))
    .map((tag) => Number(tag.split(".")[2]));
  return `${day}.${Math.max(0, ...used) + 1}`;
}
