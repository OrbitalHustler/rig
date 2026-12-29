import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { createGateway } from "../../../desktop/apps/gateway.cjs";
import { createRuntime } from "../../../desktop/apps/runtime.cjs";

export async function fixture(t, id, fault) {
	const bundle = join(import.meta.dirname, "..", id);
	const root = mkdtempSync("/tmp/rig-app-");
	const { command } = JSON.parse(readFileSync(join(bundle, "rig.json")));
	const gateways = [];
	const instances = new Map();
	let browser, processHandle, socketPath;
	const errors = [];
	async function stop() {
		await browser?.close();
		browser = undefined;
		await Promise.all(gateways.splice(0).map((g) => g.close()));
		await Promise.all(
			[...instances.values()].map((runtime) => runtime.close()),
		);
		instances.clear();
	}
	t.after(async () => {
		await stop();
		if (
			processHandle?.pid &&
			processHandle.exitCode === null &&
			!processHandle.signalCode
		) {
			const exited = once(processHandle, "exit");
			processHandle.kill("SIGKILL");
			await exited;
		}
		rmSync(root, { recursive: true, force: true });
		assert.deepEqual(errors, []);
	});

	function launch(path, injection) {
		const [exe, ...args] = command;
		return spawn(
			exe,
			injection
				? [join(import.meta.dirname, "commit_fault.py"), injection]
				: args,
			{
				cwd: bundle,
				env: {
					PATH: process.env.PATH,
					PYTHONDONTWRITEBYTECODE: "1",
					RIG_APP_DATA: root,
					RIG_APP_SOCKET: path,
				},
				stdio: ["pipe", "ignore", "inherit"],
			},
		);
	}

	async function start(injection) {
		socketPath = join(root, crypto.randomUUID());
		processHandle = launch(socketPath, injection);
		await expect
			.poll(
				() =>
					new Promise((resolve) => {
						get(
							{ socketPath, path: "/api/health", agent: false },
							(response) => {
								response.resume();
								resolve(response.statusCode);
							},
						).on("error", () => resolve(0));
					}),
			)
			.toBe(200);
		return processHandle;
	}

	// Only the lock and backend fault cases need direct process control.
	const manual = {
		bundle,
		attach: () => () => {},
		acquire: async () => ({ socketPath, release() {} }),
	};
	async function gateway(view, tree, instance = id) {
		if (!fault && !instances.has(instance)) {
			instances.set(
				instance,
				await createRuntime({ root, bundle, id: instance }),
			);
		}
		const runtime = fault ? manual : instances.get(instance);
		const g = await createGateway({
			root: join(root, "pending", instance),
			view,
			runtime,
			...tree,
		});
		gateways.push(g);
		return g;
	}
	async function page(view, tree, instance) {
		browser ??= await chromium.launch({
			executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
		});
		const g = await gateway(view, tree, instance);
		const page = await browser.newPage({
			extraHTTPHeaders: { "X-Rig-View": g.secret },
			viewport: { width: 800, height: 450 },
		});
		page.on("pageerror", (e) => errors.push(e.message));
		await page.goto(g.origin);
		return page;
	}
	const child = fault
		? await start(fault === "manual" ? undefined : fault)
		: null;
	return { root, child, start, launch, page, gateway, stop };
}
