import {
	type ComponentProps,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { Turn } from "./conversation/contract";
import { project, type useLog } from "./conversation/talk";
import { Journal } from "./journal";
import type { JournalMessage as Message } from "./journal-messages";

type Page = NonNullable<ReturnType<typeof useLog>["page"]>;
function messages(turns: Turn[]) {
	const result: Message[] = [];
	for (const turn of turns)
		for (const item of turn.items) {
			if (
				item.kind !== "message" ||
				item.writing ||
				item.provisional ||
				item.cards ||
				typeof item.from !== "string" ||
				item.source === "Wake" ||
				item.source === "Command"
			)
				continue;
			const text = item.parts
				.map((p) => (p.kind === "text" ? p.text : p.label))
				.join("\n");
			result.push({
				turn: turn.id,
				item: item.id,
				user: item.from === "user",
				text,
				at: item.atMs,
			});
		}
	return result;
}
type Cursor = Pick<Page, "before" | "item">;
type Archive = {
	entries: Message[];
	cursor?: Cursor;
	loading?: boolean;
	failed?: boolean;
};

// Read older pages separately so searching the Journal never prepends to the live transcript.
function useArchive(id: string, page: Page | undefined, enabled: boolean) {
	const [archive, set] = useState<Archive>({ entries: [] });
	const [limit, extend] = useState(0);
	const anchor = page?.before,
		item = page?.item,
		more = page?.more;
	const older = useRef<Archive>({ entries: [] });
	useEffect(() => {
		older.current = {
			entries: [],
			cursor: more
				? { before: null }
				: anchor
					? { before: anchor, item }
					: undefined,
		};
		set(older.current);
	}, [anchor, item, more]);
	// A changed live boundary or an explicit request starts a new batch.
	const batchRequest = useMemo(
		() => ({ id, anchor, item, more, limit }),
		[id, anchor, item, more, limit],
	);
	useEffect(() => {
		if (!batchRequest.more && !batchRequest.anchor) return;
		if (!enabled || !older.current.cursor) return;
		let stopped = false;
		const read = async () => {
			set({ ...older.current, loading: true });
			try {
				for (let i = 0; i < 8; i++) {
					const { cursor, entries } = older.current;
					if (!cursor) break;
					const batch = await window.pages.talk(batchRequest.id, {
						kind: "page",
						...cursor,
					});
					if (stopped) return;
					if (
						!batch ||
						batch.reset ||
						(batch.before &&
							batch.before === cursor.before &&
							batch.item === cursor.item)
					)
						throw Error();
					older.current = {
						entries: [...messages(project(batch, undefined)), ...entries],
						cursor: batch.before
							? { before: batch.before, item: batch.item }
							: undefined,
					};
				}
				set(older.current);
			} catch {
				if (!stopped) set({ ...older.current, failed: true });
			}
		};
		void read();
		return () => {
			stopped = true;
		};
	}, [enabled, batchRequest]);
	return { archive, load: () => extend((n) => n + 1) };
}
export function JournalPane({
	page,
	turns,
	...props
}: ComponentProps<typeof Journal> & { page?: Page; turns: Turn[] }) {
	const [indexing, index] = useState(false);
	const { archive, load } = useArchive(
		props.id,
		page,
		indexing && props.connected,
	);
	const list = useMemo(() => {
		if (!indexing) return [];
		const live = messages(turns);
		if (!page?.more) return [...archive.entries, ...live];
		return archive.entries.length ? archive.entries : live;
	}, [indexing, turns, archive.entries, page?.more]);
	const root = useRef<HTMLElement>(null);
	const [current, select] = useState<{ turn: string; item?: string }>();
	useEffect(() => {
		if (!page) return;
		const log =
			root.current?.parentElement?.querySelector<HTMLElement>(".read-log");
		if (!log) return;
		let frame = 0;
		function update() {
			frame = 0;
			if (!log) return;
			const top = log.getBoundingClientRect().top;
			const visible = Array.from(
				log.querySelectorAll<HTMLElement>(".read-entry[data-turn]"),
			);
			const node =
				log.scrollHeight - log.clientHeight - log.scrollTop < 4
					? visible.at(-1)
					: visible.find((el) => el.getBoundingClientRect().bottom > top + 5);
			if (node?.dataset.turn) {
				const { turn, moment: item } = node.dataset;
				select((old) =>
					old?.turn === turn && old.item === item ? old : { turn, item },
				);
			}
		}
		const schedule = () => {
			if (!frame) frame = requestAnimationFrame(update);
		};
		schedule();
		log.addEventListener("scroll", schedule);
		return () => {
			cancelAnimationFrame(frame);
			log.removeEventListener("scroll", schedule);
		};
	}, [page]);
	return (
		<aside
			ref={root}
			className="journal-pane"
			aria-label="Conversation journal"
		>
			<Journal
				{...props}
				messages={list}
				onMessages={index}
				current={current}
			/>
			{indexing && archive.cursor && (
				<button
					type="button"
					className="journal-more"
					disabled={archive.loading || !props.connected}
					onClick={load}
				>
					{archive.loading
						? "Reading older messages…"
						: archive.failed
							? "Retry older messages"
							: "Load older messages"}
				</button>
			)}
		</aside>
	);
}
