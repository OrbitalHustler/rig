import { useLayoutEffect, useRef, useState } from "react";
import css from "./figure.css?raw";

// Only the parent knows which node owns a figure. Never forward a frame's
// request object or return a directory snapshot, absolute path or IPC error.
async function readFile(node: number | undefined, path: string) {
	if (node !== undefined && path.length <= 4095) {
		const { preview } = await window.pages.nodeFiles({
			node,
			selected: path,
			expanded: [],
			prepare: false,
		});
		if (preview && "text" in preview) return preview.text;
		if (preview && "image" in preview) return preview.image;
	}
	throw Error("File unavailable");
}

function documentFor(html: string) {
	return `<!doctype html><style>${css}</style><body>
<script>
{
window.rig = {
 readFile(path) {
  return new Promise((resolve,reject)=>{
   if(typeof path!=="string") throw new TypeError("Expected a node-relative file path");
   const {port1,port2}=new MessageChannel();
   port1.onmessage=({data})=>{
    port1.close();
    if(data.error) reject(new Error(data.error));
    else resolve(data.value);
   };
   parent.postMessage({readFile:path}, "*", [port2]);
  });
 }
};
const measure = () => parent.postMessage({figureHeight: Math.ceil(document.body.getBoundingClientRect().height)}, "*");
// Chromium can defer ResizeObserver for offscreen frames. Reserve space at parse time.
document.addEventListener("DOMContentLoaded", measure, {once:true});
new ResizeObserver(measure).observe(document.body, {box:"border-box"});
}
</script>${html}`;
}

export function Figure({ html, node }: { html: string; node?: number }) {
	const [error, setError] = useState<{ path: string; message: string }>();
	const frame = useRef<HTMLIFrameElement>(null);
	useLayoutEffect(() => {
		let pending = 0;
		async function receive(event: MessageEvent) {
			const el = frame.current;
			if (!el || event.source !== el.contentWindow) return;
			const path = event.data?.readFile;
			const port = event.ports[0];
			if (port && typeof path === "string") {
				pending++;
				try {
					if (pending > 16) throw Error("Too many pending reads");
					const value = await readFile(node, path);
					if (frame.current === el) {
						setError((previous) =>
							previous?.path === path ? undefined : previous,
						);
						port.postMessage({ value });
					}
				} catch {
					if (frame.current === el) {
						const error =
							pending > 16
								? "Too many simultaneous figure reads"
								: `Cannot read node file: ${path.slice(0, 256)}`;
						setError({ path, message: error });
						port.postMessage({ error });
					}
				} finally {
					pending--;
					port.close();
				}
				return;
			}
			const h = event.data?.figureHeight;
			if (Number.isSafeInteger(h) && h >= 0)
				el.style.height = `${Math.min(h, 8192)}px`;
		}
		window.addEventListener("message", receive);
		return () => window.removeEventListener("message", receive);
	}, [node]);
	return (
		<div className="document-figure">
			{error && <small role="alert">{error.message}</small>}
			<iframe
				title="Note figure"
				sandbox="allow-scripts"
				ref={frame}
				src="rig-preview://document/"
				onLoad={(event) =>
					event.currentTarget.contentWindow?.postMessage(documentFor(html), "*")
				}
			/>
		</div>
	);
}
