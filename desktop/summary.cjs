const { summary: prompt } = require("./reader-prompts.json");

async function read(input) {
	if (Buffer.byteLength(input) > 128 * 1024) throw Error("Excerpt too large");
	return require("./journal-keeper.cjs").run(input, undefined, prompt);
}
module.exports = read;
if (require.main === module) {
	(async () => {
		const parts = [];
		for await (const part of process.stdin) parts.push(part);
		const answer = await read(Buffer.concat(parts).toString());
		process.stdout.write(JSON.stringify(answer));
	})().catch(() => {
		process.exitCode = 1;
	});
}
