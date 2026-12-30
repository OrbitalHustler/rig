import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../style.css";
import type { Conversation, DashboardProps, Target } from "./contract";
import { Dashboard } from "./Dashboard";
import { completed, example, now, restored } from "./examples";

const mode = new URLSearchParams(location.search).get("scene");
const initial = example(mode);
function Preview() {
	const [rows, setRows] = useState(initial.rows);
	// Stand in for the committed rows. The stale scene delays the refresh.
	const saved = useRef(
		mode === "stale"
			? initial.rows.map((r) => ({
					...r,
					history: "3",
					activity: "Finished" as const,
					reason: "Finished" as const,
					line: { kind: "reply" as const, text: "The shelves fit." },
					section: "Your turn" as const,
				}))
			: initial.rows,
	);
	useEffect(() => {
		function update() {
			if (location.hash !== "#update") return;
			saved.current = saved.current.map((r) =>
				r.id === "quick"
					? {
							...r,
							history: String(Number(r.history) + 1),
							line: {
								kind: "reply",
								text: "The resize fix is ready. All tests passed. Details follow.",
							},
						}
					: r,
			);
			setRows(saved.current);
		}
		window.addEventListener("hashchange", update);
		return () => window.removeEventListener("hashchange", update);
	}, []);
	const [target, setTarget] = useState<Target>();
	const detail = useRef<HTMLDialogElement>(null);
	const previous = useRef(new Map<string, Conversation>());
	const act: DashboardProps["act"] = async ({ id, turn, history, action }) => {
		const row = saved.current.find((r) => r.id === id);
		if (
			!row ||
			row.turn !== turn ||
			row.history !== history ||
			row.action !== action
		) {
			setRows(saved.current);
			return "stale";
		}
		if (mode === "write-error") return "failed";
		if (action === "Done") previous.current.set(id, row);
		const next =
			action === "Done"
				? completed(row)
				: (previous.current.get(id) ?? restored(row));
		saved.current = saved.current.map((r) =>
			r === row
				? { ...next, line: row.line, history: String(Number(history) + 1) }
				: r,
		);
		setRows(saved.current);
		return mode === "lost-reply" ? "unknown" : "applied";
	};
	const subject =
		target?.kind === "conversation"
			? rows.find((r) => r.id === target.id)
			: undefined;
	return (
		<>
			<Dashboard
				snapshot={mode === "opening" ? null : { ...initial, rows }}
				connected={mode !== "disconnected"}
				now={now}
				act={act}
				space={mode === "partial-resume" ? "Rig development" : undefined}
				resume={async ({ id, turn, history }) => {
					if (mode === "partial-resume" && id === "2")
						throw new Error("Disconnected");
					const current = saved.current.find((r) => r.id === id);
					if (current?.turn !== turn || current.history !== history) {
						setRows(saved.current);
						return "Conversation changed.";
					}
					saved.current = saved.current.map((r) =>
						r === current
							? {
									...r,
									activity: "Working",
									section: "Working",
									reason: "Working",
									action: null,
								}
							: r,
					);
					setRows(saved.current);
				}}
				open={(t) => {
					setTarget(t);
					detail.current?.showModal();
				}}
			/>
			<dialog ref={detail} aria-label={target?.name} className="db-detail">
				<small>{target?.kind === "node" ? "Node" : "Conversation"}</small>
				<h2>{target?.name}</h2>
				{subject ? (
					<>
						<p>{subject.reason}</p>
						<p>{subject.line?.text}</p>
					</>
				) : target?.kind === "conversation" ? (
					<p>
						{initial.terminal.some((t) => t.id === target.id)
							? "Read saved history in Rig"
							: "Not checked"}
					</p>
				) : (
					rows
						.filter((r) =>
							r.nodes.some((p) => p.some((n) => n.id === target?.id)),
						)
						.map((r) => <p key={r.id}>{r.name}</p>)
				)}
				<form method="dialog">
					<button type="submit">Close</button>
				</form>
			</dialog>
		</>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Preview />);
