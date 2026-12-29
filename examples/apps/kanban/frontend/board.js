import { connect, request } from "./client.js";
import { labels as defaults, place } from "./placement.js";

const board = document.querySelector("main");
const template = document.querySelector("template");
const error = document.querySelector("#error");
const lanes = new Map();
let children, current, editable, dragging, focusAfterMove;
let lastLayout;
let labels = defaults;
const dialog = document.querySelector("dialog");
const form = dialog.querySelector("form");
const input = form.querySelector("input");
const save = form.querySelector('[type="submit"]');

function rename(column) {
	// A remote change while this form is open must not silently rebase the edit.
	const { revision } = current;
	input.value = labels[column];
	input.setCustomValidity("");
	form.onsubmit = (event) => {
		event.preventDefault();
		if (!editable) return;
		const name = input.value.trim();
		const otherNames = Object.entries(labels)
			.filter(([key]) => key !== column)
			.map(([, value]) => value);
		if (
			!name ||
			[...otherNames, "Move", "Move up", "Move down"].includes(name)
		) {
			input.setCustomValidity("Choose a distinct column name.");
			input.reportValidity();
			return;
		}
		dialog.close();
		if (name !== labels[column]) client.submit({ column, name }, revision);
	};
	dialog.showModal();
	input.select();
}
input.oninput = () => input.setCustomValidity("");
form.querySelector("p button").onclick = () => client.reconnect();
form.querySelector("div button").onclick = () => dialog.close();

function warn(message) {
	error.textContent = message;
	error.hidden = !message;
}

async function open(id) {
	warn("");
	try {
		await request("/rig/open", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id }),
		});
	} catch {
		warn(`Could not open #${id}. Check that it is still a child of this page.`);
	}
}

function move(id, column, before = null) {
	if (!editable || !children?.has(id)) return;
	warn("");
	focusAfterMove = id;
	client.submit({ id, column, before, unplaced: lastLayout.unplaced });
}

function clearDrop() {
	board.querySelector(".target")?.classList.remove("target");
	board.querySelector(".before")?.classList.remove("before");
}

for (const [column, label] of Object.entries(labels)) {
	const lane = document.createElement("section");
	lane.id = column;
	lane.setAttribute("aria-label", label);
	lane.innerHTML = '<h2><span></span></h2><div class="cards"></div>';
	const heading = document.createElement(
		column === "unsorted" ? "b" : "button",
	);
	heading.textContent = label;
	if (column !== "unsorted") {
		heading.disabled = true;
		heading.onclick = () => rename(column);
	}
	lane.querySelector("h2").prepend(heading);
	lanes.set(column, lane);
	board.append(lane);
	lane.ondragover = (event) => {
		if (!dragging) return;
		event.preventDefault();
		clearDrop();
		lane.classList.add("target");
		const next = Array.from(lane.querySelectorAll("article")).find((item) => {
			const box = item.getBoundingClientRect();
			return (
				Number(item.dataset.id) !== dragging.id &&
				event.clientY < box.top + box.height / 2
			);
		});
		next?.classList.add("before");
	};
	lane.ondrop = (event) => {
		if (!dragging) return;
		event.preventDefault();
		const next = lane.querySelector(".before");
		const { id, revision } = dragging;
		clearDrop();
		if (current.revision !== revision) {
			warn("The board changed. Move the card again.");
		} else {
			move(id, column, next ? Number(next.dataset.id) : null);
		}
	};
}

function card(id, column, ids, index) {
	const item = template.content.firstElementChild.cloneNode(true);
	item.dataset.id = id;
	const button = item.querySelector("button");
	button.textContent = children.get(id) || "Untitled";
	button.onclick = () => open(id);
	item.querySelector("small").textContent = `#${id}`;
	const menu = item.querySelector("select");
	menu.setAttribute("aria-label", `Move #${id}`);
	menu.add(new Option("Move", ""));
	menu.options[0].disabled = true;
	for (const [key, label] of Object.entries(labels)) {
		if (key !== column) menu.add(new Option(label, key));
	}
	if (index > 0) menu.add(new Option("Move up", "up"));
	if (index < ids.length - 1) menu.add(new Option("Move down", "down"));
	menu.onchange = () => {
		const choice = menu.value;
		menu.selectedIndex = 0;
		if (choice === "up") move(id, column, ids[index - 1]);
		else if (choice === "down") move(id, column, ids[index + 2]);
		else move(id, choice);
	};
	item.ondragstart = (event) => {
		dragging = { id, revision: current.revision };
		event.dataTransfer.effectAllowed = "move";
		event.dataTransfer.setData("text/plain", String(id));
	};
	item.ondragend = () => {
		dragging = null;
		clearDrop();
		draw();
	};
	return item;
}

function draw() {
	if (dragging || !current) return;
	labels = { ...defaults, ...current.names };
	for (const [column, lane] of lanes) {
		const label = labels[column];
		lane.setAttribute("aria-label", label);
		const button = lane.querySelector("h2 button");
		if (button) {
			button.textContent = label;
			button.setAttribute("aria-label", `Rename ${label}`);
			button.title = `Rename ${label}`;
			button.disabled = !editable;
		}
	}
	if (!children) return;
	const focused = document.activeElement;
	const selected = focused.closest("article")?.dataset.id;
	if (
		lastLayout?.revision !== current.revision ||
		lastLayout.children !== children
	) {
		const layout = place(current.columns, children.keys());
		lastLayout = { ...layout, revision: current.revision, children };
		for (const [column, lane] of lanes) {
			const ids = layout.visible[column];
			lane.querySelector("span").textContent = ids.length;
			lane
				.querySelector(".cards")
				.replaceChildren(
					...ids.map((id, index) => card(id, column, ids, index)),
				);
		}
	}
	for (const item of board.querySelectorAll("article")) {
		item.draggable = editable;
		item.querySelector("select").disabled = !editable;
	}
	if (selected && focused !== document.activeElement) {
		board
			.querySelector(`[data-id="${selected}"] ${focused.tagName}`)
			?.focus({ preventScroll: true });
	}
	if (editable && focusAfterMove) {
		if (document.activeElement === document.body)
			board.querySelector(`[data-id="${focusAfterMove}"] select`)?.focus();
		focusAfterMove = null;
	}
}

const client = connect({
	describe: ({ id, column, name }) =>
		name ? `Set column name to “${name}”` : `Move #${id} to ${labels[column]}`,
	render(state, allowEdits, disconnected) {
		save.disabled = !allowEdits;
		form.querySelector("p").hidden = !disconnected;
		current = state;
		editable = allowEdits;
		draw();
	},
});

let reading = false;
async function refreshChildren() {
	if (document.hidden || reading) return;
	reading = true;
	try {
		const rows = await request("/rig/children");
		const next = new Map(rows.map(({ id, title }) => [id, title]));
		if (
			!children ||
			JSON.stringify([...children]) !== JSON.stringify([...next])
		) {
			children = next;
			warn("");
			draw();
		}
	} catch {
		dragging = null;
		clearDrop();
		children = null;
		lastLayout = null;
		for (const lane of lanes.values()) {
			lane.querySelector(".cards").replaceChildren();
			lane.querySelector("span").textContent = "";
		}
		warn("Child pages unavailable. Retrying…");
	} finally {
		reading = false;
	}
}
document.addEventListener("visibilitychange", refreshChildren);
setInterval(refreshChildren, 1500);
refreshChildren();
