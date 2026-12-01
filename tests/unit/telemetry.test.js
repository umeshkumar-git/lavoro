const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const zlib = require("node:zlib");
const { execFile, spawn } = require("node:child_process");

const TELEMETRY_PATH = path.resolve(__dirname, "../../backend/src/config/telemetry.js");
const APP_PATH = path.resolve(__dirname, "../../backend/src/app.js");
const SERVER_PATH = path.resolve(__dirname, "../../backend/server.js");
const BACKEND_NODE_MODULES = path.resolve(__dirname, "../../backend/node_modules");

function decodeRequestBody(req, rawBuffer) {
	const encoding = String(req.headers["content-encoding"] || "").toLowerCase();
	if (encoding === "gzip") {
		return zlib.gunzipSync(rawBuffer).toString("utf8");
	}
	if (encoding === "deflate") {
		return zlib.inflateSync(rawBuffer).toString("utf8");
	}
	return rawBuffer.toString("utf8");
}

function parseSentryEnvelope(rawText) {
	const lines = rawText
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	const items = [];
	for (const line of lines) {
		try {
			items.push(JSON.parse(line));
		} catch {
			/* ignore non-JSON line */
		}
	}
	return items;
}

async function withMockCollector(run, options = {}) {
	const otlpTraces = [];
	const sentryEnvelopes = [];
	const unexpectedPaths = [];

	const server = http.createServer((req, res) => {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => {
			const text = decodeRequestBody(req, Buffer.concat(chunks));
			if (req.url === "/v1/traces") {
				if (options.otlpStatusCode && options.otlpStatusCode >= 400) {
					res.writeHead(options.otlpStatusCode, { "content-type": "application/json" });
					res.end('{"error":"collector error"}');
					return;
				}
				otlpTraces.push({ url: req.url, payload: JSON.parse(text) });
				res.writeHead(200, { "content-type": "application/json" });
				res.end("{}");
				return;
			}
			if (req.url && req.url.endsWith("/v1/metrics")) {
				res.writeHead(200, { "content-type": "application/json" });
				res.end("{}");
				return;
			}
			if (req.url && req.url.includes("/envelope")) {
				sentryEnvelopes.push({ url: req.url, items: parseSentryEnvelope(text) });
				res.writeHead(200, { "content-type": "application/json" });
				res.end('{"id":"test-event-id"}');
				return;
			}
			unexpectedPaths.push(req.url);
			res.writeHead(404);
			res.end();
		});
	});

	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address();

	try {
		return await run({ port, otlpTraces, sentryEnvelopes, unexpectedPaths });
	} finally {
		server.closeAllConnections?.();
		await new Promise((resolve) => server.close(resolve));
	}
}

function runTelemetryChild({ env = {}, script, timeoutMs = 15000 }) {
	return new Promise((resolve, reject) => {
		const child = execFile(
			process.execPath,
			["-e", script],
			{
				env: {
					...process.env,
					NODE_ENV: "test",
					...env,
				},
				timeout: timeoutMs,
			},
			(err, stdout, stderr) => {
				clearTimeout(hardKillTimer);
				if (err) {
					err.message += `\nstdout: ${stdout}\nstderr: ${stderr}`;
					reject(err);
					return;
				}
				resolve({ stdout, stderr });
			},
		);

		const hardKillTimer = setTimeout(() => {
			if (!child.killed) {
				child.kill("SIGKILL");
			}
		}, timeoutMs + 500);
		hardKillTimer.unref();
	});
}

function collectSpans(otlpPayloads) {
	const collected = [];
	for (const entry of otlpPayloads) {
		const payload = entry.payload || entry;
		for (const rs of payload.resourceSpans || []) {
			for (const ss of rs.scopeSpans || []) {
				for (const span of ss.spans || []) {
					collected.push({
						scope: ss.scope?.name || "",
						name: span.name,
						kind: span.kind,
					});
				}
			}
		}
	}
	return collected;
}

