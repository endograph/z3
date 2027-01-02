import { useAtomValue } from "@effect/atom-react";
import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useWorkspaceState } from "../../state/workspace";
import { homeListFilterEnvironments } from "./home-list-filter-menu";
import { useOwn } from "../../state/invitations";

export function useHomeThreadFilters() {
  const projects = useProjects();
  const { environments } = useWorkspaceState();
  const machines = useAtomValue(threadListEnvironmentsAtom, (s) => s.machineByEnvironmentId);
  return { projects, environments: homeListFilterEnvironments(useOwn(environments), machines) };
}
