import { createFileRoute } from "@tanstack/react-router";

import { JoinPage } from "../components/multiplayer/JoinPage";

export const Route = createFileRoute("/join")({
  component: JoinPage,
});
