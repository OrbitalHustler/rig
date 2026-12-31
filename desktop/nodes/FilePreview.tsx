import { memo, useState } from "react";
import { Markdown } from "../conversation/Message";
import { Figure } from "./Figure";
import type { Preview } from "./files";

// Core decides which bytes may cross IPC. Text renderers only receive decoded text.
export function FilePreview({
	node,
	path,
	file,
}: {
	node?: number;
	path: string;
	file: Preview | { text?: string; unavailable?: string };
}) {
	if ("unavailable" in file) return <p>{file.unavailable}</p>;
	if ("image" in file) return <ImagePreview src={file.image} path={path} />;
	const text = file.text ?? "";
	if (/\.html?$/i.test(path)) return <HtmlPreview key={text} text={text} />;
	if (/\.md$/i.test(path)) return <MarkdownPreview node={node} text={text} />;
	return <pre>{text || "Empty file"}</pre>;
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
export const MarkdownPreview = memo(function MarkdownPreview({
	node,
	text,
}: {
	node?: number;
	text: string;
}) {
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
				<Markdown
					key={text}
					figure={(html) => <Figure key={node} node={node} html={html} />}
					text={text}
					links={{}}
					open={() => {}}
				/>
			) : (
				<small>Empty document</small>
			)}
		</article>
	);
});

function ImagePreview({ src, path }: { src: string; path: string }) {
	const [failed, setFailed] = useState<string>();
	return failed === src ? (
		<p>Cannot display this image.</p>
	) : (
		<img
			className="file-image"
			src={src}
			alt={path}
			onError={() => setFailed(src)}
		/>
	);
}

// Script permission belongs to one exact revision and ends on deselection.
function HtmlPreview({ text }: { text: string }) {
	const [mode, setMode] = useState<"preview" | "source" | "run">("preview");
	return (
		<div className="html-preview">
			<div className="document-tools">
				<button
					type="button"
					onClick={() => setMode(mode === "source" ? "preview" : "source")}
				>
					{mode === "source" ? "Preview" : "Source"}
				</button>
				{mode !== "source" && (
					<button
						type="button"
						className="document-mode"
						title="Run inline JavaScript in an isolated preview with temporary storage"
						onClick={() => setMode(mode === "run" ? "preview" : "run")}
					>
						{mode === "run" ? "Stop scripts" : "Run scripts"}
					</button>
				)}
			</div>
			{mode === "source" ? (
				<pre>{text}</pre>
			) : mode === "run" ? (
				<iframe
					key="run"
					title="Interactive HTML preview"
					sandbox="allow-scripts"
					src="rig-preview://document/"
					onLoad={(event) =>
						event.currentTarget.contentWindow?.postMessage(text, "*")
					}
				/>
			) : (
				<iframe
					key="static"
					title="HTML preview"
					sandbox=""
					srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">${text}`}
				/>
			)}
		</div>
	);
}
