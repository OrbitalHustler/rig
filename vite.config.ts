import { defineConfig } from "vite";
export default defineConfig({
	build: {
		rolldownOptions: {
			output: {
				codeSplitting: {
					groups: [
						{ name: "editor", test: /node_modules\/(@codemirror|@lezer)\// },
						{
							name: "react",
							test: /node_modules\/(react|react-dom|scheduler)\//,
						},
					],
				},
			},
			onLog(level, log, forward) {
				// This bundle runs exclusively in the browser.
				if (
					log.code === "MODULE_LEVEL_DIRECTIVE" &&
					log.message.includes("use client")
				)
					return;
				forward(level, log);
			},
		},
	},
});
