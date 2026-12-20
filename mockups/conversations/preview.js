const $ = (s) => document.querySelector(s);
const dialog = $("dialog");
const esc = (value) =>
	String(value)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
// Keep SVG names separate from desktop layout classes.
const icon = (name) =>
	name
		? `<svg class="icon-${name}" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`
		: "";
const btn = (action, name, text = "", title = "", cls = "", attrs = "") =>
	`<button data-do="${action}" class="${cls}" ${title ? `title="${esc(title)}" aria-label="${esc(title)}"` : ""} ${attrs}>${icon(name)}${text}</button>`;
const modes = {
	list: "Compact list",
	panel: "Right panel",
	inline: "Inline blocks",
};
const labels = {
	ask: "Needs you",
	active: "Working",
	done: "Complete",
	eye: "Watching",
	paused: "Paused",
};
let [mode, scenario] = location.hash.slice(1).split("/");
if (!Object.hasOwn(modes, mode)) mode = "list";
let busy = scenario === "busy",
	panel = true,
	expanded = 0,
	all = false,
	folded = false,
	drawer = false;
let current = 4,
	tabs = [2, 4, 9],
	visits = [2, 4],
	pos = 1;
const closed = new Set([5, 7, 13]);
const visible = (c) => busy || !c.future;
const nameOf = (id) => esc(byId(id).title || "Untitled");
const parentOf = (id) => byId(id).owner || id;
const ancestry = (id) => (id ? [...ancestry(page(id).parent), id] : []);
const family = (c) =>
	chats.filter((x) => visible(x) && (x.source === c.id || x.id === c.source));
function tree(parent = 0, depth = 0) {
	return pages
		.filter((p) => p.parent === parent)
		.map(({ id }) => {
			const branch = pages.some((p) => p.parent === id),
				open = !closed.has(id);
			return `<div class="row" style="padding-left:min(${depth * 14}px,32%)">
 ${branch ? btn(`fold:${id}`, "chevron", "", open ? `Collapse ${page(id).title}` : `Expand ${page(id).title}`, "fold", `aria-expanded="${open}"`) : '<span class="fold"></span>'}
 ${btn(`go:${id}`, "page", `<span>${nameOf(id)}</span>`, "", "page", parentOf(current) === id ? 'aria-current="page"' : "")}
 ${btn(`create:${id}`, "child", "", "Add child", "add")}</div>${branch && open ? tree(id, depth + 1) : ""}`;
		})
		.join("");
}
function chrome() {
	const route = ancestry(parentOf(current));
	if (page(current)) route.pop();
	return `<div class="tabline"><div class="tabs">${tabs
		.map(
			(id) => `<div class="tab ${id === current ? "current" : ""}">
 ${btn(`go:${id}`, page(id) ? "page" : "chat", `<span>${nameOf(id)}</span>`)}
 ${btn(`close:${id}`, "close", "", `Close ${byId(id).title || "Untitled"}`)}</div>`,
		)
		.join("")}</div>
 ${btn(`create:${page(parentOf(current)).parent}`, "plus", "", "New sibling page", "new-tab")}</div>
 <div class="location">${btn("drawer", "list", "", "Toggle pages", "mobile")}
 ${btn("back", "back", "", "Back", "", pos ? "" : "disabled") + btn("forward", "forward", "", "Forward", "", pos < visits.length - 1 ? "" : "disabled")}
 <div class="crumb"><span>${route.map(nameOf).join("　›　")}${route.length ? "　›" : ""}</span><b>${nameOf(current)}</b></div>
 ${btn("search", "search", "<span>Quick open</span><kbd>Ctrl K</kbd>", "Quick open")}
 ${mode === "panel" && page(current) ? btn("togglePanel", "panel", !panel && questions().length ? `<b>${questions().length}</b>` : "", panel ? "Hide conversations" : "Show conversations", panel ? "on" : "") : ""}</div>`;
}
const local = () =>
	chats.filter((c) => visible(c) && c.owner === parentOf(current));
