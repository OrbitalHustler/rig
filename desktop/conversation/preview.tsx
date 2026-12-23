import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../style.css";
import type { Target } from "../dashboard/contract";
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
	const open = useCallback((target: Target) => {
		location.hash = target.id;
	}, []);
	const peer = links[`rig:node/${hash.slice(1)}`];

	const finished =
		count === reply.length || ["long", "all", "commands"].includes(mode ?? "");
	const turns =
		count && initial.length
			? [...initial.slice(0, -1), update(initial[initial.length - 1], count)]
			: loaded;
	if (peer?.kind === "conversation")
		return (
			<div className="read-peer">
				<button type="button" onClick={() => history.back()}>
					← Back
				</button>
				<Conversation
					key={peer.id}
					conversation={peer}
					now={now}
					links={links}
					open={open}
					detail={detail}
					turns={scene(peer.id)}
				/>
			</div>
		);
	return (
		<Conversation
			earlier={more ? earlier : undefined}
			conversation={
				mode === "extras"
					? {
							...guide,
							reason: "Cut off",
							section: "Interrupted",
							watch: "catching up",
						}
					: finished
						? { ...guide, section: "Your turn", reason: "Finished", since: now }
						: guide
			}
			now={now}
			turns={turns}
			links={links}
			open={open}
			detail={detail}
		/>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Preview />);
