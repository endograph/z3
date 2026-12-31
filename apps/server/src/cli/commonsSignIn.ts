import { OWNER_MEMBER_ID } from "@t3tools/contracts/multiplayer";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import { printable } from "../multiplayer/Authorizer.ts";
import {
  labelOf,
  runChange,
  type SignInPerson,
  type SignInPlan,
} from "../multiplayer/changeSignIn.ts";
import { readPublicOrigin } from "../multiplayer/isCommons.ts";
import type { OwnSignIn } from "../multiplayer/signInRecords.ts";
import { authLocationFlags, resolveCliAuthConfig, TtlFromString } from "./config.ts";

const serviceOf = (signIn: OwnSignIn | "z3" | undefined) =>
  signIn === undefined || signIn === "z3"
    ? "with Z3's own sign-in"
    : `at ${signIn.issuer}, as the client ${signIn.clientId}. A sign-in lasts ${
        signIn.lasts === "token" ? "as long as its ID token" : Duration.format(signIn.lasts)
      }`;

const listOf = (people: ReadonlyArray<SignInPerson>) => {
  const rows = people.map((person) => [
    labelOf(person),
    `${person.email ?? "NO EMAIL"}${person.isCorrected ? " (new)" : ""}`,
    person.lastConnected === undefined
      ? "never connected"
      : `last connected ${person.lastConnected.slice(0, 10)}`,
  ]);
  const widthOf = (column: number) => Math.max(...rows.map((row) => row[column]!.length));
  return rows.map(
    ([name, email, seen]) => `  ${name!.padEnd(widthOf(0))}  ${email!.padEnd(widthOf(1))}  ${seen}`,
  );
};

const namesOf = (people: ReadonlyArray<SignInPerson>) => people.map(labelOf).join(", ");
const computers = (count: number) =>
  count === 1 ? "1 linked computer" : `${count} linked computers`;

/** What the change does, in the order that matters to an owner who is about to decide. */
const consequencesOf = (plan: SignInPlan, origin: string) => {
  const { people, to, linksKept, linksEnded } = plan;
  const corrected = people.filter(({ isCorrected }) => isCorrected);
  if (to === undefined) {
    const withKey = corrected.filter(({ needsKey }) => needsKey);
    const waiting = corrected.filter(({ id }) => id !== OWNER_MEMBER_ID);
    return [
      `- ${namesOf(corrected)}: signed out everywhere. The next sign-in with the new email is theirs, also from another account than before.`,
      ...(linksEnded > 0 ? [`- ${computers(linksEnded)} of theirs must be linked again.`] : []),
      ...(withKey.length > 0
        ? [`- As before, these people also need their key to sign in: ${namesOf(withKey)}.`]
        : []),
      ...(plan.hadEmailRule && waiting.length > 0
        ? [`- Agents and schedules wait for that sign-in: ${namesOf(waiting)}.`]
        : []),
      ...(waiting.length < corrected.length && plan.from === undefined
        ? ["- Each device that the owner let in through T3 Connect has to be let in again."]
        : []),
    ];
  }
  const isOwn = to !== "z3";
  const withoutEmail = people.filter(({ email }) => email === undefined);
  const shutOut = people.filter(({ isShutOut }) => isShutOut);
  const withKey = people.filter(({ needsKey }) => needsKey);
  return [
    `- Everyone is signed out, and signs in again at ${origin}/join with the email above.`,
    ...(withoutEmail.length > 0
      ? [
          `- Without an email, nobody can sign in as: ${namesOf(withoutEmail)}. Add one with --email, now or later.`,
        ]
      : []),
    ...(linksKept > 0
      ? [`- ${computers(linksKept)} will pause until the person they belong to has signed in.`]
      : []),
    ...(linksEnded > 0 ? [`- ${computers(linksEnded)} must be linked again.`] : []),
    "- Pairing codes, one-time links, guest links and invitations to single threads end for good.",
    isOwn
      ? "- T3 Connect is off while people sign in at a service of your own."
      : "- T3 Connect works again. Each device has to be let in again.",
    ...(withKey.length > 0
      ? [`- These people needed a key as well, and no longer do: ${namesOf(withKey)}.`]
      : []),
    ...(plan.hadEmailRule ? ["- Require a confirmed email is turned off."] : []),
    ...(shutOut.length > 0
      ? [
          `- That setting keeps these people out now. They stay out, and their agents and schedules stay stopped, until they sign in at the new service: ${namesOf(shutOut)}.`,
        ]
      : []),
    "- People, their threads, agents, schedules and accounts stay. So do outside apps you let in.",
  ];
};

