import type { Click, DashboardSnapshot, SeeBridge } from "./contract";
import { reasonText } from "./groups";

// Subscribe first. A burst during a read requires only one follow-up.
export function watch<T>(
	subscribe: SeeBridge["onDashboard"],
	read: () => Promise<T | undefined>,
	publish: (value?: T) => void,
) {
	let disposed = false,
		reading = false,
		dirty = false;
	let retry: number | undefined;
	async function refresh() {
		if (disposed) return;
		dirty = true;
		if (reading) return;
		reading = true;
		clearTimeout(retry);
		while (dirty && !disposed) {
			dirty = false;
			const result = await read().catch(() => undefined);
			if (disposed) return;
			publish(result);
			if (!result && !dirty) retry = window.setTimeout(refresh, 2000);
		}
		reading = false;
	}
	const stop = subscribe(refresh);
	void refresh();
	return {
		refresh,
		stop() {
			disposed = true;
			clearTimeout(retry);
			stop();
		},
	};
}

// One per window. Only a read can change a row.
export class See {
	private saved: DashboardSnapshot | null = null;
	get snapshot(): DashboardSnapshot | null {
		const snapshot = this.saved;
		const pending = snapshot?.launching;
		if (!snapshot || !pending) return snapshot;
		// An unbound reservation is still in progress only in the desktop
		// that holds its launch request. A restart cannot assume success.
		return {
			...snapshot,
			rows: snapshot.rows.map((r) =>
				pending[r.id] && this.starting(pending[r.id])
					? {
							...r,
							section: "Working",
							activity: "Working",
							reason: "Starting",
						}
					: r,
			),
		};
	}
	available = true;
	private reader?: ReturnType<typeof watch>;
	private pending = new Map<string, ReturnType<SeeBridge["dashboardAction"]>>();
	constructor(
		private bridge: SeeBridge,
		private render: () => void,
		private starting: (key: string) => boolean = () => false,
	) {
		this.connect(true);
	}
	connect(online: boolean) {
		this.reader?.stop();
		this.available = online && !this.snapshot;
		this.reader = online
			? watch(this.bridge.onDashboard, this.bridge.dashboard, (next) => {
					if (next) this.saved = next;
					this.available = !!next;
					this.render();
				})
			: undefined;
	}
	status(number: number | null) {
		const id = String(number);
		if (!this.available) return "Unavailable";
		if (!this.snapshot) return "Checking";
		const row = this.snapshot.rows.find((r) => r.id === id);
		if (
			row &&
			(row.reason === "Starting" ||
				row.reason === "Launch unconfirmed" ||
				row.reason === "Cannot start delivery. Rig will retry" ||
				row.reason === "Check delivery")
		)
			return reasonText(row);
		if (!this.snapshot.checkedIds.includes(id)) return "Not checked";
		return row ? reasonText(row) : "Idle";
	}
	refresh() {
		return this.reader?.refresh();
	}
	async pilotChange(request: string, accept: boolean) {
		try {
			return await this.bridge.pilotChange(request, accept);
		} catch {
			return "unknown" as const;
		} finally {
			void this.reader?.refresh();
		}
	}
	async summaries(enabled: boolean) {
		try {
			return await this.bridge.summaries(enabled);
		} catch {
			return "unknown" as const;
		} finally {
			await this.reader?.refresh();
		}
	}
	async pauseWakes(paused: boolean) {
		try {
			return await this.bridge.pauseWakes(paused);
		} catch {
			return "unknown";
		} finally {
			void this.reader?.refresh();
		}
	}
	async act(click: Click) {
		const key = JSON.stringify(click);
		const sent = this.pending.get(key);
		if (sent) return sent;
		if (!this.available) return "unknown" as const;
		const result = this.send(click);
		this.pending.set(key, result);
		try {
			return await result;
		} finally {
			this.pending.delete(key);
			void this.reader?.refresh();
		}
	}
	private async send(click: Click) {
		try {
			return await this.bridge.dashboardAction(click);
		} catch {
			return "unknown" as const;
		}
	}
}
