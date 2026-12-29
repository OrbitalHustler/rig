import { useEffect, useMemo, useState } from "react";
import type { Item } from "./Documents";

type ImagePreview = { image: string; version: string };
export type Preview = ImagePreview | { text: string } | { unavailable: string };
type Folder = {
	path: string;
	entries: { name: string; directory: boolean }[];
	partial?: boolean;
	error?: string;
};
type Snapshot = {
	path: string;
	missing?: boolean;
	folders: Folder[];
	preview?: Preview;
};
export type ReadFiles = (request: {
	node: number;
	expanded: string[];
	selected: string | null;
	prepare: boolean;
	known?: string;
}) => Promise<
	Omit<Snapshot, "preview"> & { preview?: Preview | { unchanged: true } }
>;

function tree(folders: Folder[], prefix = ""): Item[] {
	const list = folders.find((f) => f.path === prefix);
	if (!list) return [];
	return list.entries.map(({ name, directory }) => {
		if (!directory) return { name };
		const path = prefix ? `${prefix}/${name}` : name;
		const child = folders.find((f) => f.path === path);
		return {
			name,
			items: tree(folders, path),
			notice: child ? notice(child) : "Reading…",
		};
	});
}
function notice(folder: Folder) {
	return folder.error ?? (folder.partial ? "Some entries omitted." : undefined);
}

// Only a complete parent listing proves removal. A denied or truncated
// directory can recover on the next refresh.
function stillPresent(data: Omit<Snapshot, "preview">, path: string) {
	if (data.missing) return false;
	let parent = "";
	for (const name of path.split("/")) {
		const listing = data.folders.find((f) => f.path === parent);
		if (!listing || listing.error || listing.partial) return true;
		if (!listing.entries.some((e) => e.directory && e.name === name))
			return false;
		parent = parent ? `${parent}/${name}` : name;
	}
	return true;
}
export function useNodeFiles(
	node: number | undefined,
	selected: string | undefined,
) {
	const [expanded, set] = useState<string[]>([]);
	const [snapshot, update] = useState<{ data?: Snapshot; selected?: string }>();
	const [prepare, create] = useState(false);
	const [failed, fail] = useState(false);
	useEffect(() => {
		if (node === undefined) return;
		let active = true,
			busy = false;
		let timer: number;
		let image: ImagePreview | undefined;
		async function refresh() {
			if (
				!active ||
				busy ||
				node === undefined ||
				(!prepare && document.hidden)
			)
				return;
			clearTimeout(timer);
			busy = true;
			try {
				const data = await window.pages.nodeFiles({
					node,
					expanded,
					selected: selected ?? null,
					prepare,
					known: image?.version,
				});
				if (active) {
					const preview: Preview | undefined =
						data.preview && "unchanged" in data.preview ? image : data.preview;
					image = preview && "image" in preview ? preview : undefined;
					update({ data: { ...data, preview }, selected });
					const retained = expanded.filter((path) => stillPresent(data, path));
					if (retained.length < expanded.length) set(retained);
					if (prepare) fail(false);
				}
			} catch {
				if (active) {
					update({ selected });
					if (prepare) fail(true);
				}
			} finally {
				busy = false;
				if (active) {
					if (prepare) create(false);
					else timer = window.setTimeout(refresh, 2000);
				}
			}
		}
		void refresh();
		window.addEventListener("focus", refresh);
		document.addEventListener("visibilitychange", refresh);
		return () => {
			active = false;
			clearTimeout(timer);
			window.removeEventListener("focus", refresh);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [node, expanded, selected, prepare]);

	const data = snapshot?.data;
	const message = failed
		? "Could not confirm folder creation."
		: !snapshot
			? "Reading…"
			: !data
				? "Folder unavailable. Retrying…"
				: data.missing
					? "No folder yet."
					: notice(data.folders[0]);
	return {
		items: useMemo(() => (data ? tree(data.folders) : []), [data]),
		message,
		missing: data?.missing,
		failed,
		full: expanded.length >= 32,
		reset: () => set([]),
		folder: failed ? undefined : data?.path,
		preview: snapshot?.selected === selected ? data?.preview : undefined,
		prepare,
		create: () => create(true),
		expanded,
		toggle: (path: string) =>
			set((old) =>
				old.includes(path)
					? old.filter((p) => p !== path && !p.startsWith(`${path}/`))
					: old.length < 32
						? [...old, path]
						: old,
			),
	};
}
