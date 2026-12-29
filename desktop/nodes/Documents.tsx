import {
	memo,
	type ReactNode,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { Markdown } from "../conversation/Message";
import { Icon } from "../icon";
import { Summary } from "../summary";
import { useNodeFiles } from "./files";
import "./documents.css";

export type Item = { name: string } & (
	| { items: Item[]; notice?: string }
	| { text?: string; unavailable?: string }
);
type Selection = "note" | "git" | "history" | { path: string };
function Tree({
	items,
	prefix = "",
	live,
	active,
	select,
}: {
	items: Item[];
	prefix?: string;
	live?: ReturnType<typeof useNodeFiles>;
	active?: string;
	select: (s: Selection) => void;
}) {
	return items.length ? (
		items.map((item) => {
			const path = prefix + item.name;
			return "items" in item ? (
				<details
					key={path}
					open={!live || live.expanded.includes(path)}
					onToggle={(e) => {
						if (live && e.currentTarget.open !== live.expanded.includes(path)) {
							if (e.currentTarget.open && live.full) {
								e.currentTarget.open = false;
								return;
							}
							live.toggle(path);
						}
					}}
				>
					<Summary>
						<Icon name="folder" />
						<span title={item.name}>{item.name}</span>
					</Summary>
					{item.notice && <small>{item.notice}</small>}
					{(!item.notice || item.items.length > 0) && (
						<Tree
							live={live}
							items={item.items}
							prefix={`${path}/`}
							active={active}
							select={select}
						/>
					)}
				</details>
			) : (
				<button
					key={path}
					type="button"
					aria-current={active === path}
					title={path}
					onClick={() => select({ path })}
				>
					<Icon name="page" />
					<span>{item.name}</span>
				</button>
			);
		})
	) : (
		<small>Empty folder</small>
	);
}
function fileAt(items: Item[], path: string): Item | undefined {
	const [name, ...parts] = path.split("/");
	const item = items.find((child) => child.name === name);
	if (!parts.length) return item;
	if (item && "items" in item) return fileAt(item.items, parts.join("/"));
}
// GFM tables pad even a sparse row to the full header width. Bound
// potential expansion before marked allocates any of those cells.
function plainText(text: string) {
	if (text.length > 65536) return true;
	const lines = text.split(/\r\n?|\n/);
	return (
		lines.length > 2000 ||
		lines.some((line) => (line.split("|").length - 1) * lines.length > 4096)
	);
}
const Preview = memo(function Preview({ text }: { text: string }) {
	if (plainText(text))
		return (
			<article className="document-preview">
				<small>Showing Markdown source for a large document</small>
				<pre>{text}</pre>
			</article>
		);
	return (
		<article className="document-preview">
			{text ? (
				<Markdown text={text} links={{}} open={() => {}} />
			) : (
				<small>Empty document</small>
			)}
		</article>
	);
});
export function Documents({
	git,
	startEditing,
	node,
	body,
	children,
	history,
	items: sample,
	focus,
	disabled = false,
}: {
	git?: ReactNode;
	startEditing?: React.RefObject<(() => void) | null>;
	node?: number;
	body: string;
	children: ReactNode;
	history: (close: () => void) => ReactNode;
	items?: Item[];
	focus: () => void;
	disabled?: boolean;
}) {
	const root = useRef<HTMLDivElement>(null);
	const [selection, set] = useState<Selection>("note");
	const path = typeof selection === "object" ? selection.path : undefined;
	const files = useNodeFiles(node, path);
	const items = node ? files.items : sample;
	const label = sample ? "README.md" : "Note";
	const [copy, report] = useState("");
	const [editing, edit] = useState(!sample?.length || !body);
	const [narrow, compact] = useState(false);
	const [expanded, expand] = useState<boolean>();
	const [drawer, show] = useState(false);
	const visible = narrow ? drawer : (expanded ?? (!!items?.length || !!path));
	useLayoutEffect(() => {
		const element = root.current;
		if (!element) return;
		const observer = new ResizeObserver(([entry]) =>
			compact(entry.contentRect.width < 570),
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	useLayoutEffect(() => {
		if (!drawer || !narrow) return;
		const node = root.current;
		if (!node) return;
		node.querySelector<HTMLButtonElement>(".document-tree button")?.focus();
		function close(e: KeyboardEvent) {
			if (e.key === "Escape") {
				e.stopPropagation();
				show(false);
				requestAnimationFrame(() =>
					node?.querySelector<HTMLButtonElement>(".file-toggle")?.focus(),
				);
			}
		}
		node.addEventListener("keydown", close);
		return () => node.removeEventListener("keydown", close);
	}, [drawer, narrow]);
	useImperativeHandle(startEditing, () => () => {
		flushSync(() => {
			set("note");
			edit(true);
			show(false);
		});
		focus();
	});
	function select(next: Selection) {
		set(next);
		show(false);
		if (next === "note" && editing) requestAnimationFrame(focus);
	}

	const file = node
		? files.preview
		: path && items
			? fileAt(items, path)
			: undefined;
	const note = selection === "note";
	const past = selection === "history";
	const pins = (
		<>
			<button type="button" aria-current={note} onClick={() => select("note")}>
				<Icon name="page" />
				{label}
			</button>
			<button
				type="button"
				disabled={disabled}
				aria-current={past}
				onClick={() => select("history")}
			>
				<Icon name="history" />
				History
			</button>
		</>
	);
	return (
		<div className="node-documents" ref={root}>
			{items && (
				<div className="document-tree" hidden={!visible}>
					{pins}
					{git && (
						<button
							type="button"
							disabled={disabled}
							aria-current={selection === "git"}
							onClick={() => select("git")}
						>
							<Icon name="git" />
							Git
						</button>
					)}
					<div className="file-heading">
						Files
						{node && files.folder && !files.missing && (
							<button
								type="button"
								className="copy-path"
								aria-label="Copy folder path"
								title={files.folder}
								onBlur={() => report("")}
								onClick={async () => {
									try {
										if (!files.folder) return;
										await window.pages.copyFolder(files.folder);
										report("Copied");
									} catch {
										report("Failed");
									}
								}}
							>
								{copy || <Icon name="copy" />}
							</button>
						)}
						{narrow && (
							<button
								type="button"
								aria-label="Close files"
								onClick={() => show(false)}
							>
								<Icon name="close" />
							</button>
						)}
					</div>
					<div className="folder-scroll">
						{node && files.message && <small>{files.message}</small>}
						{node && (files.missing || files.failed) && (
							<button
								type="button"
								disabled={files.prepare}
								onClick={files.create}
							>
								{files.failed ? "Retry creation" : "Create folder"}
							</button>
						)}
						{node && files.full && (
							<>
								<small>Close a folder to open another.</small>
								<button type="button" onClick={files.reset}>
									Collapse all
								</button>
							</>
						)}
						{(!node || !files.message || items.length > 0) && (
							<Tree
								live={node ? files : undefined}
								items={items}
								active={path}
								select={select}
							/>
						)}
					</div>
				</div>
			)}
			<div className="document-pane" hidden={!!items && narrow && drawer}>
				<div className="document-tools">
					{items && (
						<button
							type="button"
							className="file-toggle"
							title={visible ? "Hide files" : "Show files"}
							aria-label={visible ? "Hide files" : "Show files"}
							aria-expanded={visible}
							onClick={() => (narrow ? show(true) : expand(!visible))}
						>
							<Icon name="hold" />
						</button>
					)}
					{items && visible ? (
						<span title={path}>
							{path ?? (past ? "History" : selection === "git" ? "Git" : label)}
						</span>
					) : path || selection === "git" ? (
						<>
							<button type="button" onClick={() => select("note")}>
								<Icon name="back" />
								{label}
							</button>
							<span title={path}>{path ?? "Git"}</span>
						</>
					) : (
						pins
					)}
					{note && (
						<button
							type="button"
							className="document-mode"
							onClick={() => {
								edit(!editing);
								if (!editing) requestAnimationFrame(focus);
							}}
						>
							{editing ? "Preview" : "Edit"}
						</button>
					)}
				</div>
				<div className="document-editor" hidden={!note || !editing}>
					{children}
				</div>
				{note && !editing && <Preview text={body} />}
				{selection === "git" && git}
				{past && history(() => select("note"))}
				{path && (
					<div className="file-view" key={path}>
						{!file || "items" in file ? (
							<p>{node ? (files.message ?? "Reading…") : "File unavailable"}</p>
						) : "unavailable" in file ? (
							<p>{file.unavailable}</p>
						) : /\.md$/i.test(path) ? (
							<Preview text={file.text ?? ""} />
						) : (
							<pre>{file.text || "Empty file"}</pre>
						)}
					</div>
				)}
			</div>
		</div>
	);
}