const questions = () => local().filter((c) => c.state === "ask");
const watcher = (c) => ["eye", "paused"].includes(c.state);
const status = (c) =>
	`<span class="state ${c.state}">${icon(watcher(c) ? "eye" : c.state)}${labels[c.state]}</span>`;
const result = (c) =>
	c.result
		? btn(
				`result:${c.id}`,
				"page",
				esc(c.result[0]),
				`Open ${c.result[0]}`,
				"result",
			)
		: "";
function stats() {
	const n = questions().length,
		w = local().filter(watcher).length;
	return `<span class="stats">${n ? `<b>${n} question${n === 1 ? "" : "s"}</b>` : ""}${w ? `<span>${w} watcher${w === 1 ? "" : "s"}</span>` : ""}</span>`;
}
function heading() {
	return `<div class="heading">
 ${btn("foldlist", mode === "inline" ? "chat" : "chevron", `Conversations <span>${local().length}</span>`, "", folded ? "" : "unfold")}
 ${stats()}<i></i>
 ${mode === "inline" && local().length ? btn("foldlist", "", "View all", "", "blue") : ""}
 ${btn("new", "plus", "New", "New conversation", "blue")}
 ${mode === "panel" ? btn("togglePanel", "close", "", "Collapse panel") : ""}</div>`;
}
function composer(c) {
	return `<div class="composer"><textarea rows="2" aria-label="Quick reply" placeholder="Reply to ${esc(c.title)}…" data-draft="${c.id}">${esc(c.draft)}</textarea>${btn(`send:${c.id}`, "up", "", "Send simulated reply (Ctrl+Enter)", "send", c.draft.trim() ? "" : "disabled")}</div>`;
}
function row(c) {
	const id = c.id,
		open = expanded === id;
	const links = family(c).length;
	return `<section data-chat="${id}" class="item ${open ? "selected" : ""} ${c.state}">
 <div class="summary">
 ${btn(`go:${id}`, "", `<strong>${esc(c.title)}</strong><small>${c.provider} #${id - 100}</small>`, `Open ${c.title}`, "topic")}
 ${status(c)}
 <i></i>
 ${links ? btn(`links:${id}`, "branch", links, `Linked conversations for ${c.title}`, "links") : ""}
 ${btn(`reply:${id}`, "reply", "", `Quick reply to ${c.title}`, open ? "blue" : "")}
 ${btn(`menu:${id}`, "more", "", `Actions for ${c.title}`)}</div>
 <div class="update">${btn(`go:${id}`, "", esc(watcher(c) ? `Source · ${byId(c.source).title}` : c.update), "", "snippet")}
 ${result(c)}</div>
 ${open ? `<div class="quick">${c.messages.length ? `<p>You · ${esc(c.messages.at(-1))}</p>` : ""}${composer(c)}</div>` : ""}
 </section>`;
}

function collection() {
	const list = local();
	const top = list
		.filter((c) => !watcher(c))
		.sort((a, b) => Number(b.state === "ask") - Number(a.state === "ask"));
	const limit = mode === "panel" ? 6 : 3;
	const shown = all ? top : top.slice(0, limit);
	const more = list.filter((c) => !shown.includes(c));
	const count = more.filter((c) => c.result).length;
	const hidden = more.every(watcher)
		? more.length === 1
			? "watcher"
			: "watchers"
		: "more";
	const summary =
		"Show " +
		more.length +
		" " +
		hidden +
		(count ? ` · ${count} published result${count === 1 ? "" : "s"}` : "");
	return `<div class="collection">${heading()}${
		folded
			? ""
			: `<div class="items">${shown.map(row).join("")}
 ${all ? more.map(row).join("") : ""}
 ${all || more.length ? btn("all", "chevron", all ? "Show fewer" : summary, "", `expand ${all ? "unfold" : ""}`) : ""}</div>`
	}</div>`;
}
function note(p) {
	const inline = mode === "inline",
		list = local();
	return `<div class="paper"><input aria-label="Page title" placeholder="Untitled" value="${esc(p.title)}">
 ${mode === "list" ? collection() : inline ? heading() : ""}
 <div class="editor"><div class="cm-scroller"><div class="cm-content">
 ${p.notes
		.map(
			(
				text,
				i,
			) => `<div role="textbox" aria-label="Markdown ${i + 1}" contenteditable="plaintext-only" data-note="${i}" spellcheck="false">${esc(text)}</div>
 ${
		inline && !folded
			? list
					.filter((c) => c.id === [102, 101][i])
					.map(row)
					.join("")
			: ""
 }`,
		)
		.join("")}
 </div></div></div></div>
 ${mode === "panel" && panel ? `<div class="rail">${collection()}</div>` : ""}`;
}
function message(author, text, id) {
	return `<article><div class="line"><strong>${esc(author)}</strong><i></i>${id ? btn(`investigate:${id}`, "branch", "", "Investigate this message") : ""}</div><div class="prose">${esc(text)}</div></article>`;
}
function thread(c) {
	return `<div class="thread" data-chat="${c.id}"><div class="line">${btn(`go:${c.owner}`, "back", nameOf(c.owner))}<i></i>${btn(`terminal:${c.id}`, "term", "Herdr") + btn(`menu:${c.id}`, "more", "", `Actions for ${c.title}`)}</div>
 <h1>${esc(c.title)}</h1><div class="line">${status(c)} ${c.provider} #${c.id - 100} ${result(c)}</div>
 <div class="line">${btn(`links:${c.id}`, "branch", `Linked · ${family(c).length}`)}${btn(`watch:${c.id}`, "eye", "Add watcher")}</div>
 <div class="history">${message("You", c.prompt || `Check ${c.title.toLowerCase()} for the session fix.`)}
 ${c.context ? message(c.provider, c.context) : ""}
 ${message(c.provider, c.original || c.update, c.id)}
 ${c.messages.map((m) => message("You", m)).join("")}
 ${c.messages.length ? "<p>Delivered · Simulation</p>" : ""}</div>${composer(c)}</div>`;
}
function render() {
	const offsets = ["nav", ".cm-scroller", ".items", ".history"].map((s) => [
		s,
		$(s)?.scrollTop || 0,
	]);
	document.body.className = mode + (drawer ? " drawer" : "");
	const p = page(current);
	$(".layout").innerHTML =
		`<aside><header>${icon("rig")}Rig<i></i>${btn("drawer", "close", "", "Close pages", "mobile")}</header>
 <div class="label">Pages ${btn("create:0", "plus", "", "New page")}</div><nav>${tree()}</nav></aside>
 <main>${chrome()}<div class="document">${p ? note(p) : thread(byId(current))}</div>
 <footer>${icon("saved")}In memory<span>${p ? "Markdown" : "Conversation"}</span></footer></main>`;
	$("#lab").innerHTML = `<strong>Local prototype</strong><div>${Object.entries(
		modes,
	)
		.map(([m, label]) => btn(m, m, label, "", mode === m ? "on" : ""))
		.join("")}</div>
 <div>${btn("today", "", "Today", "", busy ? "" : "on") + btn("busy", "", "Future · busy", "", busy ? "on" : "")}</div>${btn("reset", "reset", "", "Reset demo")}`;
	for (const [s, y] of offsets) if ($(s)) $(s).scrollTop = y;
	$(".tab.current").scrollIntoView({ inline: "nearest" });
	history.replaceState(null, "", `#${mode}/${busy ? "busy" : "today"}`);
}

