const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const request = require("supertest");
const app = require("../../backend/src/app");
const ai = app.ai;

test("SSE Stream: /api/chat/stream returns correct headers and event sequence (token -> done)", async () => {
	const res = await request(app)
		.post("/api/chat/stream")
		.send({ message: "Hello stream test" })
		.expect(200);

	// 1. Verify SSE headers
	assert.match(res.headers["content-type"], /text\/event-stream/);
	assert.match(res.headers["cache-control"], /no-cache/);
	assert.match(res.headers["connection"], /keep-alive/);

	// 2. Verify event sequence
	const text = res.text;
	assert.ok(text.includes("event: token"), "Response should include 'event: token'");
	assert.ok(text.includes("event: done"), "Response should include 'event: done'");

	// Token event should precede done event
	const tokenIndex = text.indexOf("event: token");
	const doneIndex = text.indexOf("event: done");
	assert.ok(
		tokenIndex < doneIndex,
		"Token events must arrive before the done event",
	);

	// Parse at least one token payload
	const tokenMatch = text.match(/event:\s*token\s*\ndata:\s*(\{.*\})/);
	assert.ok(tokenMatch, "Should have parseable token data JSON");
	const parsedToken = JSON.parse(tokenMatch[1]);
	assert.equal(typeof parsedToken.text, "string");
});

test("SSE Stream: /api/ai/stream remains supported for backward compatibility", async () => {
	const res = await request(app)
		.post("/api/ai/stream")
		.send({ message: "Hello backwards compat" })
		.expect(200);

	assert.match(res.headers["content-type"], /text\/event-stream/);
	assert.ok(res.text.includes("event: token"));
	assert.ok(res.text.includes("event: done"));
});

test("SSE Stream: client disconnect triggers upstream abort signal", async () => {
	let upstreamSignal = null;

	// Mock ai.stream to observe upstream signal
	const originalStream = ai.stream.bind(ai);
	ai.stream = async function* (options) {
		upstreamSignal = options.signal;
		yield { type: "token", text: "Starting..." };

		// Hang to simulate active stream waiting for client disconnect
		for (let i = 0; i < 20; i++) {
			if (options.signal?.aborted) {
				return;
			}
			await new Promise((r) => setTimeout(r, 50));
			yield { type: "token", text: `Chunk ${i} ` };
		}
	};

	try {
		const server = http.createServer(app);
		await new Promise((resolve) => server.listen(0, resolve));
		const port = server.address().port;

		await new Promise((resolve, reject) => {
			const req = http.request(
				{
					hostname: "127.0.0.1",
					port,
					path: "/api/chat/stream",
					method: "POST",
					headers: {
						"Content-Type": "application/json",
					},
				},
				(res) => {
					res.on("data", () => {
						// Immediately abort/destroy client request upon first chunk
						req.destroy();
					});
				},
			);

			req.on("error", () => {
				// Expected error from req.destroy()
			});

			req.write(JSON.stringify({ message: "Test abort" }));
			req.end();

			// Give server 250ms to receive req.on("close") and abort upstream signal
			setTimeout(() => {
				try {
					assert.ok(upstreamSignal, "Upstream signal should have been captured");
					assert.equal(
						upstreamSignal.aborted,
						true,
						"Upstream signal must be marked aborted on client disconnect",
					);
					server.close(resolve);
				} catch (err) {
					server.close(() => reject(err));
				}
			}, 250);
		});
	} finally {
		ai.stream = originalStream;
	}
});

test("SSE Stream: upstream failure emits error event", async () => {
	const originalStream = ai.stream.bind(ai);
	ai.stream = async function* () {
		yield { type: "token", text: "Starting..." };
		const err = new Error("Upstream AI failure");
		err.statusCode = 500;
		throw err;
	};

	try {
		const res = await request(app)
			.post("/api/chat/stream")
			.send({ message: "Trigger stream failure" });

		assert.equal(res.status, 200);
		assert.ok(res.text.includes("event: error"));
		const errorMatch = res.text.match(/event:\s*error\s*\ndata:\s*(\{.*\})/);
		assert.ok(errorMatch);
		const parsedError = JSON.parse(errorMatch[1]);
		assert.ok(parsedError.error || parsedError.message);
	} finally {
		ai.stream = originalStream;
	}
});
