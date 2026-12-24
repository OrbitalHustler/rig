import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icon";
import { revealOnResize } from "./reveal";

const trackHighlight = revealOnResize(".highlight");

export function Finder<T extends { id: number | string }>({
	title,
	search,
	empty,
	noMatch = empty,
	items,
	getMatches,
	background,
	close,
	choose,
	render,
	heading,
}: {
	title: string;
	search: string;
	empty: ReactNode;
	noMatch?: ReactNode;
	items: T[];
	getMatches: (items: readonly T[], query: string) => T[];
	close: () => void;
	background?: (item: T) => void;
	choose: (item: T) => void;
	render: (item: T) => ReactNode;
	heading?: ReactNode;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState<T["id"]>();
	const needle = query.trim().toLowerCase();
	const matches = getMatches(items, needle);
	useLayoutEffect(() => {
		const node = dialog.current;
		node?.showModal();
		return () => node?.close();
	}, []);
	// Live results can shift or disappear without a query change.
	const cursor = Math.max(
		0,
		matches.findIndex((item) => item.id === selected),
	);
	const current = matches[cursor]?.id;
	useLayoutEffect(() => {
		if (selected !== current) setSelected(current);
		const button = dialog.current?.querySelector(".matches")?.children[cursor];
		// A pointer press focuses the button. Moving it before release loses the click.
		if (button && !button.matches(":active")) {
			button.scrollIntoView({ block: "nearest" });
		}
	}, [current, cursor, selected]);
	function select(item: T) {
		close();
		choose(item);
	}
	return (
		<dialog
			ref={dialog}
			className="finder"
			aria-label={title}
			onCancel={close}
			onPointerDown={(e) => {
				if (e.target === e.currentTarget) close();
			}}
		>
			{heading}
			<div className="query">
				<Icon name="search" />
				<input
					aria-label={search}
					placeholder={`${search}…`}
					value={query}
					onChange={(e) => {
						setQuery(e.target.value);
						setSelected(undefined);
					}}
					onKeyDown={(e) => {
						if (e.nativeEvent.isComposing || !matches.length) return;
						if (e.key === "Enter") {
							e.preventDefault();
							if (!e.repeat) select(matches[cursor]);
						}
						if (e.key === "ArrowUp" || e.key === "ArrowDown") {
							e.preventDefault();
							const next =
								(cursor + (e.key === "ArrowUp" ? -1 : 1) + matches.length) %
								matches.length;
							setSelected(matches[next].id);
						}
					}}
				/>
				<button type="button" aria-label="Close search" onClick={close}>
					Esc
				</button>
			</div>
			<div ref={trackHighlight} key={query} className="matches">
				{matches.length ? (
					matches.map((item, i) => (
						<button
							type="button"
							key={item.id}
							className={cursor === i ? "highlight" : ""}
							onFocus={() => setSelected(item.id)}
							onAuxClick={(e) => {
								if (e.button === 1 && background) {
									close();
									background(item);
								}
							}}
							onClick={(e) => {
								if (background && (e.ctrlKey || e.metaKey)) {
									close();
									background(item);
								} else select(item);
							}}
						>
							{render(item)}
						</button>
					))
				) : (
					<p>{items.length ? noMatch : empty}</p>
				)}
			</div>
		</dialog>
	);
}
