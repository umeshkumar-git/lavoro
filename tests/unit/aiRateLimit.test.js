const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const {
	createAiRateLimiter,
	getAiRateLimitKey,
	getAiRateLimitMax,
} = require("../../backend/src/middleware/rateLimit");
const { generateTokenPair } = require("../../backend/src/services/authService");

test("AI Rate Limiter: request #21 within a minute returns 429 with Retry-After header, and window resets afterward", async (t) => {
	t.mock.timers.enable({ apis: ["Date"] });

	const app = express();
	app.set("trust proxy", 1);
	app.use(express.json());

	const limiter = createAiRateLimiter({
		limit: 20,
		windowMs: 60 * 1000,
	});

	app.post("/api/chat", limiter, (req, res) => {
		res.json({ reply: "Hello from AI" });
	});

	// Make 20 requests under the limit
	for (let i = 1; i <= 20; i++) {
		const res = await request(app)
			.post("/api/chat")
			.set("X-Forwarded-For", "198.51.100.1")
			.send({ message: `Message ${i}` });
		assert.equal(res.status, 200, `Request ${i} should succeed with 200`);
	}

	// Request #21 must return 429 Too Many Requests
	const res21 = await request(app)
		.post("/api/chat")
		.set("X-Forwarded-For", "198.51.100.1")
		.send({ message: "Message 21" });

	assert.equal(res21.status, 429, "Request #21 must return 429");
	assert.ok(
		res21.headers["retry-after"],
		"429 response must include Retry-After header",
	);
	assert.equal(typeof res21.body.error, "string");

	// Advance time by 61 seconds to exceed window
	t.mock.timers.tick(61_000);

	// Request after window reset should succeed
	const resAfterReset = await request(app)
		.post("/api/chat")
		.set("X-Forwarded-For", "198.51.100.1")
		.send({ message: "Message after reset" });

	assert.equal(
		resAfterReset.status,
		200,
		"Request after reset window should succeed with 200",
	);
});

test("AI Rate Limiter: keys on authenticated user ID and isolates limits between users", async () => {
	const app = express();
	app.set("trust proxy", 1);
	app.use(express.json());

	const limiter = createAiRateLimiter({
		limit: 2,
		windowMs: 60 * 1000,
	});

	app.post("/api/chat", limiter, (req, res) => {
		res.json({ reply: "ok" });
	});

	const tokenUser1 = generateTokenPair({
		id: "user-1",
		email: "user1@example.com",
	}).accessToken;
	const tokenUser2 = generateTokenPair({
		id: "user-2",
		email: "user2@example.com",
	}).accessToken;

	// User 1 uses their quota
	const r1 = await request(app)
		.post("/api/chat")
		.set("Authorization", `Bearer ${tokenUser1}`)
		.send({ message: "msg 1" });
	assert.equal(r1.status, 200);

	const r2 = await request(app)
		.post("/api/chat")
		.set("Authorization", `Bearer ${tokenUser1}`)
		.send({ message: "msg 2" });
	assert.equal(r2.status, 200);

	const r3 = await request(app)
		.post("/api/chat")
		.set("Authorization", `Bearer ${tokenUser1}`)
		.send({ message: "msg 3" });
	assert.equal(r3.status, 429, "User 1 should be rate limited on 3rd request");

	// User 2 from the SAME IP is NOT blocked because rate limit is keyed on authenticated user ID
	const rUser2 = await request(app)
		.post("/api/chat")
		.set("Authorization", `Bearer ${tokenUser2}`)
		.send({ message: "msg 1" });
	assert.equal(
		rUser2.status,
		200,
		"User 2 should not be blocked by User 1 quota exhaustion",
	);
});

test("AI Rate Limiter: falls back to IP for unauthenticated requests", () => {
	const reqUnauth = {
		headers: {},
		ip: "203.0.113.195",
	};
	const key = getAiRateLimitKey(reqUnauth);
	assert.equal(key, "ip:203.0.113.195");

	const reqAuth = {
		user: { id: "usr_xyz789" },
		headers: {},
		ip: "203.0.113.195",
	};
	const authKey = getAiRateLimitKey(reqAuth);
	assert.equal(authKey, "user:usr_xyz789");
});

test("AI Rate Limiter: configurable limit via AI_RATE_LIMIT_PER_MIN environment variable", () => {
	const prevEnv = process.env.AI_RATE_LIMIT_PER_MIN;
	try {
		process.env.AI_RATE_LIMIT_PER_MIN = "50";
		assert.equal(getAiRateLimitMax(), 50);

		delete process.env.AI_RATE_LIMIT_PER_MIN;
		assert.equal(getAiRateLimitMax(), 20, "Should default to 20 when unset");
	} finally {
		if (prevEnv !== undefined) {
			process.env.AI_RATE_LIMIT_PER_MIN = prevEnv;
		} else {
			delete process.env.AI_RATE_LIMIT_PER_MIN;
		}
	}
});
