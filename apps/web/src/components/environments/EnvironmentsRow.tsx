import { useNavigate, useParams } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { ChevronsUpDownIcon, ServerIcon, UsersIcon } from "lucide-react";

import { useEnvironmentAvailabilities } from "~/state/environmentConversations";
import { useEnvironmentMachines, useEnvironments } from "~/state/environments";
import { useSharedEnvironmentIds } from "~/state/multiplayer";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";
import { environmentAvailabilityLabel, EnvironmentStatus } from "./EnvironmentStatus";

/** Opens an environment's page, where every conversation of it is, joined or not. */
export function EnvironmentsRow() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { environments } = useEnvironments();
  const machines = useEnvironmentMachines();
  const availabilities = useEnvironmentAvailabilities();
  const shared = useSharedEnvironmentIds();
  const params = useParams({ strict: false });
  const shownId = "threadId" in params ? undefined : params.environmentId;
  const listed = environments.flatMap((environment) => {
    const availability = availabilities.get(environment.environmentId);
    return availability === undefined ? [] : [{ ...environment, availability }];
  });
  if (listed.length === 0 || (listed.length === 1 && shared.size === 0)) return null;

  const count = (availability: (typeof listed)[number]["availability"]) =>
    listed.filter((environment) => environment.availability === availability).length;
  const offline = count("offline");
  const trouble =
    offline > 0
      ? gt`${{ count: offline }} offline`
      : count("connecting") > 0
        ? environmentAvailabilityLabel(gt, "connecting")
        : count("syncing") > 0
          ? environmentAvailabilityLabel(gt, "syncing")
          : null;

  return (
    <Menu>
      <MenuTrigger render={<SidebarMenuButton type="button" data-testid="environments-row" />}>
        <ServerIcon aria-hidden />
        <span className="min-w-0 truncate">
          {gt`${plural(
            { count: listed.length },
            {
              one: part`${{ count: listed.length }} environment`,
              other: part`${{ count: listed.length }} environments`,
            },
          )}`}
        </span>
        <span className="ml-auto flex min-w-0 items-center gap-1 text-xs font-normal">
          {trouble === null ? (
            <ChevronsUpDownIcon aria-hidden className="size-3.5 shrink-0 opacity-60" />
          ) : (
            <span role="status" className="truncate">
              {trouble}
            </span>
          )}
        </span>
      </MenuTrigger>
      <MenuPopup align="start" className="w-(--anchor-width) min-w-56">
        <MenuGroup>
          <MenuGroupLabel>
            <T>Open an environment</T>
          </MenuGroupLabel>
          {listed.map(({ availability, environmentId, label }) => (
            <MenuItem
              key={environmentId}
              aria-current={environmentId === shownId ? "page" : undefined}
              onClick={() => {
                if (isMobile) setOpenMobile(false);
                void navigate({
                  to: "/environments/$environmentId",
                  params: { environmentId },
                });
              }}
            >
              <EnvironmentMachineIcon aria-hidden kind={machines.get(environmentId) ?? "server"} />
              <span dir="auto" className="min-w-0 truncate">
                {label}
              </span>
              {shared.has(environmentId) ? (
                <>
                  <UsersIcon aria-hidden className="size-3.5" />
                  <span className="sr-only">
                    <T context="this environment is used by several people">Shared</T>
                  </span>
                </>
              ) : null}
              <span className="ml-auto flex">
                <EnvironmentStatus availability={availability} />
              </span>
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
