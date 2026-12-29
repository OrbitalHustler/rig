import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { TeamPreview } from "../beside/example";
import type { Part, Turn } from "./generated";
import recording from "./private.json";
import "../style.css";
import type { Target } from "../dashboard/contract";
import { useExample } from "../writing/example";
import { Conversation } from "./Conversation";
import {
	detail,
	guide,
	historyPage,
	links,
	now,
	reply,
	scene,
	update,
} from "./examples";

const mode = new URLSearchParams(location.search).get("scene");
const initial = mode === "long" ? historyPage(2000) : scene(mode);

const open = (target: Target) => {
	location.hash = target.id;
};
const shared = { now, links, open, detail };
function Write({ mode }: { mode: string }) {
	return <Conversation {...shared} {...useExample(mode)} />;
}
function Recorded() {
	const turns = recording.turns as Turn[];
	const end = turns.at(-1);
	const at = Math.floor((end?.items.at(-1)?.atMs ?? 0) / 1000);
	return (
		<Conversation
			turns={turns}
			now={at}
			links={{}}
			open={open}
			conversation={{
				...guide,
				id: "pier",
				name: "North pier",
				since: at,
				turn: end?.id ?? null,
				activity: "Finished",
				section: "Your turn",
				reason: "Finished",
			}}
			detail={async (turn, item) =>
				(recording.details.find((x) => x.turn === turn && x.item === item)
					?.parts as Part[]) ?? []
			}
		/>
	);
}
function Preview() {
	const [loaded, setLoaded] = useState(initial);
	const more = mode === "long" && loaded.length < 2000;
	function earlier() {
		setLoaded((old) => [...historyPage(2000 - old.length), ...old]);
	}
	const [hash, setHash] = useState(location.hash);
	const [count, setCount] = useState(mode === null ? 1 : 0);
	useEffect(() => {
		function change() {
			setHash(location.hash);
			if (mode === "sample" && location.hash === "#write")
				setCount((n) => Math.max(1, n));
			if (mode === "sample" && location.hash === "#finish")
				setCount(reply.length);
		}
		change();
		window.addEventListener("hashchange", change);
		return () => window.removeEventListener("hashchange", change);
	}, []);
	useEffect(() => {
		if (!count || count >= reply.length) return;
		const timer = setTimeout(
			() => setCount((n) => Math.min(n + 2, reply.length)),
			130,
		);
		return () => clearTimeout(timer);
	}, [count]);
	const peer = links[`rig:node/${hash.slice(1)}`];

	const finished =
		count === reply.length || ["long", "all", "commands"].includes(mode ?? "");
	const turns =
		count && initial.length
			? [...initial.slice(0, -1), update(initial[initial.length - 1], count)]
			: loaded;
	return (
		<>
			<div style={{ visibility: peer ? "hidden" : "visible" }}>
				{mode &&
				[
					"write",
					"questions",
					"native",
					"withdrawn",
					"cut",
					"permission",
					"controls",
					"refused",
					"uncertain",
				].includes(mode) ? (
					<Write mode={mode} />
				) : (
					<Conversation
						earlier={more ? earlier : undefined}
						conversation={
							mode === "extras"
								? {
										...guide,
										activity: "Interrupted",
										reason: "Cut off",
										section: "Interrupted",
										watch: "catching up",
									}
								: finished
									? {
											...guide,
											section: "Your turn",
											activity: "Finished",
											reason: "Finished",
											since: now,
										}
									: guide
						}
						turns={turns}
						{...shared}
					/>
				)}
			</div>
			{peer?.kind === "conversation" && (
				<div className="read-peer" style={{ position: "fixed", inset: 0 }}>
					<button type="button" onClick={() => history.back()}>
						← Back
					</button>
					<Conversation
						key={peer.id}
						conversation={peer}
						{...shared}
						turns={scene(peer.id)}
					/>
				</div>
			)}
		</>
	);
}
const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		mode === "private" ? (
			<Recorded />
		) : mode === "team" || mode === "node" || mode === "files" ? (
			<TeamPreview inside={mode !== "team"} files={mode === "files"} />
		) : (
			<Preview />
		),
	);
