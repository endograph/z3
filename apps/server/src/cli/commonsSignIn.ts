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
import { isClosed, type SignInService, type SignInSetting } from "../multiplayer/signInRecords.ts";
import { authLocationFlags, resolveCliAuthConfig, TtlFromString } from "./config.ts";

const serviceOf = (service: SignInService | undefined, { z3 }: SignInPlan) =>
  service === undefined
    ? "Nobody signs in to this commons with an email"
    : service.issuer === z3
      ? "People sign in with their email at Z3's service"
      : `People sign in with their email at ${service.issuer}, as the client ${
          service.clientId ?? "named like this commons's own address"
        }`;
const modeOf = (isOnlyWay: boolean) =>
  isOnlyWay ? "That is the only way in." : "Links and keys let people in too.";
const lengthOf = ({ lasts }: SignInSetting) =>
  lasts === undefined
    ? ""
    : ` Each device signs in again after ${
        lasts === "token" ? "as long as its ID token lasts" : Duration.format(lasts)
      }.`;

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
  const { people, to, wasClosed, linksKept, linksEnded } = plan;
  const corrected = people.filter(({ isCorrected }) => isCorrected);
  const withKey = people.filter(({ needsKey }) => needsKey);
  const shutOut = people.filter(({ isShutOut, email }) => isShutOut && email !== undefined);
  const rule = plan.hadEmailRule
    ? [
        "- Require a confirmed email no longer exists and ends. Once in, people stay in without an email being asked about again.",
        ...(shutOut.length > 0
          ? [
              `- It keeps these people out now. They stay out, and their agents and schedules stay stopped, until they sign in with the email above: ${namesOf(shutOut)}.`,
            ]
          : []),
      ]
    : [];
  if (to === undefined) {
    const keyed = corrected.filter(({ needsKey }) => needsKey);
    return [
      `- ${namesOf(corrected)}: signed out everywhere. The next sign-in with the new email is theirs, also from another account than before.`,
      ...(linksEnded > 0 ? [`- ${computers(linksEnded)} of theirs must be linked again.`] : []),
      ...(keyed.length > 0
        ? [`- As before, these people also need their key to sign in: ${namesOf(keyed)}.`]
        : []),
      ...(corrected.some(({ id }) => id === OWNER_MEMBER_ID) && !wasClosed
        ? ["- Each device that the owner let in through T3 Connect has to be let in again."]
        : []),
      ...rule,
    ];
  }
  const withoutEmail = people.filter(({ email }) => email === undefined);
  const isOnlyWay = isClosed(to);
  return [
    ...(isOnlyWay === wasClosed
      ? []
      : isOnlyWay
        ? [
            "- This closes the commons: nobody gets in without signing in, and each device does so for itself. Join links only lead to the sign-in. Keys alone, one-time links, adding a device from a signed-in one, guest links, invitations to single threads and T3 Connect are off.",
          ]
        : [
            "- This opens the commons: one-time links, keys, guest links, invitations to single threads, adding a device from a signed-in one and T3 Connect let people in again. Someone taken off the list of the sign-in service stays in until you remove them in People.",
          ]),
    `- Everyone is signed out, and signs in again at ${origin}/join with the email above.`,
    ...(withoutEmail.length > 0
      ? [
          isOnlyWay
            ? `- Without an email, nobody can sign in as: ${namesOf(withoutEmail)}. Add one with --email, now or later.`
            : `- These people have no email. Add one with --email, or give each a new link in People: ${namesOf(withoutEmail)}. For the owner, t3 pair on this machine makes one. A key that one of them already has lets them in by itself, so first remove whoever has left.`,
        ]
      : []),
    ...(withKey.length > 0
      ? [`- As before, these people also need their key to sign in: ${namesOf(withKey)}.`]
      : []),
    ...(linksKept > 0
      ? [`- ${computers(linksKept)} will pause until the person they belong to has signed in.`]
      : []),
    ...(linksEnded > 0 ? [`- ${computers(linksEnded)} must be linked again.`] : []),
    "- Pairing codes, one-time links, guest links and invitations to single threads that exist now end for good. So do devices let in through T3 Connect.",
    ...rule,
    "- People, their threads, agents, schedules and accounts stay. So do outside apps you let in.",
  ];
};

