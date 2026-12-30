import {
	useId,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import "./notes.css";

function subscribe(refresh: () => void) {
	window.addEventListener("storage", refresh);
	window.addEventListener("rig-notes", refresh);
	return () => {
		window.removeEventListener("storage", refresh);
		window.removeEventListener("rig-notes", refresh);
	};
}

const defaultHeight = 240;
const heightKey = "rig.noteHeight";
function resizedHeight(rect: DOMRect, delta: number) {
	return Math.max(
		160,
		Math.round(Math.min(rect.bottom - 12, rect.height + delta)),
	);
}

export function Notes({
	owner,
	append,
}: {
	owner: string;
	append?: (text: string) => void;
}) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const [height, setHeight] = useState(
		() => Number(localStorage.getItem(heightKey)) || defaultHeight,
	);
	const area = useRef<HTMLTextAreaElement>(null);
	useLayoutEffect(() => {
		if (open) area.current?.focus();
	}, [open]);
	const key = `rig.notes.${owner}`;
	const saved = useSyncExternalStore(
		subscribe,
		() => localStorage.getItem(key) ?? "",
	);
	const [unsaved, setUnsaved] = useState<string>();
	const text = unsaved ?? saved;
	function save(value: string) {
		try {
			if (value) localStorage.setItem(key, value);
			else localStorage.removeItem(key);
			setUnsaved(undefined);
			window.dispatchEvent(new Event("rig-notes"));
		} catch {
			setUnsaved(value);
		}
	}
	return (
		<>
			<button
				type="button"
				className="notes-toggle"
				data-filled={!!text.trim()}
				popoverTarget={id}
				aria-label="Notes"
				title={
					text.trim() ? "View conversation notes" : "Add conversation notes"
				}
			>
				<svg viewBox="0 0 20 20" aria-hidden="true">
					<path d="M3 2.5h14V12l-5.5 5.5H3z M11.5 17.5V12H17 M6.5 6h7 M6.5 9h4" />
				</svg>
			</button>
			<div
				id={id}
				className="conversation-notes"
				popover="auto"
				data-expanded={expanded}
				style={{
					top: expanded
						? "12px"
						: `max(12px, calc(anchor(top) - 8px - ${height}px))`,
				}}
				onToggle={(event) => {
					setOpen(event.newState === "open");
				}}
			>
				{!expanded && (
					<button
						type="button"
						className="note-grip"
						aria-label="Resize notes"
						title="Drag up to enlarge or double-click to reset"
						onPointerDown={(event) => {
							if (event.button !== 0) return;
							event.preventDefault();
							const grip = event.currentTarget;
							const panel = grip.parentElement;
							if (!panel) return;
							const rect = panel.getBoundingClientRect();
							grip.setPointerCapture(event.pointerId);
							let next = height;
							grip.onpointermove = (move) => {
								next = resizedHeight(rect, event.clientY - move.clientY);
								setHeight(next);
							};
							grip.onlostpointercapture = () => {
								grip.onpointermove = null;
								localStorage.setItem(heightKey, String(next));
							};
						}}
						onKeyDown={(event) => {
							if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
							event.preventDefault();
							const rect =
								event.currentTarget.parentElement?.getBoundingClientRect();
							if (!rect) return;
							const next = resizedHeight(
								rect,
								event.key === "ArrowUp" ? 32 : -32,
							);
							setHeight(next);
							localStorage.setItem(heightKey, String(next));
						}}
						onDoubleClick={() => {
							setHeight(defaultHeight);
							localStorage.removeItem(heightKey);
						}}
					/>
				)}
				<div>
					<strong>Notes</strong>
					<span>Only you</span>
					<button
						type="button"
						aria-label={expanded ? "Restore notes" : "Expand notes"}
						title={expanded ? "Restore notes" : "Expand notes"}
						onClick={() => {
							setExpanded(!expanded);
							area.current?.focus();
						}}
					>
						<svg viewBox="0 0 16 16" aria-hidden="true">
							<path
								d={expanded ? "M2 6h4V2 M10 14v-4h4" : "M2 6V2h4 M10 14h4v-4"}
							/>
						</svg>
					</button>
					<button
						type="button"
						popoverTarget={id}
						popoverTargetAction="hide"
						aria-label="Close notes"
					>
						<svg viewBox="0 0 16 16" aria-hidden="true">
							<path d="M4 4l8 8M4 12l8-8" />
						</svg>
					</button>
				</div>
				{open && (
					<textarea
						aria-label="Conversation notes"
						ref={area}
						value={text}
						rows={4}
						placeholder="What do you want to ask later?"
						onChange={(event) => save(event.target.value)}
					/>
				)}
				<div>
					{unsaved !== undefined ? (
						<span role="alert">Not saved. Copy before leaving.</span>
					) : (
						<span>{text ? "Saved locally" : "Never sent automatically"}</span>
					)}
					<button
						type="button"
						disabled={!append || !text.trim()}
						onClick={(event) => {
							const input = area.current;
							if (!input) return;
							const selected = text
								.slice(input.selectionStart, input.selectionEnd)
								.trim();
							event.currentTarget
								.closest<HTMLElement>("[popover]")
								?.hidePopover();
							append?.(selected || text.trim());
						}}
					>
						Add to draft
					</button>
				</div>
			</div>
		</>
	);
}
