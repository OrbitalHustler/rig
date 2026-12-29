import { type ReactNode, useState } from "react";
import { type Line, teamView } from "../dashboard/groups";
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
	const [history, show] = useState<string>();
	const root = lines[0].row.id;
	const all = history === root;
	const { current } = teamView(lines, all ? undefined : active);
	const visible = new Set(current);
	const finished = lines.filter((line) => !visible.has(line));
	const member = (line: T) => (
		<div
			key={line.row.id}
			ref={line.row.id === active ? revealMember : null}
			className={line.depth ? "side-worker" : undefined}
			aria-current={line.row.id === active}
			style={{ marginInlineStart: Math.min(line.depth, 5) * 12 }}
		>
			{children(line)}
		</div>
	);
	return (
		<fieldset className="side-tree" aria-label="Team" data-active={!!active}>
			{current.map(member)}
			{finished.length > 0 && (
				<button
					className="team-history"
					type="button"
					aria-expanded={all}
					onClick={() => show(all ? undefined : root)}
				>
					{all ? "⌄" : "›"} Finished · {finished.length}
				</button>
			)}
			{all && finished.map(member)}
		</fieldset>
	);
}