function extractServiceName(otlpPayload) {
	const attrs = otlpPayload.resourceSpans?.[0]?.resource?.attributes || [];
	const serviceAttr = attrs.find((a) => a.key === "service.name");
	return serviceAttr?.value?.stringValue || null;
}

function extractSentryErrorEvent(envelopes) {
	for (const env of envelopes) {
		for (const item of env.items) {
			if (item?.exception?.values?.length) {
				return item;
			}
		}
	}
	return null;
}

test("resolveOtlpTraceUrl normalizes base URLs, prefixes, queries, trailing slashes, explicit precedence, and protocols", () => {
	const prevDsn = process.env.SENTRY_DSN;
	const prevOtel = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
	const prevOtelTraces = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
	delete process.env.SENTRY_DSN;
	delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
	delete process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;

	try {
		delete require.cache[require.resolve(TELEMETRY_PATH)];
		const { resolveOtlpTraceUrl } = require(TELEMETRY_PATH);

		assert.equal(
			resolveOtlpTraceUrl({ OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example.com" }),
			"https://collector.example.com/v1/traces",
		);
		assert.equal(
			resolveOtlpTraceUrl({ OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example.com/" }),
			"https://collector.example.com/v1/traces",
		);
		assert.equal(
			resolveOtlpTraceUrl({
				OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example.com/v1/traces",
			}),
			"https://collector.example.com/v1/traces",
		);
		assert.equal(
			resolveOtlpTraceUrl({
				OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example.com/v1/traces/",
			}),
			"https://collector.example.com/v1/traces",
		);
		assert.equal(
			resolveOtlpTraceUrl({
				OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example.com/prefix",
			}),
			"https://collector.example.com/prefix/v1/traces",
		);
		assert.equal(
			resolveOtlpTraceUrl({
				OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example.com/prefix?token=abc",
			}),
			"https://collector.example.com/prefix/v1/traces?token=abc",
		);
		assert.equal(
			resolveOtlpTraceUrl({
				OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example.com",
				OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "https://traces.example.com/custom-ingest?k=1",
			}),
			"https://traces.example.com/custom-ingest?k=1",
		);
		assert.equal(
			resolveOtlpTraceUrl({ OTEL_EXPORTER_OTLP_ENDPOINT: "ftp://collector.example.com" }),
			null,
		);
	} finally {
		delete require.cache[require.resolve(TELEMETRY_PATH)];
		if (prevDsn !== undefined) process.env.SENTRY_DSN = prevDsn;
		if (prevOtel !== undefined) process.env.OTEL_EXPORTER_OTLP_ENDPOINT = prevOtel;
		if (prevOtelTraces !== undefined)
			process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = prevOtelTraces;
	}
});

test("Telemetry module is a safe no-op when both providers are disabled and shutdown is idempotent", async () => {
	const prevDsn = process.env.SENTRY_DSN;
	const prevOtel = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
	const prevOtelTraces = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
	delete process.env.SENTRY_DSN;
	delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
	delete process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;

	try {
		delete require.cache[require.resolve(TELEMETRY_PATH)];
		const telemetry = require(TELEMETRY_PATH);
		assert.equal(telemetry.sdk, null);
		assert.equal(telemetry.otlpTraceUrl, null);
		assert.equal(telemetry.isSentryInitialized(), false);
		assert.doesNotThrow(() =>
			telemetry.captureException(new Error("No-op error"), { statusCode: 500 }),
		);
		const p1 = telemetry.shutdown();
		const p2 = telemetry.shutdown();
		assert.equal(p1, p2, "Repeated shutdown calls must return the same idempotent promise");
		await p1;
	} finally {
		delete require.cache[require.resolve(TELEMETRY_PATH)];
		if (prevDsn !== undefined) process.env.SENTRY_DSN = prevDsn;
		if (prevOtel !== undefined) process.env.OTEL_EXPORTER_OTLP_ENDPOINT = prevOtel;
		if (prevOtelTraces !== undefined)
			process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = prevOtelTraces;
	}
});

test("Sentry-only mode preserves Sentry integrations and forwards statusCode in event extra context", async () => {
	await withMockCollector(async ({ port, otlpTraces, sentryEnvelopes }) => {
		const script = `
			const telemetry = require(${JSON.stringify(TELEMETRY_PATH)});
			const Sentry = require(${JSON.stringify(path.join(BACKEND_NODE_MODULES, "@sentry/node"))});
			(async () => {
				if (telemetry.sdk !== null) throw new Error("Expected sdk to be null in Sentry-only mode");
				if (!telemetry.isSentryInitialized()) throw new Error("Expected Sentry to be initialized");
				const integrations = Sentry.getClient().getOptions().integrations.map((i) => i.name);
				if (!integrations.includes("Http")) throw new Error("Expected Http integration in Sentry-only mode");
				telemetry.captureException(new Error("Sentry only error"), { statusCode: 502 });
				await telemetry.shutdown();
			})().catch((err) => { console.error(err); process.exit(1); });
		`;

		await runTelemetryChild({
			env: {
				SENTRY_DSN: `http://public@127.0.0.1:${port}/1`,
				OTEL_EXPORTER_OTLP_ENDPOINT: "",
			},
			script,
		});

		assert.equal(otlpTraces.length, 0);
		const errorEvent = extractSentryErrorEvent(sentryEnvelopes);
		assert.ok(errorEvent, "Expected parsed Sentry error event in envelope");
		assert.equal(errorEvent.exception.values[0].value, "Sentry only error");
		assert.equal(errorEvent.extra?.statusCode, 502);
	});
});

test("OTLP-only mode normalizes base collector endpoint to /v1/traces and exports structured spans", async () => {
	await withMockCollector(async ({ port, otlpTraces, sentryEnvelopes, unexpectedPaths }) => {
		const script = `
			const telemetry = require(${JSON.stringify(TELEMETRY_PATH)});
			const { trace } = require(${JSON.stringify(path.join(BACKEND_NODE_MODULES, "@opentelemetry/api"))});
			(async () => {
				if (!telemetry.sdk) throw new Error("Expected NodeSDK to initialize for base OTLP URL");
				if (telemetry.isSentryInitialized()) throw new Error("Expected Sentry to remain disabled");
				if (telemetry.otlpTraceUrl !== "http://127.0.0.1:${port}/v1/traces") {
					throw new Error("Unexpected resolved trace URL: " + telemetry.otlpTraceUrl);
				}
				const span = trace.getTracer("otel-only-test").startSpan("otlp-base-span");
				span.end();
				await telemetry.shutdown();
			})().catch((err) => { console.error(err); process.exit(1); });
		`;

		await runTelemetryChild({
			env: {
				SENTRY_DSN: "",
				OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
			},
			script,
		});

		assert.equal(sentryEnvelopes.length, 0);
		assert.deepEqual(unexpectedPaths, [], "Collector base URL must never post traces to '/'");
		assert.ok(otlpTraces.length >= 1, "Expected OTLP trace export payload");
		assert.equal(extractServiceName(otlpTraces[0].payload), "lavoro-backend");
		assert.ok(
			collectSpans(otlpTraces).some((s) => s.name === "otlp-base-span"),
			"Expected parsed OTLP span name 'otlp-base-span'",
		);
	});
});

test("OTLP-only mode accepts explicit /v1/traces endpoint without duplicating path", async () => {
	await withMockCollector(async ({ port, otlpTraces, unexpectedPaths }) => {
		const script = `
			const telemetry = require(${JSON.stringify(TELEMETRY_PATH)});
			const { trace } = require(${JSON.stringify(path.join(BACKEND_NODE_MODULES, "@opentelemetry/api"))});
			(async () => {
				if (telemetry.otlpTraceUrl !== "http://127.0.0.1:${port}/v1/traces") {
					throw new Error("Unexpected explicit trace URL: " + telemetry.otlpTraceUrl);
				}
				const span = trace.getTracer("otel-explicit-test").startSpan("otlp-explicit-span");
				span.end();
				await telemetry.shutdown();
			})().catch((err) => { console.error(err); process.exit(1); });
		`;

		await runTelemetryChild({
			env: {
				SENTRY_DSN: "",
				OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}/v1/traces/`,
			},
			script,
		});

		assert.deepEqual(unexpectedPaths, []);
		assert.ok(
			collectSpans(otlpTraces).some((s) => s.name === "otlp-explicit-span"),
			"Expected explicit /v1/traces endpoint to receive parsed span",
		);
	});
});

test("App initialization order enables OTel HTTP, Express, Router, and Pino spans without duplicate Sentry instrumentation", async () => {
	await withMockCollector(async ({ port, otlpTraces, sentryEnvelopes }) => {
		const script = `
			const app = require(${JSON.stringify(APP_PATH)});
			const telemetry = require(${JSON.stringify(TELEMETRY_PATH)});
			const Sentry = require(${JSON.stringify(path.join(BACKEND_NODE_MODULES, "@sentry/node"))});
			(async () => {
				if (!telemetry.sdk) throw new Error("Expected NodeSDK to initialize via app boot");
				if (!telemetry.isSentryInitialized()) throw new Error("Expected Sentry to initialize via app boot");
				const clientOptions = Sentry.getClient().getOptions();
				const integrationNames = clientOptions.integrations.map((i) => i.name);
				for (const dup of ["Http", "NodeFetch", "Express"]) {
					if (integrationNames.includes(dup)) {
						throw new Error("Unexpected duplicate Sentry integration alongside OTel: " + dup);
					}
				}
				for (const required of ["OnUncaughtException", "OnUnhandledRejection", "LinkedErrors", "RequestData"]) {
					if (!integrationNames.includes(required)) {
						throw new Error("Expected Sentry error integration to remain enabled: " + required);
					}
				}
				if (clientOptions.tracesSampleRate !== undefined) {
					throw new Error("Expected Sentry tracesSampleRate to be disabled when OTel owns tracing");
				}

				const srv = app.listen(0, "127.0.0.1");
				await new Promise((r) => srv.once("listening", r));
				const appPort = srv.address().port;
				const res = await fetch(\`http://127.0.0.1:\${appPort}/api/health\`);
				if (res.status !== 200) throw new Error("Unexpected health status: " + res.status);
				await new Promise((r) => srv.close(r));

				telemetry.captureException(new Error("Coexist app exception"), { statusCode: 503 });
				await telemetry.shutdown();
			})().catch((err) => { console.error(err); process.exit(1); });
		`;

		const { stdout } = await runTelemetryChild({
			env: {
				DATABASE_URL: ":memory:",
				JWT_SECRET: "ci-test-secret-at-least-32-chars-long",
				SENTRY_DSN: `http://public@127.0.0.1:${port}/1`,
				OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
			},
			script,
		});

		const spans = collectSpans(otlpTraces);
		assert.ok(
			spans.some((s) => s.scope === "@opentelemetry/instrumentation-http" && s.name === "GET /api/health"),
			`Expected @opentelemetry/instrumentation-http server span, got: ${JSON.stringify(spans)}`,
		);
		assert.ok(
			spans.some((s) => s.scope === "@opentelemetry/instrumentation-express"),
			`Expected @opentelemetry/instrumentation-express spans, got: ${JSON.stringify(spans)}`,
		);
		assert.ok(
			spans.some((s) => s.scope === "@opentelemetry/instrumentation-router"),
			`Expected @opentelemetry/instrumentation-router spans, got: ${JSON.stringify(spans)}`,
		);
		assert.equal(extractServiceName(otlpTraces[0].payload), "lavoro-backend");

		// Verify @opentelemetry/instrumentation-pino injected trace_id & span_id into HTTP log record
		const logLines = stdout
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line.startsWith("{"))
			.map((line) => {
				try {
					return JSON.parse(line);
				} catch {
					return null;
				}
			})
			.filter(Boolean);
		const healthLog = logLines.find((entry) => entry?.req?.url === "/api/health");
		assert.ok(healthLog, "Expected structured Pino request log for GET /api/health");
		assert.match(String(healthLog.trace_id || ""), /^[0-9a-f]{32}$/);
		assert.match(String(healthLog.span_id || ""), /^[0-9a-f]{16}$/);

		const errorEvent = extractSentryErrorEvent(sentryEnvelopes);
		assert.ok(errorEvent, "Expected Sentry exception event in coexistence mode");
		assert.equal(errorEvent.exception.values[0].value, "Coexist app exception");
		assert.equal(errorEvent.extra?.statusCode, 503);
	});
});

test("Invalid OTLP URLs with credentials/tokens, bad ports, or unsupported protocols never crash startup or leak secrets in logs", async () => {
	const sensitiveInputs = [
		{
			env: {
				OTEL_EXPORTER_OTLP_ENDPOINT:
					"https://alice:super-secret-password@collector.example.com:notaport/v1/traces?api_key=query-secret-123",
			},
			secrets: ["super-secret-password", "query-secret-123", "alice", "notaport"],
		},
		{
			env: {
				OTEL_EXPORTER_OTLP_TRACES_ENDPOINT:
					"ftp://bot:ftp-secret-456@collector.example.com/traces?token=ftp-tok-789",
			},
			secrets: ["ftp-secret-456", "ftp-tok-789", "bot"],
		},
	];

	for (const testCase of sensitiveInputs) {
		const script = `
			const telemetry = require(${JSON.stringify(TELEMETRY_PATH)});
			const app = require(${JSON.stringify(APP_PATH)});
			(async () => {
				if (telemetry.sdk !== null) throw new Error("Invalid OTLP URL must leave sdk null");
				if (telemetry.otlpTraceUrl !== null) throw new Error("Invalid OTLP URL must leave otlpTraceUrl null");
				if (telemetry.isSentryInitialized()) throw new Error("Malformed DSN must leave Sentry uninitialized");
				if (typeof app !== "function") throw new Error("Express app failed to initialize");
				await telemetry.shutdown();
			})().catch((err) => { console.error(err); process.exit(1); });
		`;

		const { stdout, stderr } = await runTelemetryChild({
			env: {
				...testCase.env,
				OTEL_EXPORTER_OTLP_ENDPOINT: testCase.env.OTEL_EXPORTER_OTLP_ENDPOINT || "",
				OTEL_EXPORTER_OTLP_TRACES_ENDPOINT:
					testCase.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || "",
				SENTRY_DSN: "invalid-dsn",
				JWT_SECRET: "ci-test-secret-at-least-32-chars-long",
			},
			script,
		});

		const combinedLogs = `${stdout}\n${stderr}`;
		for (const secret of testCase.secrets) {
			assert.equal(
				combinedLogs.includes(secret),
				false,
				`Logs must never expose sensitive URL secret/credential '${secret}'`,
			);
		}
	}
});

test("Unreachable or failing OTLP collector degrades safely during export and shutdown", async () => {
	// 1. HTTP 500 collector response
	await withMockCollector(
		async ({ port }) => {
			const script = `
				const telemetry = require(${JSON.stringify(TELEMETRY_PATH)});
				const { trace } = require(${JSON.stringify(path.join(BACKEND_NODE_MODULES, "@opentelemetry/api"))});
				(async () => {
					const span = trace.getTracer("failing-export-test").startSpan("failing-export-span");
					span.end();
					await telemetry.shutdown();
				})().catch((err) => { console.error(err); process.exit(1); });
			`;

			await runTelemetryChild({
				env: {
					SENTRY_DSN: "",
					OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}/v1/traces`,
					OTEL_BSP_EXPORT_TIMEOUT: "1000",
				},
				script,
			});
		},
		{ otlpStatusCode: 500 },
	);

	// 2. Completely closed port (connection refused)
	const probe = http.createServer();
	await new Promise((r) => probe.listen(0, "127.0.0.1", r));
	const closedPort = probe.address().port;
	await new Promise((r) => probe.close(r));

	await runTelemetryChild({
		env: {
			SENTRY_DSN: "",
			OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${closedPort}/v1/traces`,
			OTEL_BSP_EXPORT_TIMEOUT: "1000",
		},
		script: `
			const telemetry = require(${JSON.stringify(TELEMETRY_PATH)});
			const { trace } = require(${JSON.stringify(path.join(BACKEND_NODE_MODULES, "@opentelemetry/api"))});
			(async () => {
				const span = trace.getTracer("unreachable-test").startSpan("unreachable-span");
				span.end();
				await telemetry.shutdown();
			})().catch((err) => { console.error(err); process.exit(1); });
		`,
	});
});

test("Failure in one SDK shutdown does not block the other SDK from shutting down cleanly", async () => {
	await withMockCollector(async ({ port, sentryEnvelopes }) => {
		const script = `
			const telemetry = require(${JSON.stringify(TELEMETRY_PATH)});
			(async () => {
				telemetry.sdk.shutdown = async () => {
					throw new Error("Simulated OTel shutdown failure");
				};
				telemetry.captureException(new Error("Flush despite OTel shutdown failure"), { statusCode: 500 });
				await telemetry.shutdown();
			})().catch((err) => { console.error(err); process.exit(1); });
		`;

		const { stdout } = await runTelemetryChild({
			env: {
				SENTRY_DSN: `http://public@127.0.0.1:${port}/1`,
				OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}/v1/traces`,
			},
			script,
		});

		assert.match(stdout, /OpenTelemetry SDK shutdown failed/);
		const errorEvent = extractSentryErrorEvent(sentryEnvelopes);
		assert.ok(errorEvent, "Sentry event must still flush when OTel shutdown rejects");
		assert.equal(errorEvent.exception.values[0].value, "Flush despite OTel shutdown failure");
	});

	await withMockCollector(async ({ port, otlpTraces }) => {
		const script = `
			const telemetry = require(${JSON.stringify(TELEMETRY_PATH)});
			const Sentry = require(${JSON.stringify(path.join(BACKEND_NODE_MODULES, "@sentry/node"))});
			const { trace } = require(${JSON.stringify(path.join(BACKEND_NODE_MODULES, "@opentelemetry/api"))});
			(async () => {
				Sentry.close = async () => {
					throw new Error("Simulated Sentry shutdown failure");
				};
				const span = trace.getTracer("sentry-close-fail").startSpan("otel-flushed-despite-sentry-err");
				span.end();
				await telemetry.shutdown();
			})().catch((err) => { console.error(err); process.exit(1); });
		`;

		const { stdout } = await runTelemetryChild({
			env: {
				SENTRY_DSN: `http://public@127.0.0.1:${port}/1`,
				OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}/v1/traces`,
			},
			script,
		});

		assert.match(stdout, /Sentry shutdown failed/);
		assert.ok(
			collectSpans(otlpTraces).some((s) => s.name === "otel-flushed-despite-sentry-err"),
			"OTel spans must still flush when Sentry.close rejects",
		);
	});
});

test("Repeated telemetry.shutdown calls return identical promise and execute SDK shutdowns once", async () => {
	await withMockCollector(async ({ port }) => {
		const script = `
			const telemetry = require(${JSON.stringify(TELEMETRY_PATH)});
			const Sentry = require(${JSON.stringify(path.join(BACKEND_NODE_MODULES, "@sentry/node"))});
			(async () => {
				let sdkCalls = 0;
				let sentryCalls = 0;
				const origSdkShutdown = telemetry.sdk.shutdown.bind(telemetry.sdk);
				const origSentryClose = Sentry.close.bind(Sentry);
				telemetry.sdk.shutdown = () => {
					sdkCalls++;
					return origSdkShutdown();
				};
				Sentry.close = (timeout) => {
					sentryCalls++;
					return origSentryClose(timeout);
				};

				const p1 = telemetry.shutdown();
				const p2 = telemetry.shutdown();
				if (p1 !== p2) throw new Error("Expected p1 === p2 for repeated shutdown() calls");
				await Promise.all([p1, p2]);
				await telemetry.shutdown();
				if (sdkCalls !== 1) throw new Error("Expected sdk.shutdown() once, got " + sdkCalls);
				if (sentryCalls !== 1) throw new Error("Expected Sentry.close() once, got " + sentryCalls);
			})().catch((err) => { console.error(err); process.exit(1); });
		`;

		await runTelemetryChild({
			env: {
				SENTRY_DSN: `http://public@127.0.0.1:${port}/1`,
				OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}/v1/traces`,
			},
			script,
		});
	});
});

test("Server gracefulShutdown flushes HTTP/Express telemetry cleanly and handles repeated SIGTERM/SIGINT idempotently", async () => {
	await withMockCollector(async ({ port, otlpTraces }) => {
		const child = spawn(process.execPath, [SERVER_PATH], {
			env: {
				...process.env,
				PORT: "0",
				NODE_ENV: "test",
				DATABASE_URL: ":memory:",
				JWT_SECRET: "ci-test-secret-at-least-32-chars-long",
				SENTRY_DSN: `http://public@127.0.0.1:${port}/1`,
				OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
			},
			stdio: ["ignore", "pipe", "pipe"],
		});

		let stdout = "";
		let stderr = "";
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString("utf8");
		});

		try {
			const listeningPort = await new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					child.kill("SIGKILL");
					reject(new Error(`Server failed to boot cleanly: ${stdout}\n${stderr}`));
				}, 10000);

				child.stdout.on("data", (chunk) => {
					stdout += chunk.toString("utf8");
					const match = stdout.match(/http:\/\/localhost:(\d+)/);
					if (match && stdout.includes("Health check:")) {
						clearTimeout(timer);
						resolve(Number(match[1]));
					}
				});
				child.on("error", (err) => {
					clearTimeout(timer);
					reject(err);
				});
			});

			const healthRes = await fetch(`http://127.0.0.1:${listeningPort}/api/health`);
			assert.equal(healthRes.status, 200);

			const exitPromise = new Promise((resolve, reject) => {
				const exitTimer = setTimeout(() => {
					child.kill("SIGKILL");
					reject(new Error(`Server shutdown timed out: ${stdout}\n${stderr}`));
				}, 10000);
				child.on("exit", (code, signal) => {
					clearTimeout(exitTimer);
					resolve({ code, signal });
				});
			});

			// Send repeated SIGTERM and SIGINT to verify idempotent shutdown without double cleanup
			child.kill("SIGTERM");
			child.kill("SIGINT");
			child.kill("SIGTERM");

			const result = await exitPromise;
			assert.equal(result.code, 0, `Expected exit 0, stderr: ${stderr}`);
			assert.match(stdout, /Graceful shutdown complete\./);
			const shutdownOccurrences = stdout.match(/Graceful shutdown complete\./g) || [];
			assert.equal(shutdownOccurrences.length, 1, "Shutdown must run exactly once");

			const spans = collectSpans(otlpTraces);
			assert.ok(spans.length >= 1, "Expected gracefulShutdown to flush OTLP HTTP spans");
			assert.ok(
				spans.some((s) => s.scope === "@opentelemetry/instrumentation-http" && s.name === "GET /api/health"),
				"Expected gracefulShutdown to flush HTTP server span from /api/health",
			);
			assert.ok(
				spans.some((s) => s.scope === "@opentelemetry/instrumentation-express"),
				"Expected gracefulShutdown to flush Express spans from /api/health",
			);
			assert.equal(extractServiceName(otlpTraces[0].payload), "lavoro-backend");
		} finally {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill("SIGKILL");
			}
		}
	});
});
