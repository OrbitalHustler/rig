import type { Membership } from "./spaces";

function showCurrent(el: HTMLElement | null) {
	el?.scrollIntoView({ block: "nearest" });
}
export function spaceRows(
	spaces: Membership[],
	current: string,
	select: (id: string) => void,
	edit: (id: string) => void,
	hidden: boolean,
	disabled = false,
	locked = false,
) {
	return spaces.map((s) => (
		<div key={s.id} className="rail-space">
			<button
				key={s.id}
				type="button"
				className="rail-row"
				aria-current={s.id === current}
				disabled={disabled}
				ref={s.id === current && !hidden ? showCurrent : undefined}
				aria-label={s.name}
				title={`${s.name} · ${s.needs} need you · ${s.busy} working`}
				onClick={() => select(s.id)}
			>
				<span>{s.name}</span>
				<strong>{Array.from(s.name).slice(0, 2).join("")}</strong>
				{s.needs > 0 && <em>● {s.needs}</em>}
				{s.busy > 0 && <small>{s.busy}</small>}
			</button>
			{s.id !== "All" && (
				<button
					type="button"
					disabled={locked}
					aria-label={`Edit ${s.name}`}
					onClick={() => edit(s.id)}
				>
					···
				</button>
			)}
		</div>
	));
}
