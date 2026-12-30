import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { Icon } from "../icon";

export function Older({
	count,
	depth,
	children,
}: {
	count: number;
	depth: number;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const timer = useRef<number>(undefined);
	const button = useRef<HTMLButtonElement>(null);
	const cancel = useCallback(() => {
		clearTimeout(timer.current);
	}, []);
	useEffect(() => cancel, [cancel]);
	return (
		<fieldset
			className="rail-older"
			style={{ marginLeft: Math.min(depth, 4) * 14 }}
			onClickCapture={(e) => {
				if (
					e.target instanceof Element &&
					e.target.closest(".rail-row") &&
					!e.ctrlKey &&
					!e.metaKey
				)
					setOpen(false);
			}}
			onPointerEnter={cancel}
			onPointerLeave={(e) => {
				const group = e.currentTarget;
				cancel();
				timer.current = window.setTimeout(() => {
					if (!group.querySelector(":focus-visible")) setOpen(false);
				}, 900);
			}}
			onBlur={(e) => {
				if (
					!e.currentTarget.contains(e.relatedTarget) &&
					!e.currentTarget.matches(":hover")
				)
					setOpen(false);
			}}
			onKeyDown={(e) => {
				if (open && e.key === "Escape") {
					e.stopPropagation();
					button.current?.focus();
					setOpen(false);
				}
			}}
		>
			<button
				ref={button}
				className="rail-fold"
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				<Icon name="chevron" />
				{open ? "Hide older" : `${count} more…`}
				<small>{open ? `${count} older` : "Over 2 h"}</small>
			</button>
			<div className="rail-sleeve" inert={!open}>
				<div>{children}</div>
			</div>
		</fieldset>
	);
}
