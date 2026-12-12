import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import GithubSlugger from "github-slugger";
import { marked } from "marked";

const mode = process.argv[2];
const staged = mode === "staged";
const format = mode === "format";
function git(...args) {
	return execFileSync("git", args, { encoding: "utf8" })
		.split("\0")
		.filter(Boolean);
}
const tracked = git(
	"ls-files",
	"-z",
	"--cached",
	"--others",
	"--exclude-standard",
);
const changed = () =>
	git(
		"diff",
		"--name-only",
		"-z",
		"--diff-filter=ACMR",
		...(staged ? ["--cached"] : ["HEAD"]),
	);
const files = staged
	? changed()
	: format
		? [
				...new Set([
					...changed(),
					...git("ls-files", "-z", "--others", "--exclude-standard"),
				]),
			]
		: tracked;
const biome = resolve(import.meta.dirname, "../node_modules/.bin/biome");
const frontend = [];
const scratch = staged ? mkdtempSync(resolve(tmpdir(), "rig-stage-")) : null;
if (scratch)
	process.on("exit", () => rmSync(scratch, { force: true, recursive: true }));
function fail(file, message) {
	console.error(file, message);
	process.exitCode = 1;
}
for (const file of files) {
	if (!staged && !existsSync(file)) continue;
	if (["package-lock.json", "Cargo.lock"].includes(file)) continue;
	const source = staged
		? execFileSync("git", ["show", `:${file}`], { encoding: "utf8" })
		: readFileSync(file, "utf8");
	if (
		!format &&
		!source.includes("\0") &&
		(/[ \t]+$/m.test(source) || /\n\n$/.test(source))
	)
		fail(file, "trailing whitespace");
	if (file.endsWith(".rs")) {
		if (!format && /^\s*(?:std::)?dbg!\s*\(/m.test(source))
			fail(file, "remove dbg! statement");
		const args = ["--edition", "2024", "--config", "skip_children=true"];
		if (format) execFileSync("rustfmt", [...args, file]);
		else if (
			execFileSync("rustfmt", args, { input: source, encoding: "utf8" }) !==
			source
		)
			fail(file, "run rustfmt");
	}
	if (/\.(?:[cm]?[jt]sx?|json|css)$/.test(file)) {
		if (staged) {
			const path = resolve(scratch, file);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, source);
			frontend.push(path);
		} else frontend.push(file);
	}
	if (mode === "check" && file.endsWith(".md")) {
		marked.walkTokens(marked.lexer(source), (token) => {
			if (
				!["link", "image"].includes(token.type) ||
				/^(?:\w+:|\/\/)/.test(token.href)
			)
				return;
			const [path, anchor] = decodeURIComponent(token.href).split("#");
			const target = path ? resolve(dirname(file), path) : resolve(file);
			if (!existsSync(target)) {
				fail(file, `missing ${token.href}`);
				return;
			}
			if (anchor && target.endsWith(".md")) {
				const slugger = new GithubSlugger();
				const ids = marked
					.lexer(readFileSync(target, "utf8"))
					.filter((t) => t.type === "heading")
					.map((t) => slugger.slug(t.text));
				if (!ids.includes(anchor)) fail(file, `missing ${token.href}`);
			}
		});
	}
}
if (frontend.length)
	execFileSync(
		biome,
		["check", format ? "--write" : "--error-on-warnings", ...frontend],
		{ stdio: "inherit", cwd: scratch ?? process.cwd() },
	);
