import {
	type ReactNode,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

const providers = ["codex", "claude"] as const;
type Provider = (typeof providers)[number];
const names = { codex: "Codex", claude: "Claude" };
type Model = {
	id: string;
	alias?: string;
	name: string;
	efforts: string[];
	recommended?: string;
	preferred?: boolean;
};
export type Catalog = {
	models: Model[];
	model?: string;
	effort?: string;
	actual?: string;
	actualEffort?: string;
};
export type Choice = { provider: Provider; model: string; effort: string };
type Defaults = { provider: Provider } & Partial<Record<Provider, Choice>>;
const key = "rig.defaults.v1";
const listeners = new Set<() => void>();
const catalogs: Partial<Record<Provider, Catalog | null>> = {};
const fetching = new Set<Provider>();
let version = 0;
function notify() {
	version++;
	for (const f of listeners) f();
}
// One retry loop per renderer, independent of the number of open composers.
let timer: ReturnType<typeof setInterval> | undefined;
function storage(e: StorageEvent) {
	if (e.key === key) notify();
}
function subscribe(f: () => void) {
	if (!listeners.size) {
		window.addEventListener("storage", storage);
		window.addEventListener("online", refreshModels);
		for (const p of providers) if (catalogs[p] === undefined) void refresh(p);
		timer = setInterval(() => {
			if (!document.hidden)
				for (const p of providers) if (!catalogs[p]) void refresh(p);
		}, 30000);
	}
	listeners.add(f);
	return () => {
		listeners.delete(f);
		if (!listeners.size) {
			window.removeEventListener("storage", storage);
			window.removeEventListener("online", refreshModels);
			clearInterval(timer);
		}
	};
}
function read<T>(k: string): T | undefined {
	try {
		return JSON.parse(localStorage.getItem(k) ?? "null") ?? undefined;
	} catch {
		return undefined;
	}
}
function defaults(): Defaults {
	return read<Defaults>(key) ?? { provider: "codex" };
}
function save(d: Defaults) {
	localStorage.setItem(key, JSON.stringify(d));
	notify();
}
function pick(provider: Provider, m: Model, effort?: string): Choice {
	return {
		provider,
		model: m.id,
		effort:
			[effort, m.recommended, "high", m.efforts[0]].find(
				(e) => e && m.efforts.includes(e),
			) ?? "",
	};
}
function valid(c?: Choice) {
	if (!c) return false;
	const m = catalogs[c.provider]?.models.find((m) => m.id === c.model);
	return !!m && (m.efforts.length ? m.efforts.includes(c.effort) : !c.effort);
}
async function refresh(provider: Provider) {
	if (fetching.has(provider) || !window.pages?.models) return;
	fetching.add(provider);
	try {
		const catalog = await window.pages.models(provider);
		catalogs[provider] = catalog;
		const d = defaults();
		if (!d[provider]) {
			const m =
				catalog.models.find(
					(m) =>
						m.id === catalog.model ||
						(m.alias === catalog.model && catalog.model),
				) ??
				catalog.models.find((m) => m.preferred) ??
				catalog.models[0];
			if (m) {
				d[provider] = pick(provider, m, catalog.effort);
				save(d);
			}
		}
	} catch {
		catalogs[provider] = null;
	} finally {
		fetching.delete(provider);
		notify();
	}
}
export function refreshModels() {
	for (const p of providers) void refresh(p);
}
function useCatalog() {
	useSyncExternalStore(subscribe, () => version);
}
// Schema 25 converts the single saved node draft into a chat. Only that
// original draft can claim a model choice stored under the old node ID.
export function draftChoice(key: string, legacyNode?: number) {
	const id = `rig.model.${key}`;
	const choice = read<Choice>(id);
	if (choice || !legacyNode) return choice;
	const old = `rig.model.${legacyNode}`;
	const prior = read<Choice>(old);
	if (prior) {
		localStorage.setItem(id, JSON.stringify(prior));
		localStorage.removeItem(old);
	}
	return prior;
}
export function useSelection(
	node: string,
	override?: Choice,
	provider?: Provider,
) {
	useCatalog();
	const d = defaults();
	const choice =
		override ?? (provider ? d[provider] : (draftChoice(node) ?? d[d.provider]));
	return { choice, ready: valid(choice) };
}
function effortName(e: string) {
	return e === "xhigh" ? "Extra high" : e.charAt(0).toUpperCase() + e.slice(1);
}

function Selectors({
	choice,
	locked,
	label = "",
	disabled = false,
	change,
}: {
	choice?: Choice;
	locked?: Provider;
	label?: string;
	disabled?: boolean;
	change: (c: Choice) => void;
}) {
	const provider = choice?.provider ?? locked ?? defaults().provider;
	const data = catalogs[provider];
	const model = data?.models.find((m) => m.id === choice?.model);
	const options = locked ? [locked] : providers;
	return (
		<>
			<select
				aria-label={`${label}Model`}
				disabled={disabled}
				value={model ? `${provider}/${model.id}` : ""}
				onChange={(e) => {
					const [p, id] = e.target.value.split("/") as [Provider, string];
					const m = catalogs[p]?.models.find((m) => m.id === id);
					if (m)
						change(
							pick(
								p,
								m,
								choice?.provider === p ? choice.effort : defaults()[p]?.effort,
							),
						);
				}}
			>
				{!model && (
					<option disabled value="">
						{choice?.model ||
							(data === undefined ? "Loading models…" : "Choose model")}
					</option>
				)}
				{options.map((p) => (
					<optgroup key={p} label={names[p]}>
						{catalogs[p]?.models.map((m) => (
							<option key={m.id} value={`${p}/${m.id}`}>
								{m.name}
							</option>
						))}
					</optgroup>
				))}
			</select>
			{model && model.efforts.length > 0 && choice && (
				<select
					aria-label={`${label}Reasoning effort`}
					disabled={disabled}
					value={valid(choice) ? choice.effort : ""}
					onChange={(e) => change({ ...choice, effort: e.target.value })}
				>
					{!valid(choice) && (
						<option value="" disabled>
							Choose effort
						</option>
					)}
					{model.efforts.map((e) => (
						<option key={e} value={e}>
							{effortName(e)}
						</option>
					))}
				</select>
			)}
		</>
	);
}
function Settings({ close }: { close: () => void }) {
	const ref = useRef<HTMLDialogElement>(null);
	const [draft, set] = useState<Partial<Defaults>>({});
	const d = { ...defaults(), ...draft };
	useEffect(() => {
		ref.current?.showModal();
		refreshModels();
	}, []);
	return createPortal(
		<dialog
			className="rig-defaults"
			ref={ref}
			onClose={close}
			aria-label="Conversation defaults"
		>
			<h3>Conversation defaults</h3>
			<p>Applies to new conversations. Existing chats keep their settings.</p>
			<label>
				Start with{" "}
				<select
					value={d.provider}
					onChange={(e) =>
						set({ ...draft, provider: e.target.value as Provider })
					}
				>
					{providers.map((p) => (
						<option key={p} value={p}>
							{names[p]}
						</option>
					))}
				</select>
			</label>
			{providers.map((p) => (
				<div className="default-row" key={p}>
					<strong>{names[p]}</strong>
					<Selectors
						locked={p}
						choice={d[p]}
						label={`${names[p]} `}
						change={(c) => set({ ...draft, [p]: c })}
					/>
					{catalogs[p] === null ? (
						<small>Offline · saved choice kept</small>
					) : catalogs[p] && !valid(d[p]) ? (
						<small>Choose an available model and effort.</small>
					) : null}
				</div>
			))}
			<div className="default-actions">
				<button type="button" onClick={refreshModels}>
					Refresh
				</button>
				<button type="button" onClick={close}>
					Cancel
				</button>
				<button
					type="button"
					disabled={
						!valid(d[d.provider]) ||
						providers.some((p) => draft[p] && !valid(d[p]))
					}
					onClick={() => {
						save(d);
						close();
					}}
				>
					Save defaults
				</button>
			</div>
		</dialog>,
		document.body,
	);
}

export function Models({
	children,
	node,
	disabled = false,
	saved,
	initial,
	onChoice,
	provider,
	turn,
}: {
	node: string;
	disabled?: boolean;
	saved?: Choice;
	initial?: Choice;
	onChoice?: (c: Choice) => void;
	provider?: Provider;
	turn?: string;
	children?: ReactNode;
}) {
	useCatalog();
	const [settings, show] = useState(false);
	const [busy, wait] = useState(false);
	const [error, report] = useState("");
	const [pending, mark] = useState<string>();
	const [actual, load] = useState<Catalog>();
	const dataReady = !!catalogs.codex;
	const legacy = saved?.provider === "codex" && (!saved.model || !saved.effort);
	// Only thread metadata and this conversation's own saved settings belong
	// in a chat. The catalog's account preferences seed new chats only.
	useEffect(() => {
		if (!legacy || !dataReady || !window.pages?.models) return;
		let generation = 0;
		const read = () => {
			const id = ++generation;
			void window.pages
				.models?.("codex", node)
				.then((c) => {
					if (id === generation) load(c);
				})
				.catch(() => {
					if (id === generation) load(undefined);
				});
		};
		read();
		window.addEventListener("focus", read);
		return () => {
			generation++;
			window.removeEventListener("focus", read);
		};
	}, [legacy, node, dataReady]);
	const p =
		saved?.provider ?? initial?.provider ?? provider ?? defaults().provider;
	const data = catalogs[p];
	const reported = saved?.model || actual?.actual;
	const choice = saved
		? {
				provider: p,
				model:
					(reported && data?.models.find((m) => m.alias === reported)?.id) ||
					reported ||
					"",
				effort: saved.effort || actual?.actualEffort || "",
			}
		: initial;
	async function change(c: Choice) {
		if (!saved) {
			if (!provider)
				localStorage.setItem(`rig.model.${node}`, JSON.stringify(c));
			onChoice?.(c);
			return;
		}
		report("");
		wait(true);
		const reply = await window.pages
			.act(node, { kind: "configure", model: c.model, effort: c.effort })
			.catch(() => undefined);
		wait(false);
		if (reply?.outcome !== "applied")
			report(reply?.message ?? "Could not change the model.");
		else mark(turn);
	}
	return (
		<div className="model-options">
			<Selectors
				choice={choice}
				locked={saved?.provider ?? provider}
				disabled={disabled || busy}
				change={change}
			/>
			<button
				type="button"
				className="model-settings"
				aria-label="Conversation defaults"
				title="Conversation defaults"
				onClick={() => show(true)}
			>
				⚙
			</button>
			{settings && <Settings close={() => show(false)} />}
			{error ? (
				<span role="alert">{error}</span>
			) : data === null ? (
				<small>{names[p]} offline</small>
			) : saved && data && !choice?.model ? (
				<small>Model not reported</small>
			) : saved &&
				data &&
				!choice?.effort &&
				data.models.find((m) => m.id === choice?.model)?.efforts.length ? (
				<small>Effort not reported</small>
			) : data && !valid(choice) ? (
				<small>Choose a model and effort</small>
			) : turn && pending === turn ? (
				<small>Next turn</small>
			) : null}
			{children}
		</div>
	);
}
