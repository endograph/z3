/** What a commons and the address service at onz3.app say to each other. */
import * as Schema from "effect/Schema";

export const COMMONS_ADDRESS_SERVICE = "https://onz3.app";
/** Asks for an address, signed with the environment's key. */
export const ADDRESS_CLAIM_TYP = "z3-address-claim+jwt";
/** Asks what became of a claim, signed with the same key. */
export const ADDRESS_POLL_TYP = "z3-address-poll+jwt";
export const ADDRESS_CLAIM_SECONDS = 15 * 60;
/** The page where someone approves a claim shows the machine's name and takes no other characters. */
export const MACHINE_NAME = /^[\p{L}\p{N} ._()-]{1,64}$/u;

export const AddressClaim = Schema.Struct({
  claim: Schema.String,
  code: Schema.String,
  url: Schema.String,
});
export const AddressAnswer = Schema.Union([
  Schema.Struct({ state: Schema.Literal("waiting") }),
  Schema.Struct({
    state: Schema.Literal("approved"),
    origin: Schema.String,
    /** Runs this one tunnel. */
    token: Schema.String,
  }),
  Schema.Struct({ state: Schema.Literal("refused"), reason: Schema.String }),
]);
export type AddressAnswer = typeof AddressAnswer.Type;

/** Whether this is an address the service hands out: one name of its own form below its host. */
export function isServiceAddress(origin: string, service = COMMONS_ADDRESS_SERVICE): boolean {
  if (!URL.canParse(origin)) return false;
  const { protocol, host, origin: canonical } = new URL(origin);
  const suffix = `.${new URL(service).host}`;
  return (
    protocol === "https:" &&
    canonical === origin &&
    host.endsWith(suffix) &&
    /^[a-z]+-[a-z]+-[0-9]+$/u.test(host.slice(0, -suffix.length))
  );
}