/** Options of the start command that belong to the sign-in before. */
const leftoversOf = (to: SignInSetting) => [
  "Later starts: check the command or the service settings that start this commons.",
  "- Remove --sign-in, --sign-in-client, --sign-in-lasts, --sign-in-with-links, --sign-in-client-secret-file and T3CODE_SIGN_IN_CLIENT_SECRET. The commons remembers all of it.",
  "- --owner no longer sets the owner. Keep it only so that a start in a terminal prints no pairing code.",
  ...(isClosed(to)
    ? ["- Everyone in --allow and --allow-file needs an email, and --public-url an https address."]
    : []),
];

export const describePlan = (plan: SignInPlan, origin: string, warning?: string): string => {
  const { from, to, people } = plan;
  const isChange = to !== undefined || people.some(({ isCorrected }) => isCorrected);
  const isReady = isChange && plan.problems.length === 0;
  return [
    `${serviceOf(from, plan)}. ${modeOf(plan.wasClosed)}`,
    ...(to === undefined
      ? []
      : [`New: ${serviceOf(to, plan)}. ${modeOf(isClosed(to))}${lengthOf(to)}`]),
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
    ...(isReady ? ["", "What happens:", ...consequencesOf(plan, origin)] : []),
    ...(to !== undefined && isReady
      ? [
          "",
          ...leftoversOf(to),
          "",
          warning === undefined
            ? `The service answers and did not refuse the client. Whether it has the redirect address ${origin}/sign-in, only a first sign-in can show.`
            : `For now nobody can sign in with an email: ${warning} Links and keys work without it.`,
        ]
      : []),
  ]
    .map(printable)
    .join("\n");
};

export const commonsSignInCommand = Command.make("commons-sign-in", {
  ...authLocationFlags,
  to: Flag.String("to").pipe(
    Flag.withDescription(
      "Who is to check people's emails: `z3`, or the https:// address of another OpenID Connect service. Without this, the one that does now.",
    ),
    Flag.optional,
  ),
  client: Flag.String("client").pipe(
    Flag.withDescription(
      "The commons's client ID at that service. Register it there with the redirect address https://<commons>/sign-in. Without this, the client ID is the commons's own https:// address.",
    ),
    Flag.optional,
  ),
  lasts: Flag.String("lasts").pipe(
    Flag.withSchema(Schema.Union([Schema.Literal("token"), TtlFromString])),
    Flag.withDescription(
      "Make signing in with an email the only way in, and let each device sign in again after this long: a length such as `7d` or `365d`, or `token` for as long as the service's ID token says.",
    ),
    Flag.optional,
  ),
  withLinks: Flag.Boolean("with-links").pipe(
    Flag.withDescription("Let links and keys bring people in too. The opposite of --lasts."),
    Flag.withDefault(false),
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
  Command.withShortDescription("Show or change how people sign in to this commons."),
  Command.withDescription(
    "Show who signs people in to this commons, whether that is the only way in, and the email of each person, or change any of it. It changes nothing without --confirm, for which the server must be stopped.",
  ),
  Command.withHandler(
    ({ to, client, lasts, withLinks, secretFile, emails, isConfirmed, ...flags }) =>
      Effect.gen(function* () {
        const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
          quietLogs: true,
          prepareDirectories: false,
        });
        const { plan, warning, isDone } = yield* runChange(config, {
          to: Option.getOrUndefined(to),
          client: Option.getOrUndefined(client),
          lasts: Option.getOrUndefined(lasts),
          withLinks,
          secretFile: Option.getOrUndefined(secretFile),
          emails,
          isConfirmed,
        });
        const origin = readPublicOrigin(config.dbPath) ?? "https://<commons>";
        yield* Console.log(describePlan(plan, origin, warning));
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
