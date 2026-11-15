const crypto = require("node:crypto");
const pinoHttp = require("pino-http");
const defaultLogger = require("../config/logger");

function createRequestLogger(options = {}) {
	const logger = options.logger || defaultLogger;

	return pinoHttp({
		logger,
		genReqId: (req, res) => {
			const clientReqId = req.headers["x-request-id"];
			const reqId =
				typeof clientReqId === "string" && clientReqId.trim()
					? clientReqId.trim()
					: crypto.randomUUID();
			res.setHeader("X-Request-Id", reqId);
			req.id = reqId;
			return reqId;
		},
		customLogLevel: (req, res, err) => {
			if (res.statusCode >= 500 || err) return "error";
			if (res.statusCode >= 400) return "warn";
			return "info";
		},
		customSuccessMessage: (req, res, responseTime) => {
			return `${req.method} ${req.originalUrl || req.url} ${res.statusCode} in ${responseTime}ms`;
		},
		customErrorMessage: (req, res, err) => {
			return `${req.method} ${req.originalUrl || req.url} ${res.statusCode} - ${err?.message || "Error"}`;
		},
		redact: {
			paths: [
				"req.headers.authorization",
				"req.headers.cookie",
				"req.body",
				"body",
				"token",
				"refreshToken",
				"password",
				"*.authorization",
				"*.token",
				"*.refreshToken",
				"*.password",
			],
			censor: "[REDACTED]",
		},
		serializers: {
			req(req) {
				return {
					id: req.id,
					method: req.method,
					url: req.originalUrl || req.url,
					path: req.path || req.originalUrl || req.url,
				};
			},
			res(res) {
				return {
					statusCode: res.statusCode,
				};
			},
		},
		...options,
	});
}

module.exports = {
	createRequestLogger,
};
