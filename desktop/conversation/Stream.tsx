import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";

const motion = matchMedia("(prefers-reduced-motion: reduce)");
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Only pace the presentation. Never delay provider events, saved history or
// corrections. Catch up faster when several words arrive together.
export function useStream(text: string, writing: boolean) {
	// A final snapshot replaces the target, not the presentation cursor.
	// Existing history mounts finished and never replays.
	const [paced, paceTail] = useState(writing);
	const [shown, show] = useState(() =>
		!writing || text.length > 1024 ? text : "",
	);
	const due = useRef(0);
	const corrected = !text.startsWith(shown);

	const showImmediate = useEffectEvent(() => show(text));
	const cursor = shown === text ? null : shown.length;
	const immediate = !paced || corrected || motion.matches || document.hidden;
	// New deltas update the target without cancelling a scheduled paint.
	const reveal = useEffectEvent(() => {
		const rest = text.slice(shown.length);
		let end = writing
			? Math.max(0, rest.length - 512, Math.floor(rest.length / 16))
			: Math.floor(rest.length / 10);
		if (end) end = graphemes.segment(rest).containing(end)?.index ?? end;
		const word = /^\s*\S+\s*/u.exec(rest.slice(end))?.[0] ?? rest.slice(end);
		if (word.length > 32) {
			// Long identifiers and prose without spaces still advance by whole graphemes.
			const next = graphemes.segment(rest).containing(end + 5);
			end = next ? next.index + next.segment.length : rest.length;
		} else end += word.length;
		const chunk = rest.slice(0, end);
		const pace = Math.min(
			130,
			Math.max(42, 66 + Math.min(chunk.length, 10) * 6 - rest.length * 0.45),
		);
		due.current =
			performance.now() +
			(writing
				? pace + (/[.!?]\s*$/u.test(chunk) && rest.length < 60 ? 75 : 0)
				: 24);
		show(shown + chunk);
	});
	useLayoutEffect(() => {
		if (cursor === null) return;
		if (immediate) {
			showImmediate();
			due.current = 0;
			return;
		}
		const now = performance.now();
		if (!writing) due.current = Math.min(due.current || Infinity, now + 24);
		else if (!due.current) due.current = now + 85;
		const timer = setTimeout(() => reveal(), Math.max(0, due.current - now));
		return () => clearTimeout(timer);
	}, [immediate, cursor, writing]);
	useLayoutEffect(() => {
		if (!paced || writing || cursor !== null) return;
		// Let the last ink fade complete before removing the per-letter spans.
		const timer = setTimeout(() => paceTail(false), 300);
		return () => clearTimeout(timer);
	}, [paced, writing, cursor]);
	return { shown: immediate ? text : shown, live: paced && !immediate };
}

// Only the leading edge needs animation. Keys are absolute text offsets so
// adding another word never restarts the fade on existing letters.
export function edge(text: string) {
	if (motion.matches) return text;
	const tail = text.slice(-96);
	const base = text.length - tail.length;
	const letters = Array.from(graphemes.segment(tail)).slice(-40);
	if (base && letters[0]?.index === 0) letters.shift();
	if (!letters.length) return text;
	let delay = 0;
	return (
		<>
			{text.slice(0, base + letters[0].index)}
			{letters.map(({ segment, index }) => {
				const stagger = delay;
				delay = /\s/u.test(segment) ? 0 : Math.min(80, delay + 10);
				return (
					<span
						className="read-ink"
						key={base + index}
						style={{ animationDelay: `${stagger}ms` }}
					>
						{segment}
					</span>
				);
			})}
		</>
	);
}
