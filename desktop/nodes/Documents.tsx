import {
	type ReactNode,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";

import { Icon } from "../icon";
import { Summary } from "../summary";
import { FilePreview, MarkdownPreview } from "./FilePreview";
import { useNodeFiles } from "./files";
import "./documents.css";

export type Item = { name: string } & (
	| { items: Item[]; notice?: string }
	| { text?: string; unavailable?: string }
);
type Application = {
	id: string;
	name: string;
	open: boolean;
	version?: string;
	focus: () => void;
	view: ReactNode;
};
type Selection =
	| { app: string }
	| "note"
	| "git"
	| "history"
	| { path: string };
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
export function Documents({
	application,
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
	application?: Application;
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
	// Apply the default only on entry. An attachment arriving while the
	// user is editing must not take over the current document.
	const [selection, set] = useState<Selection>(() =>
		application?.open ? { app: application.id } : "note",
	);
	const selected = typeof selection === "object" ? selection : undefined;
	const path = selected && "path" in selected ? selected.path : undefined;
	const app = selected && "app" in selected && selected.app === application?.id;
	if (selected && "app" in selected && !app) set("note");
	const files = useNodeFiles(node, path);
	const [remote] = useState(
		() => (window.pages.machines?.()?.active ?? "Local") !== "Local",
	);
	const [transfer, notice] = useState("");
	async function moveFile(selected: string | null) {
		if (!node) return;
		notice("Transferring…");
		try {
			const done = await window.pages.transferFile(node, selected);
			notice(done ? (selected ? "Downloaded" : "Uploaded") : "");
		} catch {
			notice(
				"Could not confirm transfer. Check the destination. Use a new name and a file up to 16 MiB.",
			);
		}
	}
	const items = node ? files.items : sample;
	const label = sample ? "README.md" : "Note";
	const [copy, report] = useState("");
	const [editing, edit] = useState(!sample?.length || !body);
	const [narrow, compact] = useState(false);
	const [expanded, expand] = useState<boolean>();
	const [drawer, show] = useState(false);
	const visible = narrow
		? drawer
		: (expanded ?? (!!application || !!items?.length || !!path));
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
	function startNote() {
		flushSync(() => {
			set("note");
			edit(true);
			show(false);
		});
		focus();
	}
	useImperativeHandle(startEditing, () => startNote);
	function select(next: Selection) {
		if (next === "note" && editing) return startNote();
		set(next);
		show(false);
		// Reselecting the current pin closes the narrow drawer. Let the
		// bounds observer reveal the native view before asking it for focus.
		if (app && application && typeof next === "object" && "app" in next)
			requestAnimationFrame(application.focus);
	}

	const file = node
		? files.preview
		: path && items
			? fileAt(items, path)
			: undefined;
	const note = selection === "note";
	const past = selection === "history";
	const version = application?.version && (
		<span className="app-pin" title={application.version}>
			v{application.version}
		</span>
	);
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
		<div
			className="node-documents"
			ref={root}
			data-application={application ? true : undefined}
			data-app-drawer={application && narrow && drawer ? true : undefined}
		>
			{items && (
				<div className="document-tree" hidden={!visible}>
					{pins}
					{application && (
						<button
							type="button"
							className="application-entry"
							aria-label={application.name}
							title={application.name}
							aria-current={app || false}
							onClick={() => select({ app: application.id })}
						>
							<Icon name="app" />
							<span>{application.name}</span>
							{(!app || visible) && version}
						</button>
					)}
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
						{node && remote && (
							<>
								<button
									type="button"
									disabled={transfer === "Transferring…"}
									onClick={() => moveFile(null)}
								>
									Upload file
								</button>
								{path && (
									<button
										type="button"
										disabled={transfer === "Transferring…"}
										onClick={() => moveFile(path)}
									>
										Download file
									</button>
								)}
								{transfer && <small role="status">{transfer}</small>}
							</>
						)}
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
							{application && !visible && "Files"}
						</button>
					)}
					{app && application ? (
						<>
							<span title={application.name}>{application.name}</span>
							{!visible && version}
							<button
								type="button"
								className="app-conversations"
								aria-label="Show node conversations"
								title="Show node conversations"
								onClick={() => {
									const pane = root.current?.closest(".node-work");
									flushSync(() => set("note"));
									pane
										?.querySelector<HTMLElement>(
											".here .chat textarea, .here .make-conversation",
										)
										?.focus();
								}}
							>
								<Icon name="chat" />
								Conversations
							</button>
						</>
					) : items && visible ? (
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
				<div className="document-surface" hidden={!app && (!note || !editing)}>
					<div className="document-editor" inert={!!app}>
						{children}
					</div>
					{app && application?.view}
				</div>
				{note && !editing && <MarkdownPreview node={node} text={body} />}
				{selection === "git" && git}
				{past && history(() => select("note"))}
				{path && (
					<div className="file-view" key={path}>
						{!file || "items" in file ? (
							<p>{node ? (files.message ?? "Reading…") : "File unavailable"}</p>
						) : (
							<FilePreview node={node} path={path} file={file} />
						)}
					</div>
				)}
			</div>
		</div>
	);
}
