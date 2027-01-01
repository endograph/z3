import { NormalizedEmail } from "@t3tools/contracts/multiplayer";
import * as Schema from "effect/Schema";

const isEmail = Schema.is(NormalizedEmail);
const asciiOf = (text: string) => text.replace(/\P{ASCII}/gu, "");
/**
 * In lower case, or undefined where it is none that anyone can be invited with. Some other letters
 * have an ASCII one as their lower case, such as the Kelvin sign, and would be someone else. Control
 * and format characters do not show, so an address with one looks like another.
 */
export const normalizeEmail = (raw: string) => {
  if (/\p{C}/u.test(raw)) return undefined;
  const email = raw.trim().toLowerCase();
  return isEmail(email) && asciiOf(email) === asciiOf(raw.trim()).toLowerCase() ? email : undefined;
};
