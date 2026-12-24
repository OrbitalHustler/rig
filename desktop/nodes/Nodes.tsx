import { useState } from "react";
import { Badge } from "../dashboard/Badge";
import type { Target } from "../dashboard/contract";
import { attention } from "../dashboard/groups";
import { Tip } from "../dashboard/Tip";
import { Icon } from "../icon";
import { outline } from "../tree";
import type { Node, Person, Nodes as Snapshot } from "./generated";
import "../dashboard/dashboard.css";
import "./nodes.css";

type Open = (target: Target, mode: "open" | "background" | "compose") => void;

function Link({
	target,
	open,
	children,
}: {
	target: Target;
	open: Open;
	children: React.ReactNode;
}) {
	return (
		<a
			href={`#${target.kind}/${encodeURIComponent(target.id)}`}
			onClick={(e) => {
				e.preventDefault();
				open(target, e.ctrlKey || e.metaKey ? "background" : "open");
			}}
			onAuxClick={(e) => {
				if (e.button === 1) {
					e.preventDefault();
					open(target, "background");
				}
			}}
		>
			{children}
		</a>
	);
}

function People({ people, open }: { people: Person[]; open: Open }) {
	const [all, show] = useState(false);
	const shown = all ? people : people.filter((p, i) => i < 4 || attention(p));
	return (
		<div className="node-people">
			{shown.map((p) => (
				<Link
					key={p.id}
					target={{ kind: "conversation", id: p.id, name: p.name }}
					open={open}
				>
					<Badge row={p} />
					<span>{p.name}</span>
					{attention(p) && (
						<small>
							{p.questions
								? `${p.questions} question${p.questions === 1 ? "" : "s"}`
								: ""}
							{p.questions && p.reason === "Needs an answer"
								? null
								: p.questions
									? ` · ${p.reason}`
									: p.reason}
						</small>
					)}
				</Link>
			))}
			{shown.length < people.length && (
				<button type="button" onClick={() => show(true)}>
					{people.length - shown.length} more
				</button>
			)}
		</div>
	);
}

export function Nodes({ snapshot, open }: { snapshot: Snapshot; open: Open }) {
	const [folds, fold] = useState(new Set<string>());
	const { tree, people } = snapshot;
	const { byId, children, walk, ancestors } = outline<string, Node>(
		tree,
		folds,
	);
	const rows = Array.from(walk(), (id) => {
		const node = byId.get(id);
		if (!node) return null;
		const folded = folds.has(id);
		const members = new Set([id, ...(folded ? walk(id, true) : [])]);
		const tasks = Array.from(members).reduce(
			(n, i) => n + (byId.get(i)?.tasks ?? 0),
			0,
		);
		const here = people.filter((p) => p.nodes.some((i) => members.has(i)));
		const target = { kind: "node", id, name: node.name } as const;
		return (
			<li
				key={id}
				data-node={id}
				style={{
					paddingInlineStart:
						Math.min(Array.from(ancestors(id)).length, 10) * 18,
				}}
			>
				{children.has(id) ? (
					<button
						className="fold"
						type="button"
						aria-expanded={!folded}
						aria-label={`${folded ? "Unfold" : "Fold"} ${node.name}`}
						onClick={() => {
							const next = new Set(folds);
							if (folded) next.delete(id);
							else next.add(id);
							fold(next);
						}}
					>
						<Icon name="chevron" />
					</button>
				) : (
					<span />
				)}
				<div>
					<div className="node-title">
						<Link target={target} open={open}>
							{node.name}
						</Link>
						{folded && members.size > 1 && (
							<small>{members.size - 1} inside</small>
						)}
					</div>
					{!!here.length && <People people={here} open={open} />}
				</div>
				<button
					className="node-start"
					type="button"
					aria-label={`New conversation on ${node.name}`}
					onClick={() => open(target, "compose")}
				>
					<Icon name="plus" />
					New conversation
				</button>
				<small>{tasks > 0 && `${tasks} to do`}</small>
			</li>
		);
	});
	const loose = people.filter((p) => !p.nodes.length);
	return (
		<main className="db nodes">
			<h1>Nodes</h1>
			<section aria-label="Nodes">
				<ol>{rows}</ol>
				{!tree.length && <p>No nodes yet</p>}
				{!!loose.length && (
					<>
						<h2>
							Conversations on no node <small>{loose.length}</small>
						</h2>
						<People people={loose} open={open} />
					</>
				)}
			</section>
			<Tip />
		</main>
	);
}
