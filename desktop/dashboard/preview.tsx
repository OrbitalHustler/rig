import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../style.css";
import type { DashboardProps, Target } from "./contract";
import { Dashboard } from "./Dashboard";
import { completed, examples, now, restored } from "./examples";

const initial = examples(new URLSearchParams(location.search).get("scene"));
function Preview() {
	const [rows, setRows] = useState(initial);
	useEffect(() => {
		function update() {
			if (location.hash !== "#update") return;
			setRows((rows) =>
				rows.map((r) =>
					r.id === "quick"
						? {
								...r,
								line: {
									kind: "reply",
									text: "The resize fix is ready. All tests passed. Details follow.",
								},
							}
						: r,
				),
			);
		}
		window.addEventListener("hashchange", update);
		return () => window.removeEventListener("hashchange", update);
	}, []);
	const [target, setTarget] = useState<Target>();
	const detail = useRef<HTMLDialogElement>(null);
	const act: DashboardProps["act"] = (id, turn, action) => {
		setRows((current) =>
			current.map((r) => {
				if (r.id !== id || r.turn !== turn || r.action !== action) return r;
				if (action === "Done") return completed(r);
				const original = initial.find((x) => x.id === id);
				return original?.action === "Undo"
					? restored(original)
					: (original ?? r);
			}),
		);
	};
	const subject =
		target?.kind === "conversation"
			? rows.find((r) => r.id === target.id)
			: undefined;
	return (
		<>
			<Dashboard
				rows={rows}
				now={now}
				act={act}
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
