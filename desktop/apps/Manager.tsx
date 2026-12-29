import { useLayoutEffect, useRef, useState } from "react";
import { Summary } from "../summary";

type Release = {
	id: string;
	name: string;
	version: string;
	format: number;
	command?: string[] | null;
	approved: boolean;
};
type Selection = {
	app: string;
	version: string;
	node: number;
	default: "notes" | "app";
	revision: number;
};
type Change = Selection & { kind: "attach" | "detach" | "default" | "switch" };
export type Catalog = {
	generation: string;
	suspended?: number[];
	releases: Release[];
	instances: (Selection & { id: string; attached: boolean })[];
	pending: (Change & { requestId: string })[];
	revisions: Record<string, number>;
	error?: string;
};
type Operation =
	| ({ action: "request" } & Change)
	| { action: "approve"; app: string; version: string }
	| { action: "reject"; requestId: string };

export type Management = {
	catalog(): Catalog | null;
	onCatalog(changed: () => void): () => void;
	manage(operation: Operation): Promise<{ error?: string }>;
};

const apps = window.localApps;
const manager = apps && "catalog" in apps ? apps : undefined;

export function useCatalog(enabled: boolean) {
	const bridge = enabled ? manager : undefined;
	const [catalog, update] = useState(() => bridge?.catalog());
	useLayoutEffect(() => {
		if (!bridge) return;
		const refresh = () => update(bridge.catalog());
		const stop = bridge.onCatalog(refresh);
		// Cover changes between first render and subscription.
		refresh();
		return stop;
	}, [bridge]);
	return catalog;
}

export function appError(catalog: Catalog | null | undefined, node: number) {
	return catalog?.suspended && !catalog.suspended.includes(node)
		? undefined
		: catalog?.error;
}

export function attached(catalog: Catalog, node: number) {
	if (catalog.suspended?.includes(node)) return;
	return catalog.instances.find((i) => i.node === node && i.attached);
}

export function releaseOf(releases: Release[], selection: Selection) {
	return releases.find(
		(r) => r.id === selection.app && r.version === selection.version,
	);
}

type Props = { catalog: Catalog | null; node: number };

export function AppAction({ catalog, node }: Props) {
	const [open, show] = useState(false);
	const pending = catalog?.pending.some((p) => p.node === node);
	const current = catalog && attached(catalog, node);
	const alternatives =
		current &&
		catalog.releases.some(
			(r) => r.id === current.app && r.version !== current.version,
		);
	const hint = pending
		? "App request pending"
		: alternatives
			? "Other versions available"
			: "Manage node apps";
	return (
		<>
			<button
				type="button"
				aria-haspopup="dialog"
				title={hint}
				aria-description={hint}
				className="app-action"
				onClick={() => show(true)}
			>
				Apps
				{(pending || alternatives) && (
					<span aria-hidden="true" data-pending={!!pending} />
				)}
			</button>
			{open && (
				<Manager catalog={catalog} node={node} close={() => show(false)} />
			)}
		</>
	);
}

function key(release: Release) {
	return `${release.id}@${release.version}`;
}

function Manager({ catalog, node, close }: Props & { close: () => void }) {
	const dialog = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const el = dialog.current;
		el?.showModal();
		return () => el?.close();
	}, []);

	const issue = appError(catalog, node);
	const [busy, submitting] = useState(false);
	const [error, fail] = useState("");
	async function send(operation: Operation) {
		if (busy || !manager) return;
		submitting(true);
		fail("");
		try {
			const result = await manager.manage(operation);
			if (result.error) fail(result.error);
		} catch {
			fail(
				"Rig lost the reply. Check the current app status before trying again.",
			);
		} finally {
			submitting(false);
		}
	}

	const pending = catalog?.pending.find((p) => p.node === node);
	const revision = catalog?.revisions[node] ?? 0;
	return (
		<dialog
			className="app-manager"
			ref={dialog}
			aria-label="Node apps"
			onCancel={(e) => {
				e.preventDefault();
				close();
			}}
		>
			<header>
				<strong>Apps on node #{node}</strong>
				<button type="button" onClick={close}>
					Close
				</button>
			</header>
			<div className="app-settings">
				{!catalog ? (
					<div role="status">
						App catalog unavailable. You can keep editing the note.
					</div>
				) : (
					<>
						{/* A click in progress must never target a different decision. */}
						{catalog.releases.length ? (
							<Settings
								key={`${revision}/${pending?.requestId ?? ""}`}
								catalog={catalog}
								pending={pending}
								node={node}
								disabled={busy || !!issue}
								send={send}
								clearError={() => fail("")}
							/>
						) : (
							<div>No installed apps.</div>
						)}
						<div className="app-source">
							Install local bundles with{" "}
							<code>rig app install BUNDLE --profile PROFILE</code>.
						</div>
					</>
				)}
			</div>
			{busy && <div role="status">Waiting for confirmation…</div>}
			{(error || issue) && <div role="alert">{error || issue}</div>}
		</dialog>
	);
}

