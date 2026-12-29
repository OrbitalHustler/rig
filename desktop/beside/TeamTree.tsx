import type { ReactNode } from "react";
import type { Line } from "../dashboard/groups";
import { revealTab, withinPanel } from "../reveal";
import "./team-tree.css";

const revealMember = (el: HTMLDivElement | null) => revealTab(el, withinPanel);

export function TeamTree<T extends Line>({
	lines,
	active,
	children,
}: {
	lines: T[];
	active?: string;
	children: (line: T) => ReactNode;
}) {
	return (
		<fieldset className="side-tree" aria-label="Team" data-active={!!active}>
			{lines.map((line) => (
				<div
					key={line.row.id}
					ref={line.row.id === active ? revealMember : null}
					className={line.depth ? "side-worker" : undefined}
					aria-current={line.row.id === active}
					style={{ marginInlineStart: Math.min(line.depth, 5) * 12 }}
				>
					{children(line)}
				</div>
			))}
		</fieldset>
	);
}
