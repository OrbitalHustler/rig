import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Stamp } from "./date";
import { RowAction } from "./RowAction";
import "./incidents.css";

const components = { desktop: "Desktop", core: "Core", launcher: "Launcher" };
const reasons = {
	process: "Process failed",
	startup: "Startup failed",
	renderer: "Renderer stopped unexpectedly",
	load: "Editor failed to load",
	service: "Service failed",
	interrupted: "Previous run ended without confirmation",
	window: "Window failed",
};

type Snapshot = {
	folder: string;
	warning: boolean;
	incidents: {
		id: string;
		component: keyof typeof components;
		reason: keyof typeof reasons;
		time: number;
		recovered: boolean;
	}[];
};

declare global {
	interface Window {
		diagnostics: {
			loaded(ok: boolean): void;
			snapshot(): Promise<Snapshot>;
			dismiss(id: string): Promise<boolean>;
			openFolder(): Promise<boolean>;
			retry(): Promise<boolean>;
		};
	}
}

export function Incidents({
	loaded,
	openFailed,
}: {
	loaded: boolean;
	openFailed: boolean;
}) {
	const [data, setData] = useState<Snapshot>();
	const [open, setOpen] = useState(false);
	const [error, setError] = useState("");
	const [offline, setOffline] = useState(false);
	const toggle = useRef<HTMLButtonElement>(null);
	const latest = useRef(0);
	const refresh = useCallback(async () => {
		const request = ++latest.current;
		try {
			const next = await window.diagnostics.snapshot();
			if (request !== latest.current) return;
			setOffline(false);
			setData(next);
		} catch {
			if (request === latest.current) setOffline(true);
		}
	}, []);
	useLayoutEffect(() => {
		if (loaded || openFailed) window.diagnostics.loaded(loaded);
		void refresh();
	}, [loaded, openFailed, refresh]);
	useEffect(() => {
		const timer = setInterval(refresh, 2000);
		return () => clearInterval(timer);
	}, [refresh]);

	const items = data?.incidents ?? [];
	const warning = offline || data?.warning;
	if (!items.length && !warning && !error && !open) return null;

	async function act(
		action: () => Promise<boolean>,
		failure: string,
		restore?: HTMLButtonElement,
	) {
		const ok = await action().catch(() => false);
		if (ok && restore && document.activeElement === restore)
			toggle.current?.focus();
		setError(ok ? "" : failure);
		await refresh();
	}

	return (
		<fieldset
			className="incidents"
			aria-label="Diagnostics"
			onBlur={(event) => {
				if (
					event.relatedTarget &&
					!event.currentTarget.contains(event.relatedTarget)
				)
					setOpen(false);
			}}
			onKeyDown={(event) => {
				if (open && event.key === "Escape") {
					event.stopPropagation();
					setOpen(false);
					toggle.current?.focus();
				}
			}}
		>
			<button
				type="button"
				ref={toggle}
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				<span aria-hidden="true" />
				{items.length
					? `${items.length} incident${items.length === 1 ? "" : "s"}`
					: warning || error
						? "Log warning"
						: "Incidents"}
			</button>
			{open && (
				<section aria-label="Incidents">
					<strong>Incidents</strong>
					{warning && (
						<div className="incident-warning">
							Logs may be incomplete.
							<button
								type="button"
								onClick={(event) =>
									void act(
										() => window.diagnostics.retry(),
										"Couldn’t access logs.",
										event.currentTarget,
									)
								}
							>
								Retry
							</button>
						</div>
					)}
					{error && <div role="status">{error}</div>}
					{!items.length && !warning && !error && (
						<p>No remaining incidents.</p>
					)}
					{items.map(({ id, component, reason, time, recovered }) => (
						<div className="incident-row" key={id}>
							<b>{components[component]}</b> · {reasons[reason]}
							<div className="incident-log">{component}.log</div>
							<div>
								{reason === "interrupted" && "Detected "}
								<Stamp at={time} />
							</div>
							<div>
								{recovered ? "Recovered" : "Recovery unconfirmed"}
								<RowAction
									onClick={(event) =>
										void act(
											() => window.diagnostics.dismiss(id),
											"Dismissal unconfirmed. Try again.",
											event.currentTarget,
										)
									}
								>
									Dismiss
								</RowAction>
							</div>
						</div>
					))}
					{data && (
						<div className="incident-folder">
							{data.folder}
							<button
								type="button"
								onClick={() =>
									act(
										() => window.diagnostics.openFolder(),
										"Couldn’t open log folder.",
									)
								}
							>
								Open folder
							</button>
						</div>
					)}
				</section>
			)}
		</fieldset>
	);
}
