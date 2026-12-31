const {
	titles: prompt,
	review: reviewPrompt,
} = require("./reader-prompts.json");
module.exports = async function suggest(
	data,
	signal,
	run = require("./journal-keeper.cjs").run,
) {
	const input = JSON.stringify(data);
	if (Buffer.byteLength(input) > 128 * 1024) throw Error("Too much evidence");
	const { answer } = await run(input, signal, prompt);
	if (!Array.isArray(answer?.titles)) throw Error("Missing names");
	return [
		...new Set(
			answer.titles
				.filter(
					(t) =>
						typeof t === "string" &&
						t.trim() &&
						t.trim() !== data.evidence.title &&
						Array.from(t).length <= 96 &&
						!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(t),
				)
				.map((t) => t.trim()),
		),
	].slice(0, 3);
};

module.exports.review = async function review(evidence, signal) {
	const input = JSON.stringify(evidence);
	if (Buffer.byteLength(input) > 128 * 1024) throw Error("Too much evidence");
	const { answer } = await require("./journal-keeper.cjs").run(
		input,
		signal,
		reviewPrompt,
	);
	if (typeof answer?.summary !== "string") throw Error("Missing summary");
	return {
		summary: answer.summary,
		title:
			!evidence.locked && typeof answer.title === "string"
				? answer.title
				: null,
	};
};

if (require.main === module) {
	(async () => {
		const parts = [];
		for await (const part of process.stdin) parts.push(part);
		const { op, data } = JSON.parse(Buffer.concat(parts).toString());
		const read =
			op === "summarizeNode" ? module.exports.review : module.exports;
		const result = await read(data);
		process.stdout.write(JSON.stringify({ result }));
	})().catch(() => {
		process.exitCode = 1;
	});
}
