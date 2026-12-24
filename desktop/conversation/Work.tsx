import { useLayoutEffect, useRef, useState } from "react";
import { Open } from "../dashboard/TeamCard";
import { Icon } from "../icon";
import type { Item, Part, ReaderProps, Step } from "./contract";
import { Attachment } from "./Message";

type Action = Item & Step;
type Access = Pick<ReaderProps, "detail" | "open">;
const labels = {
	read: ["Read", "file"],
	command: ["Ran", "command"],
	change: ["Changed", "file"],
	search: ["Made", "search", "searches"],
	tool: ["Called", "tool"],
	thinking: ["Reviewed", "summary", "summaries"],
	other: ["Took", "step"],
};
function summary(steps: Action[]) {
	const current = steps.findLast((s) => s.state === "running");
	if (current) return `Running ${current.label}`;
	const counts = new Map<Step["action"], number>();
	for (const step of steps)
		counts.set(step.action, (counts.get(step.action) ?? 0) + 1);
	return Array.from(counts, ([kind, n], i) => {
		const [verb, noun, plural = `${noun}s`] = labels[kind];
		return `${i ? verb.toLowerCase() : verb} ${n} ${n === 1 ? noun : plural}`;
	}).join(", ");
}
function grouped(steps: Action[]) {
	const rows: Action[][] = [];
	for (const step of steps) {
		const last = rows.at(-1);
		if (step.action === "read" && last?.[0].action === "read") last.push(step);
		else rows.push([step]);
	}
	return rows;
}
function Output({
	turn,
	step,
	detail,
	open,
}: { turn: string; step: Action } & Access) {
	const [parts, setParts] = useState<Part[]>();
	const [all, setAll] = useState(false);
	const box = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		let current = true;
		detail(turn, step.id).then(
			(data) => {
				if (current) setParts(data);
			},
			() => {
				if (current) setParts([]);
			},
		);
		return () => {
			current = false;
		};
	}, [detail, step.id, turn]);
	useLayoutEffect(() => {
		const el = box.current;
		if (el && parts) el.scrollTop = el.scrollHeight;
	}, [parts]);
	const lines =
		parts?.flatMap((p) => (p.kind === "text" ? p.text.split("\n") : [])) ?? [];
	return (
		<div className="work-scroll" ref={box}>
			{step.peer && (
				<Open
					target={{
						kind: "conversation",
						id: step.peer.id,
						name: step.peer.name,
					}}
					open={open}
				/>
			)}
			{!parts ? (
				"Loading…"
			) : !parts.length ? (
				"Output unavailable"
			) : (
				<>
					{!all && lines.length > 40 && (
						<button type="button" onClick={() => setAll(true)}>
							{lines.length - 40} earlier lines
						</button>
					)}
					<pre>{(all ? lines : lines.slice(-40)).join("\n")}</pre>
					{Array.from(
						parts.entries(),
						([i, p]) => p.kind === "image" && <Attachment key={i} part={p} />,
					)}
				</>
			)}
		</div>
	);
}

