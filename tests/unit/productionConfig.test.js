const { test } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const jwt = require("../../backend/node_modules/jsonwebtoken");
const config = require("../../backend/src/config");
const app = require("../../backend/src/app");
const { seedUsers, DEV_SEED_PASSWORD } = require("../../scripts/seed");

test("requireJwtSecret refuses missing JWT_SECRET in production", () => {
	const origEnv = process.env.NODE_ENV;
	const origSecret = process.env.JWT_SECRET;
	process.env.NODE_ENV = "production";
	delete process.env.JWT_SECRET;

	try {
		assert.throws(
			() => config.requireJwtSecret(),
			/JWT_SECRET must be set in production/i,
		);
	} finally {
		process.env.NODE_ENV = origEnv;
		if (origSecret !== undefined) process.env.JWT_SECRET = origSecret;
		else delete process.env.JWT_SECRET;
	}
});

test("requireJwtSecret refuses JWT_SECRET shorter than 32 characters in production", () => {
	const origEnv = process.env.NODE_ENV;
	const origSecret = process.env.JWT_SECRET;
	process.env.NODE_ENV = "production";
	process.env.JWT_SECRET = "short-secret-less-than-32-chr"; // 29 chars

	try {
		assert.throws(
			() => config.requireJwtSecret(),
			/JWT_SECRET must be at least 32 characters long in production/i,
		);
	} finally {
		process.env.NODE_ENV = origEnv;
		if (origSecret !== undefined) process.env.JWT_SECRET = origSecret;
		else delete process.env.JWT_SECRET;
	}
});

test("requireJwtSecret accepts valid JWT_SECRET (>= 32 chars) in production", () => {
	const origEnv = process.env.NODE_ENV;
	const origSecret = process.env.JWT_SECRET;
	process.env.NODE_ENV = "production";
	const validSecret = "a-very-long-production-grade-jwt-secret-key-32chars";
	process.env.JWT_SECRET = validSecret;

	try {
		const result = config.requireJwtSecret();
		assert.equal(result, validSecret);
	} finally {
		process.env.NODE_ENV = origEnv;
		if (origSecret !== undefined) process.env.JWT_SECRET = origSecret;
		else delete process.env.JWT_SECRET;
	}
});

test("POST /api/reset is disabled in production with 403", async () => {
	const origEnv = process.env.NODE_ENV;
	process.env.NODE_ENV = "production";

	try {
		const res = await request(app).post("/api/reset");
		assert.equal(res.status, 403);
		assert.equal(res.body.success, false);
		assert.match(res.body.message, /disabled in production/i);
	} finally {
		process.env.NODE_ENV = origEnv;
	}
});

test("demo user account cannot access admin-only features", async () => {
	await seedUsers();

	// Log in as standard demo user
	const loginRes = await request(app)
		.post("/api/auth/login")
		.send({ email: "user@example.com", password: DEV_SEED_PASSWORD });
	assert.equal(loginRes.status, 200);

	const demoUserToken = loginRes.body.tokens.accessToken;
	assert.ok(demoUserToken);

	// Attempt to access admin-only project file
	const fileRes = await request(app)
		.get("/api/project/file?path=README.md")
		.set("Authorization", `Bearer ${demoUserToken}`);
	assert.equal(fileRes.status, 403);
	assert.equal(fileRes.body.file, undefined);
	assert.match(fileRes.body.message, /permissions/i);

	// Attempt to access admin-only project structure
	const structRes = await request(app)
		.get("/api/project/structure")
		.set("Authorization", `Bearer ${demoUserToken}`);
	assert.equal(structRes.status, 403);
	assert.equal(structRes.body.project, undefined);
	assert.match(structRes.body.message, /permissions/i);

	// Attempt to access admin-only project search
	const searchRes = await request(app)
		.get("/api/project/search?q=lavoro")
		.set("Authorization", `Bearer ${demoUserToken}`);
	assert.equal(searchRes.status, 403);
	assert.equal(searchRes.body.results, undefined);
	assert.match(searchRes.body.message, /permissions/i);
});
