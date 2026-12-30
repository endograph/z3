import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import {
  EnvironmentPage,
  type EnvironmentPageSearch,
} from "../components/environments/EnvironmentPage";

const SEARCH_MAX = 200;

const readParam = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value.slice(0, SEARCH_MAX) : undefined;

export const Route = createFileRoute("/_chat/environments/$environmentId")({
  validateSearch: (raw: Record<string, unknown>): EnvironmentPageSearch => {
    const q = readParam(raw.q);
    const person = readParam(raw.person);
    return { ...(q === undefined ? {} : { q }), ...(person === undefined ? {} : { person }) };
  },
  component: EnvironmentRoute,
});

function EnvironmentRoute() {
  const environmentId = Route.useParams().environmentId as EnvironmentId;
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <EnvironmentPage
      key={environmentId}
      environmentId={environmentId}
      search={search}
      onSearch={(next) => void navigate({ search: next, replace: true })}
    />
  );
}
