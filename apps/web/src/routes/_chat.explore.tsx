import { createFileRoute } from "@tanstack/react-router";
import { ExplorePage } from "../components/environments/ExplorePage";
export const Route = createFileRoute("/_chat/explore")({ component: ExplorePage });
