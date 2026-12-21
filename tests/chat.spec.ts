import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { expect, file, read, send, test } from "./rig";

test("two disposable conversations, approval, denial and reset", async ({
	page,
	context,
	start,
}) => {
	const other = await context.newPage();
	const a = await start(page);
	const b = await start(other);
	expect(a.workspace).not.toBe(b.workspace);
	await expect(page.getByRole("option")).toHaveText(["Default", "Auto"]);
	await page.getByLabel("Mode").selectOption("auto");
	await expect(page.getByLabel("Mode")).toHaveValue("auto");
	await send(page, "private");
	await expect(page.locator(".assistant")).toHaveText("Auto: private");
	await send(page, "permission");
	await expect(page.getByText(/Awaiting your decision/)).toBeVisible();
	await page.reload();
	await expect(page.getByText(/Write note.txt · Pending/)).toBeVisible();
	await send(other, "permission");
	await other.getByRole("button", { name: "Deny" }).click();
	await expect(other.locator(".assistant")).toHaveText(
		"Write note.txt · Failed Awaiting your decision. Denied.",
	);
	await expect
		.poll(() => read(`${b.data}/agent.jsonl`))
		.toContain('"event":"reject_once"');
	await expect(other.locator("body")).not.toContainText("private");
	expect(existsSync(file(b, "note.txt"))).toBe(false);
	await page.getByRole("button", { name: "Allow once" }).click();
	await expect(page.locator(".assistant").last()).toContainText("Completed");
	expect(read(file(a, "note.txt"))).toBe("approved");
	expect(read(a.log)).not.toContain("private");
	const pid = read(file(a, "child"));
	await a.stop();
	expect(existsSync(`/proc/${pid}`)).toBe(false);
	await send(other, "still here");
	await expect(other.locator(".assistant").last()).toHaveText(
		"Echo: still here",
	);
	const fresh = await start(page);
	await expect(page.locator("article")).toHaveCount(0);
	expect(existsSync(file(fresh, "note.txt"))).toBe(false);
});
test("cancellation fences the next turn and ignores stale clicks", async ({
	page,
	start,
}) => {
	const rig = await start(page);
	await send(page, "hello");
	await expect(page.getByRole("status")).toHaveText("Complete");
	await send(page, "hold");
	await expect(page.getByText("First chunk")).toBeVisible();
	await page.evaluate(async () => {
		const ws = new WebSocket(`ws://${location.host}/ws`);
		await new Promise<void>((resolve) => {
			ws.onopen = () => {
				ws.send(JSON.stringify({ action: "cancel", turn: 1 }));
				ws.close();
				resolve();
			};
		});
	});
	await expect
		.poll(() => read(rig.log))
		.toContain("ignored stale or busy command");
	await page.getByRole("button", { name: "Cancel" }).click();
	await expect.poll(() => existsSync(file(rig, "cancelled"))).toBe(true);
	await page.getByRole("textbox").fill("next");
	await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
	writeFileSync(file(rig, "release"), "");
	await expect(page.getByRole("status")).toHaveText("Cancelled");
	await page.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("status")).toHaveText("Complete");
	await expect(page.locator(".assistant")).toHaveText([
		"Echo: hello",
		"First chunk Turn cancelled",
		"Echo: next",
	]);
	expect(read(rig.log)).toMatch(
		/Cancelling.*\n.*"ignored":true.*\n.*Cancelled.*\n.*Streaming/,
	);
});
test("cancel a pending decision and reject its replay during the next request", async ({
	page,
	start,
}) => {
	let first: string | undefined;
	await page.routeWebSocket("**/ws", (socket) => {
		const server = socket.connectToServer();
		server.onMessage((data) => {
			const frame = JSON.parse(data.toString());
			if (frame.pending) first ??= Object.keys(frame.pending)[0];
			socket.send(data);
		});
		socket.onMessage((data) => {
			// Deliver the old approval immediately before the new denial.
			if (JSON.parse(data.toString()).action === "choose") {
				server.send(
					JSON.stringify({
						action: "choose",
						request: Number(first),
						option: "yes",
					}),
				);
			}
			server.send(data);
		});
	});
	const rig = await start(page);
	await send(page, "permission");
	await expect(page.getByText("Allow once")).toBeVisible();
	await page.getByRole("button", { name: "Cancel" }).click();
	await expect(page.getByRole("status")).toHaveText("Cancelled");
	await expect(page.getByText("Allow once")).toHaveCount(0);
	await expect
		.poll(() => read(`${rig.data}/agent.jsonl`))
		.toContain('"event":"cancelled"');
	expect(first).toBeDefined();
	await send(page, "permission");
	await page.getByRole("button", { name: "Deny" }).click();
	await expect(page.locator(".assistant").last()).toContainText("Denied.");
	expect(read(`${rig.data}/agent.jsonl`)).toContain('"event":"reject_once"');
	expect(existsSync(file(rig, "note.txt"))).toBe(false);
	await send(page, "next");
	await expect(page.getByRole("status")).toHaveText("Complete");
	await page.reload();
	await expect(page.locator(".assistant").first()).toContainText(
		"Write note.txt · Interrupted",
	);
	await expect(page.locator(".assistant").first()).toContainText(
		"Turn cancelled",
	);
	await expect(page.locator(".assistant").last()).toHaveText("Echo: next");
});
test("adapter exit clears pending decision and reaps its child", async ({
	page,
	start,
}) => {
	const rig = await start(page);
	await send(page, "crash");
	await expect(page.getByText("Allow once")).toBeVisible();
	writeFileSync(file(rig, "exit"), "");
	await expect(page.getByRole("alert")).toContainText("Agent unavailable");
	await page.reload();
	await expect(page.locator(".assistant")).toContainText("Turn interrupted");
	await expect(page.locator(".assistant")).toContainText(
		"Write note.txt · Interrupted",
	);
	await expect(page.getByText("Allow once")).toHaveCount(0);
	await expect
		.poll(() => existsSync(`/proc/${read(file(rig, "child"))}`))
		.toBe(false);
});
test("reject foreign origins, wrap long messages", async ({
	page,
	start,
	request,
}, info) => {
	const rig = await start(page);
	for (const origin of ["http://localhost", "null", `${rig.url}.invalid`]) {
		const result = await request.get(`${rig.url}/ws`, {
			headers: {
				Origin: origin,
				Upgrade: "websocket",
				Connection: "Upgrade",
				"Sec-WebSocket-Version": "13",
				"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
			},
		});
		expect(result.status()).toBe(403);
	}
	await page.screenshot({ path: info.outputPath("desktop.png") });
	await page.setViewportSize({ width: 340, height: 660 });
	await send(page, "a".repeat(300));
	await expect(page.getByRole("status")).toHaveText("Complete");
	expect(
		await page
			.locator("section")
			.evaluate((node) => node.scrollWidth <= node.clientWidth),
	).toBe(true);
	await expect
		.poll(() =>
			page
				.locator("section")
				.evaluate(
					(node) => node.scrollHeight - node.clientHeight - node.scrollTop,
				),
		)
		.toBeLessThan(2);
	await page.screenshot({ path: info.outputPath("mobile.png") });
});
test("adapter can acknowledge Auto while retaining Default", async ({
	page,
	start,
}) => {
	const rig = await start(page);
	writeFileSync(file(rig, "fallback"), "");
	await page.getByLabel("Mode").selectOption("auto");
	await expect
		.poll(() => read(rig.log).match(/"status":"Ready"/g)?.length)
		.toBe(2);
	await send(page, "fallback");
	await expect(page.locator(".assistant")).toHaveText("Echo: fallback");
	await expect(page.getByLabel("Mode")).toHaveValue("default");
});

