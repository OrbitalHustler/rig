// Entry point for fixture-pages.mjs only. Core runs in trial mode.
const { join } = require("node:path");
process.env.RIG_APP_FIXTURE = join(process.env.RIG_PROFILE_DIR, "apps");
process.env.PATH = `${join(__dirname, "../../.rig/venv/bin")}:${process.env.PATH}`;
require("../main.cjs");
