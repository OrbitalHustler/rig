const { closeSync } = require("node:fs");

module.exports = function admit(app) {
	// Even if the launcher dies, Quit and deployment must observe either
	// a live singleton or a child that can no longer become primary.
	const descriptor = process.env.RIG_STARTUP_FD;
	const activationToken = process.env.RIG_ACTIVATION_TOKEN;
	const request = process.env.RIG_OPEN_REQUEST;
	delete process.env.RIG_OPEN_REQUEST;
	delete process.env.RIG_STARTUP_FD;
	delete process.env.RIG_ACTIVATION_TOKEN;
	try {
		const acquired =
			request || activationToken
				? app.requestSingleInstanceLock({ activationToken, request })
				: app.requestSingleInstanceLock();
		// The launcher distinguishes refusal from an intentional early close.
		if (!acquired) app.exit(descriptor === undefined ? 0 : 21);
		return acquired;
	} finally {
		if (descriptor !== undefined) closeSync(Number(descriptor));
	}
};