for (const race of ["mode", "turn", "busy"]) {
	test(`delayed tab retains draft after a conflicting ${race}`, async ({
		page,
		context,
		start,
	}) => {
		const rig = await start(page);
		const other = await context.newPage();
		let hold = false;
		const frames: (() => void)[] = [];
		await other.routeWebSocket("**/ws", (socket) => {
			const server = socket.connectToServer();
			server.onMessage((data) => {
				if (hold) frames.push(() => socket.send(data));
				else socket.send(data);
			});
		});
		await other.goto(rig.url);
		await expect(other.getByRole("status")).toHaveText("Ready");
		hold = true;
		if (race === "mode") {
			await page.getByLabel("Mode").selectOption("auto");
			await expect(page.getByLabel("Mode")).toHaveValue("auto");
		} else {
			await send(page, race === "busy" ? "permission" : "first");
			if (race === "busy")
				await expect(page.getByText("Allow once")).toBeVisible();
			else await expect(page.getByRole("status")).toHaveText("Complete");
		}
		await expect(other.getByLabel("Mode")).toHaveValue("default");
		await send(other, "keep this");
		hold = false;
		for (const release of frames) release();
		await expect(other.getByRole("alert")).toContainText("Not sent");
		await expect(other.getByRole("textbox")).toHaveValue("keep this");
		await expect(page.getByText("keep this", { exact: true })).toHaveCount(0);
		if (race === "busy") {
			await page.getByText("Deny").click();
			await expect(other.getByRole("status")).toHaveText("Complete");
		}
		await other.getByRole("button", { name: "Send" }).click();
		await expect(page.locator(".assistant").last()).toHaveText(
			race === "mode" ? "Auto: keep this" : "Echo: keep this",
		);
		await expect(other.getByRole("textbox")).toHaveValue("");
		await expect(
			page.locator(".user").filter({ hasText: "keep this" }),
		).toHaveCount(1);
	});
}

