import { createContext, type ReactNode, useContext } from "react";
import type { Target } from "./dashboard/contract";

export const Actions = createContext<
	(target: Target, where: "node" | "header" | "card") => ReactNode
>(() => null);
export function Marks({
	target,
	where = "header",
}: {
	target: Target;
	where?: "node" | "header" | "card";
}) {
	return useContext(Actions)(target, where);
}
