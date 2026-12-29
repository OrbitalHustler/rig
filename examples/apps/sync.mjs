// Counter is the source for the common protocol. Ship ordinary files in
// both bundles so either directory works on its own, even after publication.
import assert from "node:assert/strict";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

for (const name of ["server.py", "frontend/client.js", "frontend/base.css"]) {
	const source = join(import.meta.dirname, "counter", name);
	const destination = join(import.meta.dirname, "kanban", name);
	if (process.argv.includes("--check")) {
		assert.equal(
			readFileSync(source, "utf8"),
			readFileSync(destination, "utf8"),
			"Run node examples/apps/sync.mjs",
		);
	} else {
		copyFileSync(source, destination);
	}
}
