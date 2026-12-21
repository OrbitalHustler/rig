// Display only. Never run anything from a terminal's argv or title.
const uuid =
	/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-(?:[0-9a-f]{12}|[0-9a-f]{5}\.{3})/i;
const internal = new RegExp(`^(?:rig-)?${uuid.source}$`, "i");
const same = (a, b) =>
	Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);

// Installed hints only trigger polling. Preview has a fixed executable and database.
// A badge always requires the complete, independently returned launch argv.
export function candidate(t, source) {
	if (
		t.state !== "live" ||
		!/^t[a-z0-9]+$/i.test(t.address) ||
		!Array.isArray(t.argv)
	)
		return false;
	const [binary, mode, database, key, nonce] = t.argv.slice(-5);
	if (mode !== "--attach") return false;
	if (source.database !== undefined)
		return binary === source.binary && database === source.database;
	return (
		/^\/.*\/rig-core$/s.test(binary) &&
		/^\/.*\/pages\.sqlite$/s.test(database) &&
		[key, nonce].every((id) => id?.length === 36 && uuid.test(id))
	);
}

// Only a complete helper reply can supply evidence. An older dispatcher
// target can fail or return a different protocol during a release switch.
export function sidebarRows(stdout) {
	const rows = JSON.parse(stdout)?.rows;
	if (!Array.isArray(rows)) return [];
	return rows.filter(
		(row) =>
			typeof row?.terminal === "string" &&
			typeof row.page === "string" &&
			Number.isInteger(row.number) &&
			Number.isInteger(row.created) &&
			Number.isInteger(row.pid) &&
			(row.database === undefined ||
				(typeof row.database === "string" && row.database.startsWith("/"))) &&
			Array.isArray(row.launch) &&
			row.launch.length === 5 &&
			row.launch.every((part) => typeof part === "string" && part.length > 0) &&
			row.launch[1] === "--attach" &&
			row.launch[3] === row.key &&
			row.launch[4] === row.nonce &&
			(row.codex
				? Number.isInteger(row.codex.shell) &&
					Array.isArray(row.codex.titles) &&
					row.codex.titles.every((title) => typeof title === "string")
				: Array.isArray(row.foreground)),
	);
}

function human(value) {
	const text = value?.replace(/\s+/g, " ").trim();
	return text && !uuid.test(text) && !/^rig-[a-f0-9-]{8,}/i.test(text)
		? text
		: null;
}

function description(row, a, tab) {
	const page = human(row.page) || "Untitled";
	// Keep descriptive saved names even if they mention a job identifier.
	const saved = typeof row.name === "string" && row.name.trim();
	const name = saved && !internal.test(saved) && saved;
	const topic = [a.pane_name, (tab.named && tab.name) || "", a.title]
		.map(human)
		.find(
			(text) =>
				text &&
				text !== page &&
				!/^(?:Claude(?: Code)?|\d+|t\d+)$/i.test(text) &&
				!/^[~/]/.test(text),
		);
	const provider = row.codex ? "Codex" : "Claude";
	const primary = name || topic || provider;
	const secondary = `${provider} #${row.number} · ${page}`;
	return {
		page,
		primary,
		secondary,
		group:
			typeof row.pageId === "string" && /^[1-9]\d*$/.test(row.pageId)
				? JSON.stringify([row.database ?? row.launch[2], row.pageId])
				: null,
		heading: `${primary} · #${row.number}`,
		tooltip: `${primary} · ${secondary}`,
	};
}

function attached(row, t, a) {
	if (row.codex)
		return (
			a.app === "codex" &&
			t.pid === row.codex.shell &&
			row.codex.titles.includes(t.title)
		);
	return (
		a.app === "claude-code" &&
		t.foreground?.pid === row.pid &&
		same(t.foreground.argv, row.foreground)
	);
}

export function associations(source, rows, all, agents, spaces, panes) {
	const terminals = new Map(
		all.filter((t) => candidate(t, source)).map((t) => [t.address, t]),
	);
	const tabs = new Map(
		spaces
			.filter((s) => s.machine === null)
			.flatMap((s) => s.tabs.map((tab) => [tab.id, { tab, space: s.id }])),
	);
	const placements = new Map(panes.map((p) => [p.pane, p]));
	const byAddress = new Map(),
		bySpace = new Map();
	const pins = new Map(rows.map((row) => [row.terminal, row]));
	for (const a of agents) {
		const t = terminals.get(a.address);
		const row = pins.get(a.address);
		const pane = placements.get(a.pane);
		const place = tabs.get(a.tab);
		if (
			!t ||
			!row ||
			!place ||
			a.space !== place.space ||
			pane?.terminal !== a.address ||
			pane.tab !== a.tab ||
			!attached(row, t, a) ||
			t.created_ms !== row.created ||
			!same(t.argv.slice(-5), row.launch)
		)
			continue;
		const label = description(row, a, place.tab);
		byAddress.set(a.address, label);
		bySpace.set(a.space, bySpace.has(a.space) ? null : label);
	}
	return {
		byAddress,
		bySpace,
		candidates: source.database === undefined ? byAddress : terminals,
	};
}

// During loading or after a failed read do not expose the internal job name.
export function pendingTitle(value, app) {
	return human(value) || (app === "codex" ? "Codex" : "Claude");
}

// Preserve Herdr's machine order and never put a disclosure inside a Git family.
export function spaceRows(rows, links, folded) {
	const result = [];
	let run;
	for (const [index, row] of rows.entries()) {
		const link = links.get(row.w.id);
		if (!link?.group || row.tree || rows[index + 1]?.tree) {
			run = null;
			result.push(row);
			continue;
		}
		if (run?.key !== link.group) {
			run = { key: link.group, link, members: [], active: false };
			result.push(run);
		}
		run.members.push(row);
		if (folded.has(run.key)) run.active ||= row.w.active;
		else result.push(row);
	}
	return result;
}

// Input is one native priority tier already sorted by effective helper status,
// recency and sequence. The first occurrence owns the page's place and status.
export function priorityRows(rows, links, folded) {
	const groups = new Map();
	const result = [];
	for (const row of rows) {
		const link = links.get(row.agent.address);
		if (
			!link?.group ||
			(!row.agent.pinned && (!row.state || row.state === "idle"))
		) {
			result.push(row);
			continue;
		}
		const key = (row.agent.pinned ? "pin" : "live") + link.group;
		let group = groups.get(key);
		if (!group) {
			group = { ...row, key, link, members: [], visible: [] };
			groups.set(key, group);
			result.push(group);
		}
		group.members.push(row);
		if (!folded.has(key)) group.visible.push(row);
	}
	return result;
}
