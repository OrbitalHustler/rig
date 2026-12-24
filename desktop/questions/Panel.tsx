import { useState } from "react";
import { Icon } from "../icon";
import type { Action, Group, Moment, Question } from "./contract";
import { words } from "./contract";
import "./cards.css";

export type Controls = {
	disabled: boolean;
	act: (action: Action) => void;
	show: (at: Moment) => void;
};

export function Panel({ groups, ...controls }: Controls & { groups: Group[] }) {
	const [selected, select] = useState("");
	const group = groups.find((g) => g.key === selected) ?? groups[0];
	if (!group) return null;
	return (
		<section className="question-sheet" aria-label="Questions">
			{groups.length > 1 && (
				<div className="question-groups">
					{groups.map((g) => (
						<button
							type="button"
							key={g.key}
							aria-pressed={group === g}
							onClick={() => select(g.key)}
						>
							{g.native ? "Codex" : "Rig"} · {g.questions.length}
						</button>
					))}
				</div>
			)}
			<Sheet key={group.key} group={group} {...controls} />
		</section>
	);
}
function Sheet({ group, act, show, disabled }: Controls & { group: Group }) {
	const { key, questions: list, native, sending } = group;
	const [view, setView] = useState<"one" | "all" | "folded">("one");
	const [at, setAt] = useState("");
	const q = list.find((item) => item.id === at) ?? list[0];
	const index = list.indexOf(q);
	const count = list.length;
	const drafted = list.filter((item) => words(item.draft));
	const answers = drafted
		.filter((item) => native || !item.draft.skip)
		.map((item) => ({ id: item.id, text: words(item.draft) }));
	const all = view === "all";
	const folded = view === "folded";
	function visit(item: Question) {
		setView("one");
		setAt(item.id);
	}
	function update(item: Question, patch: Partial<Question["draft"]>) {
		act({
			kind: "draft",
			group: key,
			id: item.id,
			draft: { ...item.draft, ...patch },
		});
	}
	function choose(label: string) {
		const pick = label !== q.draft.choice;
		update(q, { choice: pick ? label : undefined });
		if (pick && !q.draft.words.trim()) {
			const blank = [...list.slice(index + 1), ...list.slice(0, index)].find(
				(item) => !words(item.draft),
			);
			if (blank) visit(blank);
		}
	}
	function toggle() {
		setView(folded ? "one" : "folded");
	}
	return (
		<>
			<div className="question-top">
				<button
					type="button"
					className="question-count"
					aria-expanded={!folded}
					onClick={toggle}
				>
					{native ? "Codex · " : ""}
					{count} question{count === 1 ? "" : "s"}
				</button>
				{count > 1 && (
					<div className="question-marks">
						{list.map((item, i) => (
							<button
								type="button"
								key={item.id}
								data-tip={item.text}
								aria-label={`Question ${i + 1}: ${item.text}`}
								aria-current={item === q && view === "one"}
								data-filled={!!words(item.draft)}
								onClick={() => visit(item)}
							/>
						))}
					</div>
				)}
				<button
					type="button"
					className="question-summary"
					aria-label="Toggle questions"
					onClick={toggle}
				>
					{drafted.length > 0
						? `${drafted.length} of ${count} drafted`
						: native?.blocking
							? "Waiting for you"
							: ""}
				</button>
				{(answers.length > 0 || native) && (
					<button
						type="button"
						className="card-primary"
						key={JSON.stringify(answers)}
						disabled={
							disabled ||
							sending ||
							!answers.length ||
							(!!native && answers.length !== count)
						}
						onClick={() => act({ kind: "send", group: key, answers })}
					>
						{sending
							? "Sending…"
							: native
								? "Send to Codex"
								: answers.length === 1
									? "Send answer"
									: `Send ${answers.length} answers`}
					</button>
				)}
				{!folded && (
					<button type="button" onClick={() => setView(all ? "one" : "all")}>
						{all ? "One at a time" : count === 1 ? "Review" : "See all"}
					</button>
				)}
				<button
					className="question-fold"
					aria-expanded={!folded}
					type="button"
					aria-label={folded ? "Expand questions" : "Collapse questions"}
					onClick={toggle}
				>
					<Icon name="chevron" />
				</button>
			</div>
			{!folded && native && (
				<div className="question-native">
					{native.blocking ? "Codex is waiting. " : ""}Answer this set together.
				</div>
			)}
			{all && (
				<div className="question-all">
					{list.map((item) => {
						const answer = words(item.draft);
						return (
							<div key={item.id}>
								{!native && (
									<button
										type="button"
										className="question-tick"
										aria-label={`Include ${item.text}`}
										aria-pressed={!!answer && !item.draft.skip}
										disabled={!answer || sending}
										onClick={() => update(item, { skip: !item.draft.skip })}
									>
										{!answer ? "·" : item.draft.skip ? "" : "✓"}
									</button>
								)}
								<button
									type="button"
									className="question-row"
									onClick={() => visit(item)}
								>
									{item.text}
									<span>{answer}</span>
								</button>
							</div>
						);
					})}
				</div>
			)}
			{view === "one" && (
				<div className="question-one" key={q.id}>
					<h2>{q.text}</h2>
					{q.why && <p>{q.why}</p>}
					<div className="question-options">
						{q.choices.map(({ label, description }) => (
							<button
								type="button"
								disabled={sending}
								key={label}
								aria-pressed={q.draft.choice === label}
								onClick={() => choose(label)}
							>
								{label}
								{description && <small>{description}</small>}
							</button>
						))}
					</div>
					{q.ownWords && (
						<textarea
							rows={1}
							aria-label={q.text}
							placeholder="In your own words"
							disabled={sending}
							value={q.draft.words}
							onChange={(e) => update(q, { words: e.currentTarget.value })}
						/>
					)}
					<div className="question-tools">
						<button type="button" onClick={() => show(q.moment)}>
							Show where it asked
						</button>
						{count > 1 && (
							<>
								<button
									type="button"
									disabled={!index}
									onClick={() => visit(list[index - 1])}
								>
									Back
								</button>
								<button
									type="button"
									disabled={index === count - 1}
									onClick={() => visit(list[index + 1])}
								>
									Next
								</button>
							</>
						)}
					</div>
				</div>
			)}
		</>
	);
}
