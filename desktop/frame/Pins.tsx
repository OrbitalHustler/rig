import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { key } from "../beside/related";
import { openMode, type Target } from "../dashboard/contract";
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
	const ref = useRef<HTMLElement>(null);
	const [compact, setCompact] = useState(false);
	useLayoutEffect(() => {
		const bar = ref.current?.parentElement;
		if (!bar) return;
		const measure = () => setCompact(bar.clientWidth < 530 + pins.length * 186);
		const observer = new ResizeObserver(measure);
		measure();
		observer.observe(bar);
		return () => observer.disconnect();
	}, [pins.length]);
	if (!pins.length) return null;
	return (
		<>
			{compact && (
				<button
					type="button"
					className="pin-menu"
					aria-label="Pinned"
					title="Pinned"
					popoverTarget="pinned"
				>
					<Icon name="pin" />
					{pins.length}
				</button>
			)}
			<nav
				ref={ref}
				aria-label="Pinned"
				id="pinned"
				popover={compact ? "auto" : undefined}
				className="pins"
			>
				{pins.map((t) => (
					<div key={key(t)}>
						<button
							type="button"
							title={t.name}
							onClick={(e) => {
								if (compact) ref.current?.hidePopover();
								w.openTarget(t, openMode(e));
							}}
							onAuxClick={(e) => {
								if (e.button === 1) w.openTarget(t, "background");
							}}
						>
							{t.name}
						</button>
						<Marks target={t} where="card" />
					</div>
				))}
			</nav>
		</>
	);
}
