const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("diagnostics", {
	loaded: (ok) => ipcRenderer.send("diagnostics:loaded", ok === true),
	snapshot: () => ipcRenderer.invoke("diagnostics:snapshot"),
	dismiss: (id) => ipcRenderer.invoke("diagnostics:dismiss", id),
	openFolder: () => ipcRenderer.invoke("diagnostics:openFolder"),
	retry: () => ipcRenderer.invoke("diagnostics:retry"),
});
contextBridge.exposeInMainWorld("pages", {
	onMachines: (listen) => {
		const changed = (_, state) => listen(state);
		ipcRenderer.on("machinesChanged", changed);
		return () => ipcRenderer.off("machinesChanged", changed);
	},
	machines: () => ipcRenderer.sendSync("machines"),
	machine: (name) => ipcRenderer.send("machine", name),
	preview: (op, value, cwd) => ipcRenderer.invoke("preview", op, value, cwd),
	models: (provider, key) => ipcRenderer.invoke("models", provider, key),
	workspaces: (refresh) => ipcRenderer.invoke("workspaces", refresh),
	copyFolder: (path) => ipcRenderer.invoke("copyFolder", path),
	screenshot: (op, value) => ipcRenderer.invoke("screenshot", op, value),
	copyNodeNumber: (id) => ipcRenderer.invoke("copyNodeNumber", id),
	frame: (action) => ipcRenderer.send("frame", action),
	conversation: (request) => ipcRenderer.invoke("conversation", request),
	refreshNode: (node) => ipcRenderer.invoke("refreshNode", node),
	suggestTitles: (request) => ipcRenderer.invoke("suggestTitles", request),
	organize: (change) => ipcRenderer.invoke("organize", change),
	workLink: (change) => ipcRenderer.invoke("workLink", change),
	journalLinks: (page, rig) => ipcRenderer.invoke("journalLinks", page, rig),
	setJournalLink: (page, change) =>
		ipcRenderer.invoke("journalLinks", page, change),
	journalAuto: (id, change) => ipcRenderer.invoke("journalAuto", id, change),
	journal: (id) => ipcRenderer.invoke("journal", id),
	journalSource: (id, to) => ipcRenderer.invoke("journalSource", id, to),
	journalNow: (id) => ipcRenderer.invoke("journalNow", id),
	usage: (id) => ipcRenderer.invoke("chat", "usage", id),
	act: (id, request) => ipcRenderer.invoke("act", id, request),
	talk: (id, request) => ipcRenderer.invoke("talk", id, request),
	onTalk: (listen) => {
		const signal = (_, news) => listen(news);
		ipcRenderer.on("talkNews", signal);
		return () => ipcRenderer.off("talkNews", signal);
	},
	checkpoint: (id, draft) => ipcRenderer.invoke("checkpoint", id, draft),
	dashboard: () => ipcRenderer.invoke("dashboard"),
	onDashboard: (dirty) => {
		const signal = () => dirty();
		ipcRenderer.on("dashboardChanged", signal);
		return () => ipcRenderer.off("dashboardChanged", signal);
	},
	pilotChange: (request, accept) =>
		ipcRenderer.invoke("pilotChange", request, accept),
	summaries: (enabled) => ipcRenderer.invoke("summaries", enabled),
	pauseWakes: (paused) => ipcRenderer.invoke("pauseWakes", paused),
	dashboardAction: (click) => ipcRenderer.invoke("dashboardAction", click),
	seeHistory: (id) => ipcRenderer.invoke("seeHistory", id),
	snapshot: () => ipcRenderer.invoke("snapshot"),
	onConnection: (connected) => {
		ipcRenderer.on("connection", (_event, ok) => connected(ok));
	},
	onChange: (changed) => {
		ipcRenderer.on("change", (_event, sequence) => changed(sequence));
	},
	list: () => ipcRenderer.invoke("list"),
	note: (owner, edit) => ipcRenderer.invoke("note", owner, edit),
	nodeDraft: (draft) => ipcRenderer.invoke("nodeDraft", draft),
	remember: (layout) => ipcRenderer.invoke("remember", layout),
	change: (request) => ipcRenderer.invoke("change", request),
	create: (request) => ipcRenderer.invoke("create", request),
	nodeGit: (request) => ipcRenderer.invoke("nodeGit", request),
	transferFile: (node, path) => ipcRenderer.invoke("transferFile", node, path),
	nodeFiles: (request) => ipcRenderer.invoke("nodeFiles", request),
	living: (request) => ipcRenderer.invoke("living", request),
	pageHistory: (command) => ipcRenderer.invoke("pageHistory", command),
	save: (page) => ipcRenderer.invoke("save", page),
	onClose: (drain) => {
		ipcRenderer.on("close", async (_, switching) =>
			ipcRenderer.send("drained", await drain(switching)),
		);
		ipcRenderer.send("close-handler");
	},
});

const fixture = process.argv.includes("--rig-app-fixture");
if (fixture || process.argv.includes("--rig-apps")) {
	contextBridge.exposeInMainWorld("localApps", {
		...(fixture
			? {
					lookup: (node) => ipcRenderer.sendSync("app:lookup", node),
					switchTo: (visit, version) =>
						ipcRenderer.send("app:switch", visit, version),
				}
			: {
					catalog: () => ipcRenderer.sendSync("app:catalog"),
					onCatalog: (changed) => {
						const signal = () => changed();
						ipcRenderer.on("app:catalog-changed", signal);
						return () => {
							ipcRenderer.off("app:catalog-changed", signal);
						};
					},
					manage: (operation) => ipcRenderer.invoke("app:manage", operation),
				}),
		mount: (node, visit, receive, selection) => {
			function update(_, token, message) {
				if (token === visit) receive(message);
			}
			ipcRenderer.on("app:update", update);
			ipcRenderer.send("app:mount", node, visit, selection);
			return () => {
				ipcRenderer.off("app:update", update);
				ipcRenderer.send("app:unmount", visit);
			};
		},
		bounds: (visit, rect) => ipcRenderer.send("app:bounds", visit, rect),
		focus: (visit) => ipcRenderer.send("app:focus", visit),
		claim: (visit, key, accepted) =>
			ipcRenderer.sendSync("app:claim", visit, key, accepted),
	});
}
