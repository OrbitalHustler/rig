const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("diagnostics", {
	loaded: (ok) => ipcRenderer.send("diagnostics:loaded", ok === true),
	snapshot: () => ipcRenderer.invoke("diagnostics:snapshot"),
	dismiss: (id) => ipcRenderer.invoke("diagnostics:dismiss", id),
	openFolder: () => ipcRenderer.invoke("diagnostics:openFolder"),
	retry: () => ipcRenderer.invoke("diagnostics:retry"),
});
contextBridge.exposeInMainWorld("pages", {
	conversation: (request) => ipcRenderer.invoke("conversation", request),
	notify: (request) => ipcRenderer.invoke("notify", request),
	watches: () => ipcRenderer.invoke("watches"),
	journalLinks: (page, rig) => ipcRenderer.invoke("journalLinks", page, rig),
	setJournalLink: (page, change) =>
		ipcRenderer.invoke("journalLinks", page, change),
	journalAuto: (id, change) => ipcRenderer.invoke("journalAuto", id, change),
	journal: (id) => ipcRenderer.invoke("journal", id),
	journalSource: (id, to) => ipcRenderer.invoke("journalSource", id, to),
	journalNow: (id) => ipcRenderer.invoke("journalNow", id),
	usage: (id) => ipcRenderer.invoke("chat", "usage", id),
	saveChat: (id, text) => ipcRenderer.invoke("chatRecovery", id, text),
	recoverChat: (id) => ipcRenderer.invoke("chatRecovery", id),
	discardChat: (id, client, text) =>
		ipcRenderer.invoke("chatRecovery", id, { client, text }),
	readChat: (id) => ipcRenderer.invoke("chat", "read", id),
	sendChat: (id, client, text) =>
		ipcRenderer.invoke("chat", "send", id, client, text),
	activity: (page) => ipcRenderer.invoke("activity", page),
	checkpoint: (id, draft) => ipcRenderer.invoke("checkpoint", id, draft),
	dashboard: () => ipcRenderer.invoke("dashboard"),
	onDashboard: (dirty) => {
		const signal = () => dirty();
		ipcRenderer.on("dashboardChanged", signal);
		return () => ipcRenderer.off("dashboardChanged", signal);
	},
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
	remember: (layout) => ipcRenderer.invoke("remember", layout),
	change: (request) => ipcRenderer.invoke("change", request),
	create: (request) => ipcRenderer.invoke("create", request),
	pageHistory: (command) => ipcRenderer.invoke("pageHistory", command),
	save: (page) => ipcRenderer.invoke("save", page),
	onClose: (drain) => {
		ipcRenderer.on("close", async () =>
			ipcRenderer.send("drained", await drain()),
		);
		ipcRenderer.send("close-handler");
	},
});
