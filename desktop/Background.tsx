import { useEffect, useId, useRef, useState } from "react";
import type { Turn } from "./conversation/generated";
import { Icon } from "./icon";
import type { Provider } from "./workspace";
import "./background.css";

type Job = { item: string; process: string; command: string };
type Inventory = { thread: string; rows: Job[] };
type Detail = { turn: string; output: string | null; started: number | null };
export interface BackgroundTalk {
	(
		id: string,
		request: { kind: "background" },
	): Promise<Inventory | null | undefined>;
	(
		id: string,
		request: { kind: "backgroundOutput"; item: string; turn: string | null },
	): Promise<Detail | null | undefined>;
	(
		id: string,
		request: {
			kind: "stopBackground";
			thread: string;
			item: string;
			process: string;
		},
	): Promise<boolean | undefined>;
}

export function Background({
	id,
	turns,
	jump,
	available,
	provider,
}: {
	id: string;
	turns?: Turn[];
	jump: (turn: string, item: string) => void;
	available: boolean;
	provider: Provider;
}) {
	const panelId = useId();
	const panel = useRef<HTMLDivElement>(null);
	const [open, show] = useState(false);
	const [inventory, set] = useState<Inventory | null>();
	const [expanded, expand] = useState("");
	const [busy, stop] = useState(false);
	const [error, report] = useState(false);
	const enabled = available && provider === "codex";
	useEffect(() => {
		if (!enabled || busy) {
			set(null);
			return;
		}
		let pending = false;
		let done = false;
		let timer: ReturnType<typeof setTimeout>;
		async function poll() {
			if (document.hidden || pending) return;
			pending = true;
			const result = await window.pages
				.talk(id, { kind: "background" })
				.catch(() => null);
			if (done) return;
			pending = false;
			set(Array.isArray(result?.rows) ? result : null);
			timer = setTimeout(poll, open ? 2000 : 8000);
		}
		function refresh() {
			clearTimeout(timer);
			if (!document.hidden) void poll();
		}
		void poll();
		document.addEventListener("visibilitychange", refresh);
		return () => {
			done = true;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [enabled, id, open, busy]);
	const current = enabled ? inventory : null;
	const count = current?.rows.length;
	const label =
		count == null
			? "Processes unavailable"
			: `${count} background process${count === 1 ? "" : "es"}`;
	async function cancel(thread: string, { item, process }: Job) {
		stop(true);
		const ok = await window.pages
			.talk(id, { kind: "stopBackground", thread, item, process })
			.catch(() => false);
		report(!ok);
		stop(false);
	}
	return (
		<div className="background-jobs" data-quiet={!busy && !count}>
			<button
				type="button"
				popoverTarget={panelId}
				aria-label={label}
				title={label}
				aria-expanded={open}
			>
				<svg aria-hidden="true" viewBox="0 0 24 24">
					<path d="m7 6-6 6 6 6m10-12 6 6-6 6M14 4l-4 16" />
				</svg>
				<span
					data-short={
						busy ? "Stopping…" : count == null ? "Unknown" : `${count} running`
					}
				>
					{busy ? "Stopping…" : label}
				</span>
				<Icon name="chevron" />
			</button>
			<div
				className="background-panel"
				ref={panel}
				id={panelId}
				popover="auto"
				onToggle={(e) => {
					show(e.newState === "open");
					if (e.newState === "closed") {
						expand("");
						report(false);
					}
				}}
			>
				<div>
					Background processes
					<button type="button" onClick={() => panel.current?.hidePopover()}>
						Close
					</button>
				</div>
				{error && (
					<small role="alert">Could not confirm the process stopped.</small>
				)}
				{current ? (
					current.rows.map((job) => {
						const key = JSON.stringify([current.thread, job.item, job.process]);
						const active = expanded === key;
						const turn = turns?.find((t) =>
							t.items.some((i) => i.id === job.item),
						);

						return (
							<section key={key}>
								<button
									type="button"
									aria-expanded={active}
									title={job.command}
									onClick={() => expand(active ? "" : key)}
								>
									<i />
									<span>{job.command}</span>

									<Icon name="chevron" />
								</button>
								{active && (
									<Output
										id={id}
										turn={turn?.id ?? null}
										job={job}
										jump={(t) => {
											panel.current?.hidePopover();
											jump(t, job.item);
										}}
										cancel={() => cancel(current.thread, job)}
									/>
								)}
							</section>
						);
					})
				) : (
					<small>
						{busy
							? "Stopping process…"
							: provider === "claude"
								? "Claude does not report individual background processes to Rig."
								: "Process status unavailable."}
					</small>
				)}
				{count === 0 && <small>No background processes running.</small>}
				{!!count && (
					<small>Stopping a reply may leave processes running.</small>
				)}
			</div>
		</div>
	);
}

function Output({
	id,
	job,
	turn,
	jump,
	cancel,
}: {
	id: string;
	job: Job;
	turn: string | null;
	jump: (turn: string) => void;
	cancel: () => void;
}) {
	const [detail, set] = useState<Detail | null>();
	const item = job.item;
	useEffect(() => {
		let done = false;
		let timer: ReturnType<typeof setTimeout>;
		async function read(source: string | null) {
			const data = await window.pages
				.talk(id, { kind: "backgroundOutput", item, turn: source })
				.catch(() => null);
			if (done) return;
			set(data ?? null);
			if (data?.turn) timer = setTimeout(() => read(data.turn), 3000);
		}
		void read(turn);
		return () => {
			done = true;
			clearTimeout(timer);
		};
	}, [id, item, turn]);
	const target = detail?.turn ?? turn;
	return (
		<div className="background-output">
			<code>$ {job.command}</code>
			{detail?.started && detail.started <= Date.now() ? (
				<small>Started {elapsed(detail.started)} ago</small>
			) : null}
			<pre>
				{detail === undefined
					? "Loading output…"
					: detail?.output || "No saved output available."}
			</pre>
			<div>
				<button
					type="button"
					disabled={!target}
					onClick={() => target && jump(target)}
				>
					Show in chat
				</button>
				<button type="button" onClick={cancel}>
					Stop process
				</button>
			</div>
		</div>
	);
}

function elapsed(at: number) {
	const seconds = Math.floor((Date.now() - at) / 1000);
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
