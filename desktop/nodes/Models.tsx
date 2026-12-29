import { useEffect, useState } from "react";
export type Model = { id: string; name: string; efforts: string[] };
export type Choice = {
	provider: "codex" | "claude";
	model: string;
	effort: string;
};
const base: Choice = { provider: "codex", model: "", effort: "" };
const levels = ["low", "medium", "high", "xhigh"];
const aliases: Model[] = [
	{ id: "", name: "Claude default", efforts: [] },
	{ id: "opus", name: "Opus", efforts: [...levels, "max"] },
	{ id: "sonnet", name: "Sonnet", efforts: levels.slice(0, 3) },
	{ id: "haiku", name: "Haiku", efforts: [] },
];
const key = "rig.model";
export function selection(node: string): Choice {
	try {
		return (
			JSON.parse(
				localStorage.getItem(`${key}.${node}`) ??
					localStorage.getItem(key) ??
					"null",
			) ?? base
		);
	} catch {
		return base;
	}
}
export function Models({
	node,
	disabled,
	saved,
	initial,
	onChoice,
}: {
	node: string;
	disabled: boolean;
	saved?: Choice;
	initial?: Choice;
	onChoice?: (c: Choice) => void;
}) {
	const [local, set] = useState(() => initial ?? selection(node));
	const choice = saved ?? local;
	const [busy, wait] = useState(false);
	const [error, report] = useState("");
	disabled = disabled || busy;
	const [catalog, load] = useState<Model[]>([]);
	useEffect(() => {
		void window.pages
			?.models?.()
			.then(load)
			.catch(() => {});
	}, []);
	const codex = [
		{ id: "", name: "Codex default", efforts: levels },
		...catalog,
	];
	const list = { claude: aliases, codex };
	const current = list[choice.provider].find((m) => m.id === choice.model);
	async function change(c: Choice) {
		if (saved) {
			report("");
			wait(true);
			const reply = await window.pages
				.act(node, { kind: "configure", model: c.model, effort: c.effort })
				.catch(() => undefined);
			wait(false);
			if (reply?.outcome !== "applied")
				report(reply?.message ?? "Could not change the model.");
			return;
		}
		set(c);
		onChoice?.(c);
		localStorage.setItem(key, JSON.stringify(c));
		localStorage.setItem(`${key}.${node}`, JSON.stringify(c));
	}
	return (
		<div className="model-options">
			{error && <span role="alert">{error}</span>}
			<select
				aria-label="Model"
				disabled={disabled}
				value={`${choice.provider}/${choice.model}`}
				onChange={(e) => {
					const [provider, model] = e.target.value.split("/") as [
						Choice["provider"],
						string,
					];
					const efforts =
						list[provider].find((m) => m.id === model)?.efforts ?? [];
					change({
						provider,
						model,
						effort: efforts.includes(choice.effort) ? choice.effort : "",
					});
				}}
			>
				{!current && (
					<option value={`${choice.provider}/${choice.model}`}>
						{choice.model}
					</option>
				)}
				{(saved ? [saved.provider] : (["codex", "claude"] as const)).map(
					(provider) => (
						<optgroup
							key={provider}
							label={provider === "codex" ? "Codex" : "Claude"}
						>
							{list[provider]
								.filter((m) => !saved || !choice.model || m.id)
								.map((m) => (
									<option key={m.id} value={`${provider}/${m.id}`}>
										{m.name}
									</option>
								))}
						</optgroup>
					),
				)}
			</select>
			{!!current?.efforts.length && (
				<select
					aria-label="Reasoning effort"
					disabled={disabled}
					value={choice.effort}
					onChange={(e) => change({ ...choice, effort: e.target.value })}
				>
					{(!saved || !choice.effort) && <option value="">Auto effort</option>}
					{current.efforts.map((e) => (
						<option value={e} key={e}>
							{e === "xhigh" ? "Extra high" : e[0].toUpperCase() + e.slice(1)}
						</option>
					))}
				</select>
			)}
		</div>
	);
}
