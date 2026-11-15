const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const pino = require("pino");
const { createRequestLogger } = require("../../backend/src/middleware/requestLogger");
const app = require("../../backend/src/app");

test("Structured Logging: generates request ID, returns X-Request-Id header, and preserves client X-Request-Id", async () => {
	// Case 1: Server generates request ID
	const resAuto = await request(app).get("/api/health");
	assert.equal(resAuto.status, 200);
	const generatedId = resAuto.headers["x-request-id"];
	assert.ok(generatedId, "Response must include X-Request-Id header");
	assert.ok(generatedId.length >= 10, "Generated ID should be a UUID/valid ID");

	// Case 2: Client provides X-Request-Id
	const clientTraceId = "trace-client-abc-987654";
	const resClient = await request(app)
		.get("/api/health")
		.set("X-Request-Id", clientTraceId);

	assert.equal(resClient.status, 200);
	assert.equal(
		resClient.headers["x-request-id"],
		clientTraceId,
		"Response X-Request-Id must match client provided value",
	);
});

test("Structured Logging: logs method, path, status, and duration", async () => {
	const logRecords = [];
	const memoryStream = {
		write(msg) {
			try {
				logRecords.push(JSON.parse(msg));
			} catch {
				/* ignore non-json */
			}
		},
	};

	const testLogger = pino({ level: "info" }, memoryStream);
	const testApp = express();
	testApp.use(createRequestLogger({ logger: testLogger }));
	testApp.get("/api/metrics-test", (req, res) => {
		res.status(200).json({ ok: true });
	});

	const res = await request(testApp)
		.get("/api/metrics-test")
		.set("X-Request-Id", "req-metrics-123")
		.expect(200);

	assert.equal(res.headers["x-request-id"], "req-metrics-123");
	assert.ok(logRecords.length > 0, "Log line should have been recorded");

	const logLine = logRecords.find((r) => r.req?.id === "req-metrics-123");
	assert.ok(logLine, "Log line with request ID should exist");

	// Method, path, status, duration
	assert.equal(logLine.req.method, "GET");
	assert.equal(logLine.req.url, "/api/metrics-test");
	assert.equal(logLine.res.statusCode, 200);
	assert.equal(typeof logLine.responseTime, "number");
	assert.ok(logLine.responseTime >= 0, "Duration (responseTime) must be recorded");
});

test("Structured Logging: redacts request bodies, tokens, and Authorization headers", async () => {
	let rawLogOutput = "";
	const memoryStream = {
		write(chunk) {
			rawLogOutput += String(chunk);
		},
	};

	const testLogger = pino({ level: "info" }, memoryStream);
	const testApp = express();
	testApp.use(express.json());
	testApp.use(createRequestLogger({ logger: testLogger }));

	testApp.post("/api/auth/test-endpoint", (req, res) => {
		res.status(200).json({ authenticated: true });
	});

	const secretBearer = "Bearer secret-token-abcdef123456";
	const secretPassword = "super-confidential-password-999";
	const sensitiveBodyData = "sensitive-credit-card-info-4111";

	await request(testApp)
		.post("/api/auth/test-endpoint")
		.set("Authorization", secretBearer)
		.set("X-Request-Id", "redact-test-req-id")
		.send({
			email: "user@example.com",
			password: secretPassword,
			token: "secret-token-val-888",
			card: sensitiveBodyData,
		})
		.expect(200);

	// ASSERTION: Never log request bodies, tokens, or the Authorization header
	assert.equal(
		rawLogOutput.includes(secretBearer),
		false,
		"Security violation: Authorization header leaked into log output",
	);
	assert.equal(
		rawLogOutput.includes("secret-token-abcdef123456"),
		false,
		"Security violation: Bearer token leaked into log output",
	);
	assert.equal(
		rawLogOutput.includes(secretPassword),
		false,
		"Security violation: password leaked into log output",
	);
	assert.equal(
		rawLogOutput.includes(sensitiveBodyData),
		false,
		"Security violation: request body content leaked into log output",
	);
	assert.equal(
		rawLogOutput.includes("secret-token-val-888"),
		false,
		"Security violation: token field leaked into log output",
	);
});
