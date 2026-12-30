import { useAtomValue } from "@effect/atom-react";
import { PERSONAL_TOOLS_NOTE } from "@t3tools/client-runtime/member-join";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PersonalToolsMatch } from "@t3tools/contracts/personalTools";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { peerLinkEnvironment } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const BY_REPOSITORY = "repository";
const NONE = "none";
const projectValue = (id: ProjectId) => `project:${id}`;

/** Which project of each linked commons a project's own MCP servers also work in. */
export function PersonalToolsSection({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const m = useMessages();
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.personalTools === true,
  );
  const query = useEnvironmentQuery(
    supported ? peerLinkEnvironment.personalTools({ environmentId, input: { projectId } }) : null,
    m,
  );
  if (!query.data || query.data.commons.length === 0) return null;
  return (
    <SettingsSection
      id={`personal-tools-${projectId}`}
      title={gt`In your commons`}
      description={m(PERSONAL_TOOLS_NOTE)}
    >
      {query.data.commons.map((commons) => (
        <CommonsRow
          key={commons.environmentId}
          environmentId={environmentId}
          projectId={projectId}
          commons={commons}
          servers={query.data!.servers.join(", ")}
          onChanged={query.refresh}
        />
      ))}
    </SettingsSection>
  );
}

function CommonsRow({
  environmentId,
  projectId,
  commons,
  servers,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly commons: PersonalToolsMatch;
  readonly servers: string;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const setMatch = useAtomCommand(peerLinkEnvironment.setPersonalToolsMatch);
  const canChange = useAtomValue(
    peerLinkEnvironment.setPersonalToolsMatch.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const matched = commons.projects.find((project) => project.id === commons.linkedProjectId);
  const value = commons.chosen
    ? matched === undefined
      ? NONE
      : projectValue(matched.id)
    : BY_REPOSITORY;
  const labels = new Map([
    [
      BY_REPOSITORY,
      !commons.chosen && matched
        ? gt`Same repository (${{ project: matched.title }})`
        : gt`Same repository`,
    ],
    ...commons.projects.map((project): [string, string] => [
      projectValue(project.id),
      project.title,
    ]),
    [NONE, gt({ context: "a project matched with no project in the commons" })`No project`],
  ]);
  return (
    <SettingsRow
      title={commons.label}
      description={
        !commons.connected
          ? gt`Not connected right now, so these do not work there: ${{ servers }}`
          : matched
            ? gt`In your threads in ${{ project: matched.title }}: ${{ servers }}`
            : commons.chosen
              ? gt`These do not work there: ${{ servers }}`
              : gt`No single project there has the same repository. Pick the one that matches.`
      }
      control={
        <Select
          value={value}
          disabled={busy || !canChange || !commons.connected}
          onValueChange={async (next) => {
            if (next === null) return;
            setBusy(true);
            const linked = commons.projects.find((project) => projectValue(project.id) === next);
            await setMatch({
              environmentId,
              input: {
                projectId,
                environmentId: commons.environmentId,
                ...(next === BY_REPOSITORY ? {} : { linkedProjectId: linked?.id ?? null }),
              },
            });
            setBusy(false);
            onChanged();
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-full sm:w-56"
            aria-label={gt`Matching project in ${{ commons: commons.label }}`}
          >
            <SelectValue>{labels.get(value)}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {[...labels].map(([option, label]) => (
              <SelectItem hideIndicator key={option} value={option}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
