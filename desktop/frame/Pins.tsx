import type { ReactNode } from "react";
import { key } from "../beside/related";
import type { Target } from "../dashboard/contract";
import { Icon } from "../icon";
import { Marks } from "../marks";
import type { Workspace } from "../workspace";
import type { Choice } from "./spaces";

export function PinButtons({
	space,
	target,
	change,
	children,
}: {
	space: Choice;
	target: Target;
	change: (values: Partial<Choice>) => void;
	children?: ReactNode;
}) {
	const same = (p: Target) => key(p) === key(target);
	const pinned = space.pins.some(same),
		held = !!space.held && same(space.held);
	const pin = (pinned ? "Unpin " : "Pin ") + target.name,
		hold = (held ? "Release " : "Hold ") + target.name;
	return (
		<span className="frame-marks" data-loose={!!children || undefined}>
			<button
				type="button"
				title={pin}
				aria-label={pin}
				onMouseDown={(e) => e.preventDefault()}
				aria-pressed={pinned}
				onClick={() =>
					change({
						pins: pinned
							? space.pins.filter((p) => !same(p))
							: [...space.pins, target],
					})
				}
			>
				<Icon name="pin" />
			</button>
			<button
				type="button"
				title={hold}
				aria-label={hold}
				onMouseDown={(e) => e.preventDefault()}
				aria-pressed={held}
				onClick={() => change({ held: held ? undefined : target })}
			>
				<Icon name="hold" />
			</button>
			{children}
		</span>
	);
}
export function Pins({ workspace: w }: { workspace: Workspace }) {
	const pins = w.current.choice.pins.flatMap((p) => w.resolveTarget(p) ?? []);
	if (!pins.length) return null;
	return (
		<nav aria-label="Pinned" className="pins">
			{pins.map((t) => (
				<div key={key(t)}>
					<button
						type="button"
						title={t.name}
						onClick={(e) => w.openTarget(t, e.ctrlKey || e.metaKey)}
						onAuxClick={(e) => {
							if (e.button === 1) w.openTarget(t, true);
						}}
					>
						{t.name}
					</button>
					<Marks target={t} where="card" />
				</div>
			))}
		</nav>
	);
}
