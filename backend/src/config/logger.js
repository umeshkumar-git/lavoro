const pino = require("pino");

const logger = pino({
	name: "lavoro-backend",
	level: process.env.LOG_LEVEL || "info",
	timestamp: pino.stdTimeFunctions.isoTime,
	redact: {
		paths: [
			"authorization",
			"headers.authorization",
			"req.headers.authorization",
			"req.body",
			"body",
			"password",
			"token",
			"refreshToken",
			"*.authorization",
			"*.token",
			"*.refreshToken",
			"*.password",
		],
		censor: "[REDACTED]",
	},
	formatters: {
		bindings(bindings) {
			return { ...bindings, service: "lavoro-backend" };
		},
	},
});

module.exports = logger;
