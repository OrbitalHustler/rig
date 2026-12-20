import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icon";

function revealMatch(node: HTMLButtonElement | null) {
	node?.scrollIntoView({ block: "nearest" });
}
export function Finder<T extends { id: number | string }>({
	title,
	search,
	empty,
	noMatch = empty,
	items,
	matches: filter,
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
	matches: (item: T, q: string) => boolean;
	close: () => void;
	choose: (item: T) => void;
	render: (item: T) => ReactNode;
	heading?: ReactNode;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [query, setQuery] = useState("");
	const [cursor, setCursor] = useState(0);
	const needle = query.trim().toLowerCase();
	const matches = items.filter((item) => filter(item, needle));
	useLayoutEffect(() => {
		const node = dialog.current;
		node?.showModal();
		return () => node?.close();
	}, []);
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
						setCursor(0);
					}}
					onKeyDown={(e) => {
						if (e.nativeEvent.isComposing || !matches.length) return;
						if (e.key === "Enter") {
							e.preventDefault();
							if (!e.repeat) select(matches[cursor]);
						}
						if (e.key === "ArrowUp" || e.key === "ArrowDown") {
							e.preventDefault();
							setCursor(
								(cursor + (e.key === "ArrowUp" ? -1 : 1) + matches.length) %
									matches.length,
							);
						}
					}}
				/>
				<button type="button" aria-label="Close search" onClick={close}>
					Esc
				</button>
			</div>
			<div key={query} className="matches">
				{matches.length ? (
					matches.map((item, i) => (
						<button
							type="button"
							key={item.id}
							ref={cursor === i ? revealMatch : null}
							className={cursor === i ? "highlight" : ""}
							onClick={() => select(item)}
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
