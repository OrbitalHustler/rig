import type { ReactNode } from "react";
import { Badge } from "./dashboard/Badge";
import type { Snapshot, Target } from "./dashboard/contract";
import { Icon } from "./icon";
import "./reference.css";

// The surrounding link, button or checkbox owns the action.
export function Reference(
	props:
		| { target: Target; children?: ReactNode; state?: Snapshot["rows"][number] }
		| { node: { id: number; title: string } }
		| {
				chat: {
					name?: string | null;
					number: number | null;
					key?: string;
					agent?: "codex" | "claude";
				};
				state?: Snapshot["rows"][number];
		  },
) {
	if ("target" in props) {
		const { target, state, children } = props;
		return (
			<span className="reference">
				{target.kind === "node" ? (
					<Icon name="page" />
				) : (
					<Badge row={state ?? { id: target.id, agent: "codex" }} />
				)}
				<bdi>{children ?? target.name}</bdi>
			</span>
		);
	}
	if ("node" in props) {
		const { id, title } = props.node;
		return (
			<span className="reference">
				<Icon name="page" />
				<bdi>{title}</bdi> <small>#{id}</small>
			</span>
		);
	}
	const { name, number, key, agent = "codex" } = props.chat;
	return (
		<span className="reference">
			<Badge row={props.state ?? { id: String(number ?? key), agent }} />
			<bdi>
				{name ||
					(number !== null
						? `#${number}`
						: agent === "codex"
							? "Codex"
							: "Claude")}
			</bdi>
			{name && number !== null && !name.endsWith(` #${number}`) && (
				<>
					{" "}
					<small>#{number}</small>
				</>
			)}
		</span>
	);
}