function Settings({
	catalog,
	pending,
	node,
	disabled,
	send,
	clearError,
}: {
	catalog: Catalog;
	pending?: Catalog["pending"][number];
	node: number;
	disabled: boolean;
	send: (operation: Operation) => Promise<void>;
	clearError: () => void;
}) {
	const current = attached(catalog, node);
	const releases = catalog.releases.filter(
		(r) => !current || current.app === r.id,
	);
	// Keep the chosen identity when another client installs a release
	// earlier in the list. Read approval from the live catalog.
	const initial = pending ?? current;
	const [choice, choose] = useState(() =>
		key((initial && releaseOf(releases, initial)) ?? releases[0]),
	);
	const selected = releases.find((r) => key(r) === choice);
	if (!selected) return null;
	const retained = catalog.instances.find(
		(i) => i.node === node && i.app === selected.id && !i.attached,
	);
	const matching = catalog.pending.filter(
		(p) => p.app === selected.id && p.version === selected.version,
	);
	const previous = current ?? retained;
	const incompatible =
		previous && releaseOf(releases, previous)?.format !== selected.format;
	const opening = previous?.default ?? "app";
	function request(kind: Change["kind"], target: Release | Selection) {
		void send({
			action: "request",
			kind,
			node,
			app: "app" in target ? target.app : target.id,
			version: target.version,
			default:
				kind !== "default" ? opening : opening === "app" ? "notes" : "app",
			revision: catalog.revisions[node] ?? 0,
		});
	}

	return (
		<>
			{current && (
				<div className="app-current">
					<strong>
						{current.app} · v{current.version}
					</strong>
					<span>
						Opens {current.default === "app" ? "the app" : "Note"} by default
					</span>
					{!pending && (
						<div className="app-actions">
							<button
								type="button"
								disabled={disabled}
								onClick={() => request("default", current)}
							>
								Open {current.default === "app" ? "Note" : "app"} by default
							</button>
							<button
								type="button"
								disabled={disabled}
								onClick={() => request("detach", current)}
							>
								Detach
							</button>
							<span>Detaching keeps this node’s app data.</span>
						</div>
					)}
				</div>
			)}
			{pending && (
				<div role="status">
					Pending {pending.kind} · {pending.app} v{pending.version} · Opens{" "}
					{pending.default === "app" ? "the app" : "Note"} by default
				</div>
			)}
			{!pending && (
				<label>
					{current ? "App version" : "Installed release"}
					<select
						disabled={disabled}
						value={choice}
						onChange={(event) => {
							choose(event.target.value);
							clearError();
						}}
					>
						{releases.map((r) => (
							<option key={key(r)} value={key(r)}>
								{r.name} · v{r.version}
								{r.version === current?.version ? " (current)" : ""}
							</option>
						))}
					</select>
				</label>
			)}

			<div className="app-release">
				<strong>
					{selected.id} · v{selected.version}
				</strong>
				<span>
					Data format {selected.format} ·{" "}
					{selected.approved ? "Approved" : "Needs approval"}
				</span>
				{selected.command ? (
					<>
						Backend command
						<code>{JSON.stringify(selected.command)}</code>
					</>
				) : (
					"Static app without a backend"
				)}
			</div>
			<details>
				<Summary>Installed bundle in this profile</Summary>
				<code>
					apps/{catalog.generation}/versions/{selected.id}/{selected.version}
				</code>
			</details>
			{incompatible ? (
				<div role="status">
					This release uses a different data format. Choose a compatible version
					to keep this node’s data.
				</div>
			) : (
				<>
					{retained && (
						<div>
							Reattaching uses this node’s saved data from v{retained.version}.
						</div>
					)}
					{!selected.approved && (
						<div className="app-trust">
							Only approve code you trust. This release can run with full access
							to your files and local account on every node.
							{!!matching.length && (
								<div>
									Approval also applies pending requests on{" "}
									{matching.map((p) => `#${p.node}`).join(", ")}.
								</div>
							)}
						</div>
					)}
					{/* Approval in the other window must retire the old button,
					    even when this release and node revision stay the same. */}
					<div className="app-actions" key={`${choice}/${selected.approved}`}>
						{pending && !selected.approved && (
							<button
								type="button"
								disabled={disabled}
								onClick={() =>
									void send({
										action: "reject",
										requestId: pending.requestId,
									})
								}
							>
								Reject request
							</button>
						)}
						{!selected.approved ? (
							<button
								type="button"
								className="primary"
								disabled={disabled}
								onClick={() =>
									void send({
										action: "approve",
										app: selected.id,
										version: selected.version,
									})
								}
							>
								Approve release
							</button>
						) : (
							!pending &&
							selected.version !== current?.version && (
								<button
									type="button"
									className="primary"
									disabled={disabled}
									onClick={() =>
										request(current ? "switch" : "attach", selected)
									}
								>
									{current ? "Switch version" : "Attach"}
								</button>
							)
						)}
					</div>
				</>
			)}
		</>
	);
}
