import { type ClipboardEvent, useLayoutEffect, useState } from "react";
import "./screenshots.css";

const marker = /\n?\[Screenshot ([a-f0-9]{96})\]/g;
export function caption(text: string) {
	return text.replace(marker, (m) =>
		m.startsWith("\n") ? "\n[Screenshot]" : "[Screenshot]",
	);
}
function Thumbnail({ id }: { id: string }) {
	const [src, set] = useState<string>();
	useLayoutEffect(() => {
		let active = true;
		window.pages.screenshot("preview", id).then(
			(url) => {
				if (active) set(url);
			},
			() => {
				if (active) set("");
			},
		);
		return () => {
			active = false;
		};
	}, [id]);
	return src ? (
		<img src={src} alt="Pasted screenshot" />
	) : (
		<small>{src === "" ? "Missing image" : "Loading…"}</small>
	);
}

export function useScreenshots(
	owner: string,
	draft: string,
	edit: (value: string) => void,
	locked: boolean,
) {
	const ids = Array.from(draft.matchAll(marker), (m) => m[1]);
	const text = draft.replace(marker, "");
	const [pending, setPending] = useState(false);
	const [notice, report] = useState("");
	const [guard] = useState(() => ({ active: false, owner, draft }));
	useLayoutEffect(() => {
		guard.active = true;
		return () => {
			guard.active = false;
		};
	}, [guard]);

	useLayoutEffect(() => {
		guard.owner = owner;
		guard.draft = draft;
		report("");
	}, [owner, draft, guard]);
	function change(words: string, images = ids) {
		edit(words + images.map((id) => `\n[Screenshot ${id}]`).join(""));
	}
	async function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
		const images = Array.from(event.clipboardData.files).filter((f) =>
			f.type.startsWith("image/"),
		);
		if (!images.length) return;
		event.preventDefault();
		if (locked || pending) return;
		if (images.length + ids.length > 4)
			return report("Attach up to four screenshots.");
		if (images.some((f) => f.size > 8 * 1024 * 1024))
			return report("Each screenshot must be under 8 MiB.");
		setPending(true);
		report("");
		try {
			const saved = [];
			for (const file of images)
				saved.push(
					await window.pages.screenshot(
						"save",
						new Uint8Array(await file.arrayBuffer()),
					),
				);
			if (guard.active && owner === guard.owner && draft === guard.draft)
				change(text, [...ids, ...saved]);
			else report("Draft changed. Paste again.");
		} catch {
			report("Could not save the screenshot. Paste again.");
		} finally {
			setPending(false);
		}
	}
	async function copy(id: string) {
		try {
			await window.pages.screenshot("copy", id);
			report("Image copied.");
		} catch {
			report("Could not copy. Check the screenshots.");
		}
	}
	return {
		pending,
		field: {
			value: text,
			onPaste: paste,
			readOnly: locked || pending,
			onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
				change(event.target.value),
		},
		tray: (
			<>
				{(notice || pending) && (
					<div role="status">{pending ? "Saving screenshot…" : notice}</div>
				)}
				{ids.length > 0 && (
					<div className="screenshots">
						{ids.map((id, i) => (
							<div key={id}>
								<button
									type="button"
									disabled={pending}
									onClick={() => copy(id)}
									aria-label={`Copy screenshot ${i + 1}`}
									title="Copy image"
								>
									<Thumbnail id={id} />
								</button>
								<button
									type="button"
									disabled={locked || pending}
									aria-label={`Remove screenshot ${i + 1}`}
									title="Remove screenshot"
									onClick={() =>
										change(
											text,
											ids.filter((other) => other !== id),
										)
									}
								>
									×
								</button>
							</div>
						))}
					</div>
				)}
			</>
		),
	};
}