function show(title, body) {
	dialog.removeAttribute("style");
	dialog.className = "finder";
	dialog.innerHTML = `<div class="line"><h1>${esc(title)}</h1><i></i>${btn("dismiss", "close", "", "Close")}</div>${body}`;
	dialog.showModal();
}
function browse(list) {
	return `<div class="matches">${list.map((c) => btn(`go:${c.id}`, page(c.id) ? "page" : "chat", `<span>${nameOf(c.id)}</span>${c.provider ? status(c) : ""}`)).join("")}</div>`;
}
function details(c) {
	const links = family(c);
	show(
		c.title,
		`<div class="line">${status(c)} ${c.provider} #${c.id - 100} ${result(c)}</div>
 <p>${esc(c.update)}</p>
 ${c.source ? `<h3>${watcher(c) ? "Watches" : "Linked from"}</h3>${browse([byId(c.source)])}` : ""}
 ${watcher(c) ? `<p>Read source messages only · No file access<br>Wake after each completed turn<br>Last run · ${c.fresh ? "Waiting for first turn" : c.result ? "10:25 · Journal updated" : "10:25 · No changes"}</p>${btn(`pause:${c.id}`, "eye", c.state === "paused" ? "Resume watcher" : "Pause watcher", "", "blue")}` : ""}
 ${links.some((x) => x.source === c.id) ? `<h3>Linked agents</h3>${browse(links.filter((x) => x.source === c.id))}` : ""}
 <div class="line">${btn(`go:${c.id}`, "chat", "Open") + btn(`watch:${c.id}`, "eye", "Add watcher") + btn(`investigate:${c.id}`, "branch", "Investigate")}</div>`,
	);
}
function menu(c, x, y) {
	dialog.className = "commands";
	dialog.innerHTML = [
		["go", "chat", "Open in tab"],
		["reply", "reply", "Quick reply"],
		["terminal", "term", "Open in Herdr"],
		["links", "branch", "Inspect links"],
		["investigate", "search", "Investigate message"],
		["watch", "eye", "Add watcher"],
		...(watcher(c)
			? [
					[
						"pause",
						"eye",
						c.state === "paused" ? "Resume watcher" : "Pause watcher",
					],
				]
			: []),
	]
		.map(([a, i, t]) => btn(`${a}:${c.id}`, i, t))
		.join("");
	dialog.showModal();
	dialog.style.left = `${Math.max(0, Math.min(x, innerWidth - dialog.offsetWidth - 8))}px`;
	dialog.style.top = `${Math.max(0, Math.min(y, innerHeight - dialog.offsetHeight - 8))}px`;
}
function navigate(id, record = true) {
	if (!tabs.includes(id)) tabs.push(id);
	if (record && current !== id) {
		visits.splice(++pos, Infinity, id);
	}
	current = id;
	drawer = false;
	expanded = 0;
	folded = false;
	all = false;
	for (const ancestor of ancestry(parentOf(id)).slice(0, -1))
		closed.delete(ancestor);
	render();
	if ($(".history")) $(".history").scrollTop = $(".history").scrollHeight;
	if ($(".cm-scroller")) $(".cm-scroller").scrollTop = page(id).offset || 0;
	$(".page[aria-current]")?.scrollIntoView({ block: "nearest" });
}
function focusReply(id) {
	const field = $(`[data-draft="${id}"]`);
	field?.focus();
	field?.scrollIntoView({ block: "nearest" });
}
function act(action, e) {
	const [a, raw] = action.split(":"),
		id = Number(raw),
		c = byId(id);
	const field = dialog.querySelector("input")?.value.trim();
	const role = dialog.querySelector("select")?.value;
	const rect = e?.target.closest("button")?.getBoundingClientRect();
	dialog.close();
	dialog.removeAttribute("style");
	dialog.replaceChildren();
	if (Object.hasOwn(modes, a)) {
		mode = a;
		panel = true;
		folded = false;
		expanded = 0;
		all = false;
		if (!page(current)) return navigate(parentOf(current));
	} else
		switch (a) {
			case "today":
			case "busy":
				busy = a === "busy";
				all = false;
				expanded = 0;
				folded = false;
				tabs = tabs.filter((x) => visible(byId(x)));
				if (!visible(byId(current))) current = parentOf(current);
				if (!tabs.includes(current)) tabs.push(current);
				visits = [current];
				pos = 0;
				break;
			case "reset":
				location.reload();
				return;
			case "drawer":
				drawer = !drawer;
				break;
			case "togglePanel":
				panel = !panel;
				folded = false;
				break;
			case "foldlist":
				if (mode === "inline")
					return show(
						"Page conversations",
						`<div class="library">${local()
							.sort(
								(x, y) => Number(y.state === "ask") - Number(x.state === "ask"),
							)
							.map(row)
							.join("")}</div>`,
					);
				folded = !folded;
				break;
			case "all":
				all = !all;
				break;
			case "fold":
				if (closed.has(id)) closed.delete(id);
				else closed.add(id);
				break;
			case "create": {
				const p = { id: -pages.length, parent: id, title: "", notes: [""] };
				pages.push(p);
				navigate(p.id);
				$(".paper input").focus();
				return;
			}
			case "go":
				return navigate(id);
			case "back":
				if (pos) navigate(visits[--pos], false);
				return;
			case "forward":
				if (pos < visits.length - 1) navigate(visits[++pos], false);
				return;
			case "close":
				tabs = tabs.filter((t) => t !== id);
				if (current === id) return navigate(tabs.at(-1) || (id === 4 ? 2 : 4));
				break;
			case "search":
				show(
					"Quick open",
					'<div class="query"><input placeholder="Find pages and conversations" aria-label="Search"></div><div id="results"></div>',
				);
				dialog.querySelector("input").oninput = (event) =>
					($("#results").innerHTML = browse(
						[...pages, ...chats.filter(visible)].filter((x) =>
							x.title.toLowerCase().includes(event.target.value.toLowerCase()),
						),
					));
				dialog.querySelector("input").dispatchEvent(new Event("input"));
				dialog.querySelector("input").focus();
				return;
			case "menu":
				return menu(c, rect.left, rect.bottom);
			case "links":
				return details(c);
			case "pause":
				c.state = c.state === "eye" ? "paused" : "eye";
				render();
				return details(c);
			case "terminal":
				return show(
					"Herdr · Simulated terminal",
					`<pre>Rig #${id - 100} · ${nameOf(c.owner)}\n${c.provider} / ${nameOf(id)}\n\n› ${esc(c.update)}\n\n${c.messages.map(esc).join("\n")}</pre>${btn(`go:${id}`, "chat", "Return to conversation")}`,
				);
			case "result":
				return show(
					c.result[0],
					`<p>Published ${c.result[1]} · ${nameOf(id)}</p><pre>${esc(c.result[2])}</pre>${btn(`go:${id}`, "chat", "Open conversation", "", "blue")}`,
				);
			case "reply":
				if (current !== id) {
					if (
						mode === "inline" &&
						!document.querySelector(`.paper [data-chat="${id}"]`)
					)
						show(c.title, `<p>${esc(c.update)}</p>${composer(c)}`);
					else {
						expanded = expanded === id ? 0 : id;
						render();
					}
				}
				focusReply(id);
				return;
			case "send": {
				if (!c.draft.trim()) return;
				c.messages.push(c.draft.trim());
				c.draft = "";
				if (!watcher(c)) {
					c.original ??= c.update;
					c.update = "Reply delivered · Waiting for a response";
					c.state = "active";
				}
				expanded = 0;
				render();
				const receipt = document.createElement("output");
				receipt.textContent = `Simulated reply delivered to ${c.title}`;
				$("footer").querySelector("span").before(receipt);
				if ($(".history")) $(".history").scrollTop = $(".history").scrollHeight;
				return;
			}
			case "new":
			case "investigate":
			case "watch": {
				const watch = a === "watch";
				show(
					watch
						? "Add watcher"
						: c
							? "Investigate message"
							: "New conversation",
					`${c ? `<p>${nameOf(id)}</p><blockquote>${esc(c.original || c.update)}</blockquote>` : ""}
 <select aria-label="Role or provider">${(watch ? ["Journal keeper", "Silent reviewer"] : ["Codex", "Claude"]).map((v) => `<option>${v}</option>`).join("")}</select>
 <div class="query"><input aria-label="Instructions" placeholder="${watch ? "Instructions" : "What should the agent investigate?"}" value="${watch ? "Record decisions and skip routine updates." : ""}"></div>
 <p>${watch ? "After each turn · Read source messages only" : c ? "Selected message only" : "No notes shared"} · Local simulation</p>
 ${btn((watch ? "attach:" : "start:") + (id || 0), "plus", watch ? "Add watcher" : "Start conversation", "", "blue")}`,
				);
				const input = dialog.querySelector("input");
				input.oninput = () =>
					(dialog.lastElementChild.disabled = !input.value.trim());
				input.oninput();
				input.focus();
				if (watch)
					dialog.querySelector("select").onchange = (event) => {
						input.value =
							event.target.value === "Silent reviewer"
								? "Flag regressions with evidence."
								: "Record decisions and skip routine updates.";
						input.oninput();
					};
				return;
			}
			case "start":
			case "attach": {
				const watch = a === "attach";
				const created = add(
					watch ? role : field,
					watch ? "Claude" : role,
					watch ? "eye" : "active",
					watch ? field : "Reviewing the request.",
					{
						owner: parentOf(current),
						source: id,
						future: c?.future,
						fresh: true,
						prompt: field,
						context: c && !watch ? c.original || c.update : "",
					},
				);
				if (watch) {
					render();
					return details(created);
				}
				return navigate(created.id);
			}
			default:
				return;
		}
	render();
}
document.onclick = (e) => {
	if (e.target === dialog) {
		const r = dialog.getBoundingClientRect();
		if (
			e.clientX < r.left ||
			e.clientX > r.right ||
			e.clientY < r.top ||
			e.clientY > r.bottom
		)
			dialog.close();
		return;
	}
	const b = e.target.closest("[data-do]");
	if (b) act(b.dataset.do, e);
};
document.oncontextmenu = (e) => {
	const article = e.target.closest("article")?.querySelector("button");
	const item = e.target.closest("[data-chat]");
	if (
		!item ||
		e.target.closest("textarea") ||
		(e.target.closest("article") && !article)
	)
		return;
	e.preventDefault();
	if (article) return act(article.dataset.do, e);
	dialog.close();
	menu(byId(+item.dataset.chat), e.clientX, e.clientY);
};
document.oninput = ({ target: t }) => {
	if (t.dataset.draft) {
		byId(+t.dataset.draft).draft = t.value;
		t.nextElementSibling.disabled = !t.value.trim();
	}
	if (t.hasAttribute("data-note"))
		// biome-ignore lint/performance/useDomNodeTextContent: Preserve line breaks from the editable Markdown surface.
		page(current).notes[t.dataset.note] = t.innerText;
	if (t.matches(".paper input")) {
		page(current).title = t.value;
		for (const node of document.querySelectorAll(
			".page[aria-current] span,.tab.current span,.crumb b",
		))
			node.textContent = t.value || "Untitled";
	}
};
document.addEventListener(
	"scroll",
	(e) => {
		if (e.target.matches?.(".cm-scroller") && page(current))
			page(current).offset = e.target.scrollTop;
	},
	true,
);
document.onkeydown = (e) => {
	if (e.isComposing) return;
	if (e.key === "Enter" && e.target.matches(".paper input")) {
		e.preventDefault();
		$("[data-note]").focus();
	}
	if (e.key === "Enter" && e.ctrlKey && e.target.dataset.draft) {
		e.preventDefault();
		if (e.target.value.trim()) act(`send:${e.target.dataset.draft}`, e);
		return;
	}
	if (e.key === "Enter" && dialog.open && e.target.matches("input"))
		dialog.querySelector(".matches button,.blue")?.click();
	if (dialog.open) return;
	if (e.ctrlKey && e.key === "k") {
		e.preventDefault();
		act("search", e);
	}
	if (e.key === "Escape" && (drawer || expanded)) {
		drawer = false;
		expanded = 0;
		render();
	}
};
render();
