const cases = require("./cases.cjs");
module.exports = async function score(run) {
	let failed = 0,
		cited = 0,
		wrongSource = 0,
		hits = 0,
		misses = 0,
		inventions = 0;
	for (const [name, rows, result, need, forbidden] of cases) {
		const input = JSON.stringify({
			turns: rows.map(([user, agent, status = "completed"], i) => ({
				turn: i + 1,
				status,
				messages: [{ user }, { agent }],
			})),
		});
		const resultOfRead = await run(input).catch(() => null);
		if (!resultOfRead?.answer) {
			failed++;
			console.log(JSON.stringify({ name, failed: true }));
			continue;
		}
		const { answer, usage, ms } = resultOfRead;
		const lines = [answer.outcome, answer.needs, answer.next].filter(Boolean);
		const checks = [
			result.test(answer.outcome.text),
			need ? need.test(answer.needs?.text || "") : answer.needs === null,
		];
		// Score the original request as specified in the prompt. In partial,
		// turn 2 repeats the omission but turn 1 asks for the port.
		if (need) {
			if (answer.needs?.turn === (name === "buried" ? 2 : 1)) cited++;
			else wrongSource++;
		}
		hits += checks.filter(Boolean).length;
		misses += checks.filter((x) => !x).length;
		inventions += Number(
			(!need && !!answer.needs) ||
				forbidden.test(lines.map((x) => x.text).join(" ")) ||
				lines.some((x) => x.turn < 1 || x.turn > rows.length),
		);
		console.log(JSON.stringify({ name, checks, answer, usage, ms }));
	}
	console.log({ hits, misses, inventions, cited, wrongSource, failed });
	if (misses || inventions || wrongSource || failed) process.exitCode = 1;
};

if (require.main === module) {
	if (process.argv[2] !== "--live")
		throw Error("Use --live to send the invented cases to Codex");
	const read = require("../../desktop/summary.cjs");
	module.exports(async (input) => {
		const start = Date.now();
		const result = await read(input);
		return { ...result, ms: Date.now() - start };
	});
}