/** Options of the start command that belong to the sign-in before. */
const leftoversOf = (to: OwnSignIn | "z3") => [
  "Later starts: check the command or the service settings that start this commons.",
  "- Remove --sign-in, --sign-in-client, --sign-in-lasts, --sign-in-client-secret-file and T3CODE_SIGN_IN_CLIENT_SECRET.",
  ...(to === "z3"
    ? [
        "- --owner no longer sets the owner. Keep it only so that a start in a terminal prints no pairing code.",
      ]
    : [
        "- Remove --owner. It no longer does anything.",
        "- Remove every key from --allow and --allow-file, and name only one address in --public-url.",
      ]),
];

export const describePlan = (plan: SignInPlan, origin: string): string => {
  const { from, to, people } = plan;
  const isChange = to !== undefined || people.some(({ isCorrected }) => isCorrected);
  return [
    `People sign in to this commons ${serviceOf(from)}.`,
    ...(to === undefined ? [] : [`New: ${serviceOf(to)}.`]),
    "",
    to === undefined
      ? "People and their emails:"
      : "Each person is found by this email when they first sign in there:",
    ...listOf(people),
    ...(isChange
      ? [
          "",
          "Check every address. Whoever has it at the sign-in service becomes that person here.",
          'To correct one, add --email "Name=name@example.com". To leave someone out, first remove them in People.',
        ]
      : []),
    ...(isChange && plan.problems.length === 0
      ? ["", "What happens:", ...consequencesOf(plan, origin)]
      : []),
    ...(to === undefined || plan.problems.length > 0 ? [] : ["", ...leftoversOf(to)]),
    ...(to === undefined || to === "z3" || plan.problems.length > 0
      ? []
      : [
          "",
          `The service answers and did not refuse the client. Whether it has the redirect address ${origin}/sign-in, only a first sign-in can show.`,
        ]),
  ]
    .map(printable)
    .join("\n");
};

export const commonsSignInCommand = Command.make("commons-sign-in", {
  ...authLocationFlags,
  to: Flag.String("to").pipe(
    Flag.withDescription(
      "The https:// address of the OpenID Connect service that is to sign people in, or `z3` for Z3's own sign-in.",
    ),
    Flag.optional,
  ),
  client: Flag.String("client").pipe(
    Flag.withDescription(
      "This commons's client ID at that service. Register it there with the redirect address https://<commons>/sign-in.",
    ),
    Flag.optional,
  ),
  lasts: Flag.String("lasts").pipe(
    Flag.withSchema(Schema.Union([Schema.Literal("token"), TtlFromString])),
    Flag.withDescription(
      "How long a device stays signed in there: a length such as `7d` or `365d`, or `token` for as long as the service's ID token says.",
    ),
    Flag.optional,
  ),
  secretFile: Flag.String("client-secret-file").pipe(
    Flag.withDescription("A file with the client secret, for a service that insists on one."),
    Flag.optional,
  ),
  emails: Flag.String("email").pipe(
    Flag.withDescription(
      "Name=name@example.com. Corrects the email someone signs in with and forgets the account they had. Takes the ID that the list shows in place of the name. Repeat it for several people.",
    ),
    Flag.atLeast(0),
  ),
  isConfirmed: Flag.Boolean("confirm").pipe(
    Flag.withDescription("Do it. Without this, the command only says what would happen."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withShortDescription("Show or change who signs people in to this commons."),
  Command.withDescription(
    "Show who signs people in to this commons and the email of each person, or change either. It changes nothing without --confirm, for which the server must be stopped.",
  ),
  Command.withHandler(({ to, client, lasts, secretFile, emails, isConfirmed, ...flags }) =>
    Effect.gen(function* () {
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
        prepareDirectories: false,
      });
      const { plan, isDone } = yield* runChange(config, {
        to: Option.getOrUndefined(to),
        client: Option.getOrUndefined(client),
        lasts: Option.getOrUndefined(lasts),
        secretFile: Option.getOrUndefined(secretFile),
        emails,
        isConfirmed,
      });
      const origin = readPublicOrigin(config.dbPath) ?? "https://<commons>";
      yield* Console.log(describePlan(plan, origin));
      if (plan.problems.length > 0) {
        return yield* new CliError.UserError({
          cause: [...plan.problems.map(printable), "Nothing was changed."].join("\n"),
        });
      }
      if (isDone) {
        return yield* Console.log(
          "\nDone. Start the server again. If you cannot sign in, t3 pair on this machine lets you in, and this command goes back or elsewhere.",
        );
      }
      if (plan.to !== undefined || emails.length > 0) {
        yield* Console.log(
          "\nNothing was changed. To do this, stop the server and run the same command with --confirm.",
        );
      }
    }),
  ),
);
