import { relative } from "node:path";

// Keep the final list independent of how Node formats the live report.
export default async function* failures(events) {
	for await (const { type, data } of events) {
		if (type !== "test:fail" || data.todo) continue;
		const file = data.file ? relative(process.cwd(), data.file) : "";
		const location = file ? `${file}:${data.line} ` : "";
		yield `- ${location}${data.name}\n`;
	}
}
