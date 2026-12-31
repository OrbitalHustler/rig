import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { Icon } from "./icon";

import type { Workspace } from "./workspace";
import "./previews.css";

export const LinkContext = createContext<{
	workspace: Workspace;
	cwd: string;
} | null>(null);
function local(href: string) {
	try {
		if (/^file:\//i.test(href)) {
			const url = new URL(href);
			if (
				url.host ||
				url.pathname.startsWith("//") ||
				/%2f/i.test(url.pathname)
			)
				return;
			return decodeURIComponent(url.pathname);
		}
		if (!href || /^(?:[a-z][\w+.-]*:|#|\/\/)/i.test(href)) return;
		return decodeURIComponent(href.split(/[?#]/)[0]);
	} catch {
		return;
	}
}
export function ChatLink({
	href,
	raw,
	alt,
	children,
}: {
	href: string;
	raw: string;
	alt?: string;
	children?: ReactNode;
}) {
	const context = useContext(LinkContext);
	const cwd = context?.cwd;
	const [image, setImage] = useState<string>();
	const [failed, fail] = useState(false);
	const file = local(href);
	const external = /^https?:\/\//i.test(href);
	useEffect(() => {
		setImage(undefined);
		fail(false);
		if (!file || !cwd) return;
		let live = true;
		window.pages.preview("image", file, cwd).then((r) => {
			if (live) setImage(r?.src);
		});
		return () => {
			live = false;
		};
	}, [file, cwd]);
	const label = children || alt || href;
	if (!context || (!file && !external)) return <>{raw}</>;
	async function follow(background: boolean) {
		if (external) return window.pages.preview("external", href);
		if (!file) return;
		const result = await window.pages.preview("resolve", file, cwd);
		fail(!result);
		if (result?.file) context?.workspace.preview(result.file, background);
	}
	return (
		<>
			<a
				className="chat-link"
				href={external ? href : "#"}
				title={href}
				onClick={(e) => {
					e.preventDefault();
					void follow(e.ctrlKey || e.metaKey);
				}}
				onAuxClick={(e) => {
					e.preventDefault();
					if (e.button === 1) void follow(true);
				}}
			>
				{(!image || alt === undefined) && (
					<>
						{label}
						{external ? (
							<span aria-hidden="true"> ↗</span>
						) : (
							file && /\.html?$/i.test(file) && <Icon name="hold" />
						)}
					</>
				)}
				{image && (
					<img
						src={image}
						alt={alt ?? ""}
						onError={() => setImage(undefined)}
					/>
				)}
			</a>
			{failed && <small role="status"> Preview unavailable</small>}
		</>
	);
}

export function Previews({ workspace }: { workspace: Workspace }) {
	const tabs = new Set(workspace.spaces.flatMap((s) => s.view.previews));
	return Array.from(tabs, (id) => (
		<Preview
			key={id}
			workspace={workspace}
			file={id.slice(5)}
			active={workspace.navigation.preview === id}
		/>
	));
}
function Preview({
	file,
	workspace,
	active,
}: {
	file: string;
	workspace: Workspace;
	active: boolean;
}) {
	const remote = useState(
		() => (window.pages.machines?.()?.active ?? "Local") !== "Local",
	)[0];
	const html = /\.html?$/i.test(file);
	const cwd = file.slice(0, file.lastIndexOf("/"));
	const frame = useRef<HTMLIFrameElement>(null);
	const [src, setSrc] = useState<string>();
	const [reload, refresh] = useState(0);

	useEffect(() => {
		let live = true;
		let version: string | undefined;
		let token: string | undefined;
		let timer: ReturnType<typeof setTimeout>;
		let request = 0;
		// Poll open previews even while the user is back in chat.
		// A link click supersedes any in-flight background check.
		async function load(force = false) {
			clearTimeout(timer);
			const id = ++request;
			const current = () => live && request === id;
			try {
				if (version !== undefined) {
					const check = await window.pages.preview("version", file, cwd);
					if (
						!current() ||
						!check?.version ||
						(!force && check.version === version)
					)
						return;
					if (token) {
						// Reload the frame in its existing isolated origin so localStorage survives.
						version = check.version;
						refresh((n) => n + 1);
						return;
					}
				}
				const result = await window.pages.preview(
					html ? "mount" : "image",
					file,
					cwd,
				);
				if (!current()) {
					if (result?.token) void window.pages.preview("release", result.token);
					return;
				}
				token = result?.token;
				version = result?.version;
				setSrc(result?.src ?? "");
			} finally {
				if (current()) timer = setTimeout(load, 500);
			}
		}
		const update = () => void load(true);
		workspace.previewReloads.set(file, update);
		update();
		return () => {
			live = false;
			workspace.previewReloads.delete(file);
			clearTimeout(timer);
			if (token) void window.pages.preview("release", token);
		};
	}, [file, cwd, html, workspace]);
	useEffect(() => {
		if (!active || !html) return;
		function travel(e: MessageEvent) {
			if (
				e.source !== frame.current?.contentWindow ||
				document.querySelector("dialog[open]")
			)
				return;
			if (e.data === "back" || e.data === "forward") workspace.travel(e.data);
		}
		window.addEventListener("message", travel);
		return () => {
			window.removeEventListener("message", travel);
		};
	}, [active, html, workspace]);
	const name = file.split("/").pop() ?? file;
	return (
		<div className="preview-pane" hidden={!active}>
			<div className="preview-tools">
				{active && (
					<div
						id="preview-actions"
						popover="auto"
						onClickCapture={(e) => e.currentTarget.hidePopover()}
					>
						{html && (
							<>
								<button
									type="button"
									onClick={() => workspace.previewReloads.get(file)?.()}
								>
									Reload
								</button>
								{!remote && (
									<button
										type="button"
										onClick={() => window.pages.preview("browser", file, cwd)}
									>
										Open in browser
									</button>
								)}
							</>
						)}
						<button
							type="button"
							onClick={() => window.pages.preview("reveal", file, cwd)}
						>
							{remote ? "Download" : "Reveal file"}
						</button>
						<button type="button" onClick={() => window.pages.copyFolder(file)}>
							Copy path
						</button>
					</div>
				)}
			</div>
			{src === undefined ? null : !src ? (
				<p>Preview unavailable</p>
			) : html ? (
				<iframe
					title={name}
					ref={frame}
					key={reload}
					src={src}
					sandbox="allow-scripts allow-same-origin"
				/>
			) : (
				<img src={src} alt={name} />
			)}
		</div>
	);
}
