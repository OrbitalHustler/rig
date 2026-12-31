const paths = {
	clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2",
	app: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
	git: "M6 8V16M6 16c0-7 12-1 12-8M3 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0M3 19a3 3 0 1 0 6 0a3 3 0 1 0-6 0M15 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
	copy: "M8 8h12v13H8z M4 16H3V3h12v1",
	history: "M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l3 2",
	folder: "M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v11H3z M3 10h18",
	pin: "M8 3h8m-6 0v6l-4 5h12l-4-5V3m-2 11v7",
	hold: "M2 4h20v16H2zM10 4v16M6 7v10",

	chat: "M20 5.5v9a2 2 0 0 1-2 2h-8L4 21V5.5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2M8 8h8m-8 4h5",
	link: "M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2",
	search: "M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
	close: "m6 6 12 12M6 18 18 6",
	back: "M20 12H4m7-7-7 7 7 7",
	forward: "M4 12h16m-7-7 7 7-7 7",
	rig: "M3 20V4h11a5 5 0 0 1 0 10H9m5 0 6 6M9 9h5",
	page: "M6 2h8l5 5v15H5V2h1m8 0v6h5M9 12h6m-6 4h4",
	chevron: "m9 6 6 6-6 6",
	sibling: "M4 5h16M4 11h7m6 0v10m-5-5h10",
	child: "M5 4v11h6m6-5v10m-5-5h10",
	plus: "M5 12h14M12 5v14",
	saved: "m5 12 4 4L19 6",
};
export function Icon({ name }: { name: keyof typeof paths }) {
	return (
		<svg aria-hidden="true" viewBox="0 0 24 24">
			<path d={paths[name]} />
		</svg>
	);
}
