import {
	type KeyboardEventHandler,
	type PointerEvent,
	type ReactNode,
	useRef,
	useState,
} from "react";
import { Icon } from "../icon";
export type Sizing = {
	folders?: boolean;
	width?: number;
	sizes?: number[];
	folded?: number[];
	full?: number;
};
export function Rail({
	sections,
	controls,
	children,
	add,
	resize,
	onKeyDown,
	settings: provided,
}: {
	sections: {
		name: string;
		items: ReactNode;
		lazy?: boolean;
		count: number;
		action?: ReactNode;
	}[];
	controls: ReactNode;
	children?: ReactNode;
	add?: ReactNode;
	resize: (px?: number) => void;
	onKeyDown?: KeyboardEventHandler;
	settings?: Sizing;
}) {
	const [local] = useState<Sizing>({ folded: [3] });
	const settings = provided ?? local;
	const side = useRef<HTMLElement>(null);
	const [, refresh] = useState(0);
	function change(patch: Sizing) {
		Object.assign(settings, patch);
		refresh((n) => n + 1);
	}
	const { folded = [], full, sizes } = settings;
	const fold = (folded: number[]) => change({ folded });
	const fill = (full?: number) => change({ full });
	const size = (sizes?: number[]) => change({ sizes });
	const shut = (i: number) =>
		full === undefined ? folded.includes(i) : i !== full;
	function reveal(el: HTMLButtonElement) {
		const label = el.querySelector<HTMLElement>(".rail-name");
		if (!label) return;
		const box = label.getBoundingClientRect();
		el.style.setProperty("--x", `${box.left}px`);
		el.style.setProperty("--y", `${box.top}px`);
	}
	function drag(e: PointerEvent<HTMLButtonElement>, index?: number) {
		const el = e.currentTarget;
		if (!side.current || e.button !== 0) return;
		const w = side.current.offsetWidth;
		const heights = Array.from(
			side.current.querySelectorAll<HTMLElement>(":scope > section"),
			(n) => n.offsetHeight,
		);
		const prev =
			index === undefined
				? -1
				: heights.findLastIndex((_, i) => i < index && !shut(i));
		if (index !== undefined && (shut(index) || prev < 0)) return;
		el.setPointerCapture(e.pointerId);
		el.onpointermove = (move) => {
			if (index === undefined)
				return resize(
					Math.min(420, Math.max(196, w + move.clientX - e.clientX)),
				);
			const delta = Math.min(
				heights[index] - 65,
				Math.max(65 - heights[prev], move.clientY - e.clientY),
			);
			const next = heights.slice();
			next[prev] += delta;
			next[index] -= delta;
			size(next);
		};
		el.onlostpointercapture = () => {
			el.onpointermove = null;
		};
	}
	return (
		<aside
			className="rail"
			ref={side}
			aria-label="Sidebar"
			onKeyDown={onKeyDown}
		>
			{controls}
			{sections.map(({ name, items, count, action, lazy }, i) => (
				<section
					key={name}
					aria-label={name}
					data-folded={shut(i)}
					style={
						provided && !sizes && i < 2 && full === undefined && !shut(i)
							? { flexGrow: 0, flexBasis: "auto", maxHeight: "35%" }
							: {
									flexGrow: shut(i)
										? 0
										: (sizes?.[i] ??
											(!provided && count <= 1 && i < 2
												? 0.15
												: Math.max(3, Math.min(count, 10)))),
								}
					}
				>
					{i > 0 && (
						<button
							type="button"
							className="rail-divider"
							aria-label={`Resize above ${name}`}
							onDoubleClick={() => size(undefined)}
							onPointerDown={(e) => drag(e, i)}
						/>
					)}
					<div className="rail-label">
						<button
							type="button"
							aria-expanded={!shut(i)}
							aria-label={`${shut(i) ? "Show" : "Hide"} ${name}`}
							onClick={() => {
								fill(undefined);
								fold(shut(i) ? folded.filter((n) => i !== n) : [...folded, i]);
							}}
						>
							<Icon name="chevron" />
						</button>
						<button
							type="button"
							aria-label={`Fill sidebar with ${name}`}
							className="rail-title"
							aria-pressed={full === i}
							onClick={() => {
								fill(full === i ? undefined : i);
								fold(folded.filter((n) => i !== n));
							}}
						>
							{name} <small>{count}</small>
						</button>
						{action}
					</div>
					<div
						className="rail-items"
						onScroll={(e) => {
							for (const el of e.currentTarget.querySelectorAll<HTMLButtonElement>(
								".rail-row:is(:hover,:focus-visible)",
							))
								reveal(el);
						}}
						hidden={shut(i)}
					>
						{lazy && shut(i)
							? null
							: (items ?? (
									<p>
										{name === "Workspaces"
											? "No active workspaces"
											: `No ${name.toLowerCase()} yet`}
									</p>
								))}
						{i === 0 && add}
					</div>
				</section>
			))}
			{children}
			<button
				type="button"
				className="rail-edge"
				aria-label="Resize sidebar"
				onPointerDown={(e) => drag(e)}
				onDoubleClick={() => resize()}
			/>
		</aside>
	);
}
