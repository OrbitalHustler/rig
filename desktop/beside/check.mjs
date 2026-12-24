import assert from "node:assert/strict";
import { join } from "node:path";
import { expect } from "@playwright/test";

export async function beside(visit, proof, width) {
	const p = await visit("team", width);
	p.setDefaultTimeout(5000);
	const pair = p.locator(".pair:visible"),
		middle = pair.locator(".side-middle"),
		side = pair.locator(".side-list");
	const shot = (name) =>
		p.screenshot({ path: join(proof, `beside-${name}-${width}.png`) });
	const link = (root, name) =>
		root.getByRole("link", { name: new RegExp(`^Open ${name} #[^ ]+$`) });
	const button = (root, name) =>
		root.getByRole("button", { name, exact: true });
	const event = (hash) =>
		p.evaluate((value) => {
			location.hash = value;
		}, hash);
	const chat = middle.getByRole("textbox", { name: "Message" });
	await expect(side.getByRole("region", { name: "Watching it" })).toContainText(
		"9",
	);
	await expect(
		side.getByRole("region", { name: "Working for it" }),
	).toContainText("6");
	await expect(side.locator(".side-team")).toContainText("for Print colours");
	await expect(side.locator("pre")).toHaveText(
		"node scripts/check-links.mjs --guide coastal --include-redirects --report reports/links.json",
	);
	const review = side.getByRole("article", { name: "Map review" });
	const tint = () => review.evaluate((el) => getComputedStyle(el).borderColor);
	const initialTint = await tint();
	await expect(review).toHaveAttribute("data-urgency", "Your turn");
	await expect(side.locator("article").first()).toHaveAccessibleName(
		"Map review",
	);
	const verifyBadges = async (activity) => {
		const badges = middle.locator('.read-log .db-badge[aria-label^="Claude,"]');
		await expect(badges).toHaveCount(3);
		await expect(
			middle.locator(".read-log .read-by a .db-badge"),
		).toHaveAttribute("data-activity", activity);
		assert(
			await badges.evaluateAll(
				(els, a) => els.every((el) => el.dataset.activity === a),
				activity,
			),
		);
		await expect(
			link(middle, "Print layout").locator(".db-badge"),
		).toHaveAccessibleName(/Codex, Working/);
		await expect(
			link(review.locator(".side-worker .side-name"), "Map checks").locator(
				".db-badge",
			),
		).toHaveAttribute("data-activity", activity);
	};
	const edges = await side
		.locator(".side-summary .wait-links")
		.evaluateAll((list) =>
			list.map((wait) => {
				const name = wait
					.closest(".side-worker,article")
					.querySelector(".side-name b");
				return [name, wait, wait.nextElementSibling].map(
					(el) => el.getBoundingClientRect().left,
				);
			}),
		);
	assert(edges.length > 1 && edges.every((line) => new Set(line).size === 1));
	await verifyBadges("Waiting");
	await shot("start");
	assert(
		await middle
			.locator(".question-top button")
			.evaluateAll((els) =>
				els.every((e) => e.scrollWidth <= e.clientWidth + 1),
			),
	);
	await chat.fill("Keep the first two chapters");
	await chat.evaluate((el) => el.setSelectionRange(5, 11));
	await middle.locator(".read-log").evaluate((el) => {
		el.scrollTop -= 100;
	});
	const bounds = () =>
		pair.evaluate((root) => {
			const box = (el) => {
				const { x, y, width, height } = el.getBoundingClientRect();
				return [x, y, width, height];
			};
			const rects = [
				".side-middle",
				".side-list",
				"nav",
				".side-middle .read-header",
				".side-middle .read-log",
				".side-middle .composer",
			].map((s) => box(root.querySelector(s)));
			const log = root.querySelector(".side-middle .read-log");
			const field = root.querySelector(".side-middle .composer textarea");
			return {
				rects,
				scroll: log.scrollTop,
				selection: [field.selectionStart, field.selectionEnd],
				draft: field.value,
			};
		});
	const before = await bounds();
	assert.equal(before.rects[0][2], before.rects[1][2]);
	assert(before.scroll > 0);
	assert.deepEqual(before.selection, [5, 11]);
	async function unchanged(label) {
		const actual = await bounds();
		assert.deepEqual(actual, before, label);
		console.log(width, label, "column width", before.rects[0][2], "drift 0");
	}
	const head = await button(review, "Map review").elementHandle();
	await button(review, "Map review").click();
	assert(await head.evaluate((el) => el.isConnected));
	const tree = side.locator(".side-tree");
	await expect(tree).toBeVisible();
	await unchanged("open");
	const at = await tree.boundingBox();
	const reader = side.locator(".side-reader");
	const box = await reader.boundingBox();
	assert(box.y >= at.y + at.height);
	await link(reader.locator(".wait-links"), "Route index").click();
	await expect(tree.locator("[aria-current=true] b")).toHaveText("Route index");
	await link(tree, "Map checks").click();
	await expect(tree.locator("[aria-current=true] b")).toHaveText("Map checks");
	assert.deepEqual(await tree.boundingBox(), at);
	await unchanged("worker");
	await shot("worker");
	await event("news");
	await expect(side.getByText("Second proof", { exact: true })).toBeVisible();
	await expect(side).toContainText("1 question");
	await unchanged("news");
	await side.locator(".side-head [aria-expanded=true]").click();
	await expect(tree).toHaveCount(0);
	await unchanged("fold");
	const allow = button(side, "Allow");
	await allow.hover();
	await p.mouse.down();
	await event("replace");
	await expect(side.locator("pre")).toContainText("--guide inland");
	await p.mouse.up();
	await expect(allow).toBeEnabled();
	await verifyBadges("Waiting");
	await button(side, "Deny").click();
	await expect(side.locator(".permission")).toHaveCount(0);
	await unchanged("decision");
	await button(review, "2 more").click();
	await verifyBadges("Working");
	assert.notEqual(await tint(), initialTint);
	await expect(
		review.locator(".side-name").first().locator(".db-badge"),
	).toHaveAttribute("data-activity", "Asleep");
	await expect(side.locator("article").first()).toHaveAccessibleName(
		"Second proof",
	);
	await button(review, "Map review").click();
	for (const name of [
		"Print layout",
		"Tide tables",
		"Station signs",
		"Old maps",
	]) {
		await link(reader, name).click();
		await expect(side.locator(".side-head [aria-expanded=true] b")).toHaveText(
			name,
		);
	}
	const also = side.getByRole("region", { name: "Also open" });
	await side.locator(".side-head [aria-expanded=true]").click();
	await button(also, "1 more").click();
	await expect(also.locator("article")).toHaveCount(4);
	await button(also, "Close Old maps").click();
	await expect(also.locator("article")).toHaveCount(3);
	await button(also, "Close all").click();
	await expect(also).toHaveCount(0);
	await button(side, "Coastal walks").click();
	await expect(reader.locator(".node-copy")).toContainText("Six walks");
	await link(reader, "Coastal field guide").click();
	await unchanged("node");
	await button(review, "Map review").click();
	await button(side, "Open Map review in middle").click();
	await expect(middle.locator("h1")).toHaveText("Map review");
	await expect(side.getByRole("region", { name: "Reports to" })).toContainText(
		"Coastal field guide",
	);
	const watcher = button(
		side.getByRole("region", { name: "It watches" }),
		"Route index",
	);
	await watcher.click();
	await expect(watcher).toHaveAttribute("aria-expanded", "true");
	await expect(
		side.getByRole("region", { name: "It watches" }).locator(".side-reader"),
	).toContainText("Matching signs");
	await watcher.click();
	await expect(reader).toHaveCount(0);
	await button(p.locator(".side-tabs"), "Coastal field guide").click();
	await expect(tree.locator("[aria-current=true] b")).toHaveText("Map review");
	await unchanged("return");
	assert.deepEqual(
		await pair
			.locator(
				".side-name,.side-list,.reader,.question-top,.side-inside,.side-tree,.side-reader,.side-summary",
			)
			.evaluateAll((els) =>
				els
					.filter((e) => e.scrollWidth > e.clientWidth + 1)
					.map((e) => e.className),
			),
		[],
	);
	await link(tree, "Map checks").click({ modifiers: ["Alt"] });
	await expect(middle.locator("h1")).toHaveText("Map checks");
	const path = pair.locator("nav");
	await expect(path).toHaveAttribute(
		"title",
		"Coastal field guide / Map review / Route index / Map legend / Print colours / Map checks",
	);
	await expect(path).toHaveText("Coastal field guide / … / Map checks");
	await path.getByRole("button").first().click();
	await expect(middle.locator("h1")).toHaveText("Coastal field guide");
	await p.emulateMedia({ reducedMotion: "reduce" });
	await button(side, "Walk distances").dblclick();
	await expect(middle.locator("h1")).toHaveText("Walk distances");
	assert.equal(await middle.evaluate((el) => el.getAnimations().length), 0);
	await p.close();
}