test("disconnect before receipt preserves an uncertain draft", async ({
	page,
	start,
}) => {
	await page.routeWebSocket("**/ws", (socket) => {
		const server = socket.connectToServer();
		socket.onMessage((data) => {
			server.send(data);
			socket.close();
		});
	});
	await start(page);
	await send(page, "uncertain");
	await expect(page.getByRole("status")).toHaveText("Disconnected");
	await expect(page.getByRole("textbox")).toHaveValue("uncertain");
	await expect(page.getByRole("alert")).toContainText("unconfirmed");
});

test("unadvertised current mode blocks sending", async ({ page, start }) => {
	await page.routeWebSocket("**/ws", (socket) => {
		const server = socket.connectToServer();
		server.onMessage((data) => {
			const chat = JSON.parse(data.toString());
			if (chat.modes) chat.modes.currentModeId = "missing";
			socket.send(JSON.stringify(chat));
		});
	});
	await start(page);
	await page.getByRole("textbox").fill("stay here");
	await expect(page.getByLabel("Mode").locator("option:checked")).toHaveText(
		"Mode unavailable",
	);
	await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
});

test("concurrent launches reserve a shared empty directory until shutdown", async ({
	browserName,
}, info) => {
	expect(browserName).toBe("chromium");
	const workspace = info.outputPath("empty");
	const alias = info.outputPath("alias");
	const agent = info.outputPath("agent");
	mkdirSync(workspace);
	symlinkSync(workspace, alias);
	writeFileSync(agent, "#!/bin/sh\nexec cat >/dev/null\n", { mode: 0o700 });
	async function race(paths: string[]) {
		const launches = paths.map((path) => {
			const child = spawn("target/debug/rig", [], {
				env: { PATH: process.env.PATH, RIG_WORKSPACE: path, RIG_AGENT: agent },
			});
			const done = once(child, "close");
			let error = "";
			child.stderr.on("data", (data) => {
				error += data;
			});
			const lines = createInterface({ input: child.stdout });
			const reply = once(lines, "line", {
				signal: AbortSignal.timeout(5000),
			}).then(([line]) => JSON.parse(line));
			return { child, done, reply, stderr: () => error };
		});
		try {
			const results = await Promise.all(launches.map((l) => l.reply));
			expect(results.filter((result) => result.url)).toHaveLength(1);
			for (const [i, launch] of launches.entries()) {
				if (results[i].url) continue;
				expect(await launch.done).toEqual([1, null]);
				expect(launch.stderr()).toBe("");
				expect(results[i].error).toContain("workspace is in use");
				expect(results[i].outcome).toBe("notDispatched");
			}
		} finally {
			for (const launch of launches) launch.child.kill();
			await Promise.all(launches.map((l) => l.done));
		}
	}
	await race([workspace, alias]);
	await race([alias]);
});
test("a simultaneous denial and cancellation keeps the agent usable", async ({
	page,
	start,
}) => {
	const rig = await start(page);
	await send(page, "permission");
	await expect(page.getByRole("button", { name: "Deny" })).toBeVisible();
	await page.evaluate(() => {
		for (const label of ["Deny", "Cancel"]) {
			const button = Array.from(document.querySelectorAll("button")).find(
				(b) => b.textContent === label,
			);
			if (!button) throw Error(label);
			button.click();
		}
	});
	await expect(page.getByRole("status")).toHaveText(/^(Cancelled|Complete)$/);
	await send(page, "after");
	await expect(page.locator(".assistant").last()).toHaveText("Echo: after");
	expect(existsSync(file(rig, "note.txt"))).toBe(false);
});
test("startup applies only the new session's batched mode update", async ({
	page,
	start,
}) => {
	await start(page);
	await expect(page.getByLabel("Mode")).toHaveValue("default");
	await send(page, "mode check");
	await expect(page.locator(".assistant")).toHaveText("Echo: mode check");
});
