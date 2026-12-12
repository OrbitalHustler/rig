import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test as base, expect, type Page } from "@playwright/test";

export { expect };
export async function send(page: Page, text: string) {
	await page.getByRole("textbox", { name: "Message" }).fill(text);
	await page.getByRole("button", { name: "Send" }).click();
}
type Info = {
	url: string;
	workspace: string;
	data: string;
	log: string;
	pid: number;
};
type Rig = Info & { stop: () => Promise<void> };
export const test = base.extend<{
	start: (page: Page, live?: boolean) => Promise<Rig>;
}>({
	start: async ({ browserName }, use, info) => {
		expect(browserName).toBe("chromium");
		const instances = new Set<() => Promise<void>>();
		try {
			await use(async (page, live = false) => {
				const child = spawn("target/debug/rig", live ? ["--live"] : [], {
					env: live
						? {
								...process.env,
								RIG_WORKSPACE: undefined,
								RIG_PORT: undefined,
								RIG_DATA: undefined,
							}
						: { PATH: process.env.PATH },
					stdio: ["ignore", "pipe", "inherit"],
				});
				const exited = once(child, "exit");
				let rig: Info | undefined;
				async function stop() {
					instances.delete(stop);
					try {
						if (rig) {
							for (const file of [rig.log, join(rig.data, "agent.jsonl")]) {
								if (existsSync(file))
									await info.attach(file.split("/").pop() ?? "log", {
										path: file,
									});
							}
						}
					} finally {
						child.kill("SIGTERM");
						const [code] = await exited;
						expect(code).toBe(0);
					}
					if (rig) {
						expect(existsSync(rig.data)).toBe(false);
						expect(existsSync(`/proc/${rig.pid}`)).toBe(false);
					}
				}
				instances.add(stop);
				const lines = createInterface({ input: child.stdout });
				const [line] = await once(lines, "line", {
					signal: AbortSignal.timeout(5000),
				});
				rig = JSON.parse(line) as Info;
				await page.goto(rig.url);
				await expect(page.getByRole("status")).toHaveText("Ready", {
					timeout: live ? 65000 : 5000,
				});
				return { ...rig, stop };
			});
		} finally {
			await Promise.all([...instances].map((stop) => stop()));
		}
	},
});
export const file = (rig: Rig, name: string) => join(rig.workspace, name);
export const read = (path: string) => readFileSync(path, "utf8");