export function Work({
	earlier,
	later,
	initial,
	syncPosition,
	steps,
	turn,
	detail,
	open,
}: {
	earlier?: () => void;
	later?: () => void;
	initial?: { id: string; offset: number };
	steps: Action[];
	turn: string;
	syncPosition: () => void;
} & Access) {
	const [expanded, setExpanded] = useState<boolean | undefined>(
		initial ? true : undefined,
	);
	const [filter, setFilter] = useState("All");
	const [selected, setSelected] = useState<string>();
	const picked = useRef<string>(undefined);
	const panel = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const restore = useRef(0);
	const saved = useRef(initial);
	const declined = steps.filter((s) => s.state === "declined").length;
	const failed = steps.filter((s) => s.state === "failed");
	const filters = new Map([
		["All", steps],
		["Commands", steps.filter((s) => s.action === "command")],
		["Changes", steps.filter((s) => s.action === "change")],
		["Failed", failed],
	]);
	for (const [name, items] of filters) {
		if (name !== "All" && (!items.length || items.length === steps.length))
			filters.delete(name);
	}
	const matches = filters.get(filter);
	const visible = matches ?? steps;
	const index = visible.findIndex((s) => s.id === selected);
	const active = visible[index];
	useLayoutEffect(() => {
		if (expanded === undefined || saved.current) return;
		panel.current?.scrollIntoView({ block: "nearest" });
		syncPosition();
	}, [expanded, syncPosition]);
	useLayoutEffect(() => {
		if (!expanded) return;
		if (
			selected !== undefined &&
			!panel.current?.contains(document.activeElement)
		)
			panel.current?.querySelector("button")?.focus({ preventScroll: true });
		else if (list.current) {
			list.current.scrollTop = restore.current;
			if (saved.current) {
				const row = list.current.querySelector<HTMLElement>(
					`[data-step="${CSS.escape(saved.current.id)}"]`,
				);
				if (row)
					list.current.scrollTop +=
						row.getBoundingClientRect().top -
						list.current.getBoundingClientRect().top -
						saved.current.offset;
				restore.current = list.current.scrollTop;
				saved.current = undefined;
			}
			list.current
				.querySelector<HTMLButtonElement>('[data-picked="true"]')
				?.focus({ preventScroll: true });
		}
	}, [expanded, selected]);
	return (
		<div className="read-work">
			<button
				type="button"
				className="work-toggle"
				aria-expanded={!!expanded}
				data-running={steps.some((s) => s.state === "running")}
				onClick={() => setExpanded(!expanded)}
			>
				<Icon name="chevron" />
				<span className="work-label">{summary(steps)}</span>
				{declined > 0 && <span>{declined} declined</span>}
				{failed.length > 0 && <strong>{failed.length} failed</strong>}
			</button>
			{expanded && (
				<div className="work-panel" ref={panel}>
					{active ? (
						<>
							<div className="work-tools">
								<button
									type="button"
									onClick={() => {
										setSelected(undefined);
									}}
								>
									All steps
								</button>
								<code data-tip={active.label} className="work-label">
									{active.label}
								</code>
								{active.exitCode != null && <span>Exit {active.exitCode}</span>}
								<button
									type="button"
									aria-label="Previous step"
									disabled={!index}
									onClick={() => setSelected(visible[index - 1].id)}
								>
									↑
								</button>
								<button
									type="button"
									aria-label="Next step"
									disabled={index === visible.length - 1}
									onClick={() => setSelected(visible[index + 1].id)}
								>
									↓
								</button>
							</div>
							{active.state === "running" && !active.label.endsWith("…") ? (
								<div className="work-scroll">Running…</div>
							) : (
								<Output
									key={JSON.stringify([active.id, active.state])}
									turn={turn}
									step={active}
									detail={detail}
									open={open}
								/>
							)}
						</>
					) : (
						<>
							{steps.length > 8 && (
								<div className="work-tools">
									{Array.from(filters, ([name, items]) => (
										<button
											type="button"
											key={name}
											aria-pressed={items === visible}
											onClick={() => {
												restore.current = 0;
												if (list.current) list.current.scrollTop = 0;
												setFilter(name);
											}}
										>
											{name} {items.length}
										</button>
									))}
								</div>
							)}
							<div
								className="work-scroll"
								ref={list}
								data-list=""
								onScroll={(e) => {
									const el = e.currentTarget;
									const diff = el.scrollTop - restore.current;
									restore.current = el.scrollTop;
									syncPosition();
									if (filter !== "All") return;
									const margin = el.clientHeight / 2;
									if (diff < 0 && el.scrollTop < margin) earlier?.();
									if (
										diff > 0 &&
										el.scrollHeight - el.scrollTop - el.clientHeight < margin
									)
										later?.();
								}}
								onWheel={(e) => {
									const el = e.currentTarget;
									if (filter !== "All") return;
									if (e.deltaY < 0 && !el.scrollTop) earlier?.();
									if (
										e.deltaY > 0 &&
										el.scrollHeight - el.clientHeight - el.scrollTop < 1
									)
										later?.();
								}}
							>
								{grouped(visible).map((group) => {
									const step = group[0];
									const label = group.map((s) => s.label).join(", ");
									return (
										<button
											type="button"
											className="work-step"
											data-step={step.id}
											data-picked={step.id === picked.current}
											key={step.id}
											onClick={() => {
												picked.current = step.id;
												restore.current = list.current?.scrollTop ?? 0;
												setSelected(step.id);
											}}
										>
											<span>{step.action}</span>
											<code data-tip={label} className="work-label">
												{label}
											</code>
											{group.some((s) => s.state === "failed") ? (
												<strong>failed</strong>
											) : step.state !== "completed" ? (
												step.state
											) : group.length === 1 && step.durationMs != null ? (
												`${(step.durationMs / 1000).toFixed(1)} s`
											) : (
												""
											)}
										</button>
									);
								})}
							</div>
						</>
					)}
				</div>
			)}
		</div>
	);
}
