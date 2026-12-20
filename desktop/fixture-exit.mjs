import { once } from "node:events";

// Electron can still write its profile after the renderer disconnects.
export async function exitFixture(app) {
	const child = app?.process();
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	await app.evaluate(({ app }) => app.exit()).catch(() => {});
	if (child.exitCode === null && child.signalCode === null)
		await once(child, "exit", { signal: AbortSignal.timeout(6000) });
}
