const pages = [
	[
		0,
		"Atlas",
		"## Release 2.4\n\nShip the session fix ahead of the mobile rollout.",
	],
	[
		1,
		"Authentication",
		"## Session reliability\n\nKeep people signed in across browser tabs.",
	],
	[
		2,
		"Investigate refresh tokens",
		"Two tabs send the same token. The second request returns 401.",
	],
	[
		2,
		"Implement fix",
		`## Session refresh

Keep both tabs signed in when the session expires.
Only one tab should rotate the refresh token.

## Implementation

- [x] Reproduce the race in two browser tabs
- [x] Acquire a lock before rotating the token
- [ ] Retry the original request once
- [ ] Verify sign-out clears the pending retry`,
		`## Failure handling

A timeout can be temporary. Keep the session intact until the server confirms that the refresh token was revoked.`,
		`## Test plan

1. Open the dashboard and the inbox in separate tabs.
2. Advance the clock past the access token expiry.
3. Reload both tabs and inspect the network trace.
4. Confirm one refresh and two successful requests.

Repeat with a slow connection and a suspended tab.

## Rollout

Start with the internal workspace. Compare refresh failures against the previous build before enabling it for everyone.

## Notes from yesterday

The second tab can miss a broadcast while it is asleep. Read the current session again after acquiring the lock. Avoid logging the token itself in the browser trace.`,
	],
	[
		2,
		"Review",
		"## Review notes\n\nCheck for stale promises after sign-out and retry loops on 401.",
	],
	[5, "Session audit", "Verify that revoked credentials stay revoked."],
	[1, "Billing", "Check mid-cycle upgrades."],
	[7, "Proration tests", "Cover leap years and annual plans."],
	[
		1,
		"Release notes",
		"## 2.4\n\n- More reliable sign-in across browser tabs\n- Clearer invoice totals",
	],
	[0, "Workbench", "## Local tools\n\nReduce the time to first build."],
	[
		10,
		"CI cleanup",
		"Measure dependency downloads before changing the cache key.",
	],
	[10, "CLI shortcuts", "Collect common release commands."],
	[0, "Notebook", "## This week\n\n- Prepare the demo\n- Review release notes"],
	[13, "Reading list", "Browser lifecycle events"],
	[13, "Weekly notes", "Track sign-in errors after rollout."],
].map(([parent, title, ...notes], i) => ({ parent, title, notes, id: i + 1 }));
const page = (id) => pages.find((p) => p.id === id);
const chats = [];
function add(title, provider, state, update, extra = {}) {
	const c = {
		title,
		provider,
		state,
		update,
		id: 101 + chats.length,
		owner: 4,
		draft: "",
		messages: [],
		...extra,
	};
	chats.push(c);
	return c;
}
add(
	"Failure cases",
	"Claude",
	"ask",
	"Should a revoked token sign out every tab?",
	{
		prompt:
			"Review the retry path. Separate network errors from revoked sessions.",
		context:
			"Timeouts now leave the session intact. A revoked token still clears only the current tab.",
	},
);
add("Refresh lock", "Codex", "active", "Checking retries after sign-out.", {
	prompt: "Keep both tabs signed in with a single refresh request.",
	context:
		"I moved rotation under a browser lock. Both tabs now read the new session before retrying.",
	result: [
		"Network trace",
		"10:24",
		"00 ms   Dashboard    GET /feed       401\n03 ms   Inbox        GET /mail       401\n09 ms   Dashboard    POST /refresh   200\n42 ms   Dashboard    GET /feed       200\n46 ms   Inbox        GET /mail       200\n\nOne rotation. Both requests recovered.",
	],
});
function future(title, provider, state, update, extra) {
	add(title, provider, state, update, { future: true, ...extra });
}
future(
	"Offline recovery",
	"Codex",
	"ask",
	"Retry on reconnect or wait for a reload?",
	{
		source: 102,
		context: "Replaying a pending write could create a duplicate.",
	},
);
future(
	"Browser coverage",
	"Claude",
	"active",
	"Running WebKit with a suspended tab.",
	{
		source: 102,
		result: [
			"Test matrix",
			"10:19",
			"Chromium    12 / 12 passed\nFirefox     12 / 12 passed\nWebKit      10 / 12 passed\n\nTwo background-tab cases are still under investigation.",
		],
	},
);
future("Session audit", "Codex", "done", "No tokens appeared in the logs.", {
	source: 101,
	result: [
		"Audit notes",
		"10:12",
		"Checked the browser console, server logs and retry headers. Only request IDs were recorded.",
	],
});
future(
	"Rollout plan",
	"Claude",
	"active",
	"Comparing sign-in errors across builds.",
);
future(
	"Journal keeper",
	"Claude",
	"eye",
	"Record decisions and skip routine progress.",
	{
		source: 102,
		result: [
			"Journal",
			"10:25",
			"10:02   Reproduced the race in two tabs.\n10:18   Chose a browser lock for rotation.\n10:24   Confirmed one refresh in the trace.",
		],
	},
);
future(
	"Silent reviewer",
	"Codex",
	"eye",
	"Flag retry loops with a reproducible example.",
	{ source: 101 },
);
future(
	"Live tester",
	"Codex",
	"eye",
	"Check the two-tab scenario after each build.",
	{ source: 102 },
);
globalThis.byId = (id) => page(id) || chats.find((c) => c.id === id);
