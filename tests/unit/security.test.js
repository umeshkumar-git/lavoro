const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const request = require("supertest");
const jwt = require("../../backend/node_modules/jsonwebtoken");
const app = require("../../backend/src/app");
const config = require("../../backend/src/config");

const adminToken = jwt.sign(
	{ sub: "admin-sec-1", email: "admin-sec@example.com", role: "admin" },
	config.jwt.secret,
);
const userToken = jwt.sign(
	{ sub: "user-sec-1", email: "user-sec@example.com", role: "user" },
	config.jwt.secret,
);

test("helmet applies standard security headers across HTTP responses", async () => {
	const res = await request(app).get("/api/health");
	assert.equal(res.status, 200);

	// Helmet security headers
	assert.equal(res.headers["x-content-type-options"], "nosniff");
	assert.equal(res.headers["x-frame-options"], "SAMEORIGIN");
	assert.equal(res.headers["x-dns-prefetch-control"], "off");
	assert.ok(res.headers["content-security-policy"], "CSP header should be present");
	assert.match(res.headers["content-security-policy"], /default-src 'self'/);
});

test("zod schema validation rejects invalid profile updates with 400", async () => {
	const res = await request(app)
		.post("/api/profile")
		.send({ focusAreas: "this should be an array" });

	assert.equal(res.status, 400);
	assert.equal(res.body.success, false);
	assert.ok(Array.isArray(res.body.errors));
	assert.ok(res.body.errors.some((e) => e.field === "focusAreas"));
});

test("zod schema validation rejects invalid task payloads with 400 and descriptive errors", async () => {
	// Missing title
	const missingTitle = await request(app).post("/api/tasks").send({ priority: "high" });

	assert.equal(missingTitle.status, 400);
	assert.ok(missingTitle.body.errors.some((e) => e.field === "title"));

	// Invalid priority enum
	const invalidPriority = await request(app)
		.post("/api/tasks")
		.send({ title: "Test task", priority: "critical" });

	assert.equal(invalidPriority.status, 400);
	assert.ok(invalidPriority.body.errors.some((e) => e.field === "priority"));
});

test("zod schema validation rejects reminders missing schedule times with 400", async () => {
	const res = await request(app).post("/api/reminders").send({ title: "Check logs" }); // Missing when / time

	assert.equal(res.status, 400);
	assert.match(res.body.message, /scheduled time/i);
});

test("zod schema validation rejects empty chat messages with 400", async () => {
	const res = await request(app).post("/api/ai/chat").send({ message: "   " }); // whitespace only

	assert.equal(res.status, 400);
	assert.match(res.body.message, /Message cannot be empty/i);
});

test("zod schema validation rejects malformed login credentials with 400", async () => {
	const res = await request(app)
		.post("/api/auth/login")
		.send({ email: "invalid-email-format", password: "short" });

	assert.equal(res.status, 400);
	assert.ok(res.body.errors.length >= 1);
});

test("auth rate limiter restricts /api/auth/login to max attempts per IP with 429", async () => {
	const targetIp = "203.0.113.88";
	const attempts = 5;

	// Exhaust the allowed attempts
	for (let i = 0; i < attempts; i++) {
		const res = await request(app)
			.post("/api/auth/login")
			.set("X-Forwarded-For", targetIp)
			.send({ email: "attacker@example.com", password: "wrong-password-here" });

		// Should fail authentication with 401, not 429 yet
		assert.equal(res.status, 401, `Attempt ${i + 1} should be authenticated (401)`);
	}

	// 6th attempt should be rejected by the rate limiter
	const blockedRes = await request(app)
		.post("/api/auth/login")
		.set("X-Forwarded-For", targetIp)
		.send({ email: "attacker@example.com", password: "wrong-password-here" });

	assert.equal(
		blockedRes.status,
		429,
		"6th attempt from the same IP must be rate-limited (429)",
	);
	assert.match(blockedRes.body.message, /too many login attempts/i);

	// A different IP should still be allowed through
	const freshIpRes = await request(app)
		.post("/api/auth/login")
		.set("X-Forwarded-For", "203.0.113.89")
		.send({ email: "attacker@example.com", password: "wrong-password-here" });

	assert.equal(
		freshIpRes.status,
		401,
		"Different IP should not be blocked by target IP's limit",
	);
});

test("/api/project/file rejects path traversal attempts with 400 and never returns content", async () => {
	// 1. ../ traversal
	const dotDotRes = await request(app)
		.get("/api/project/file?path=../../etc/passwd")
		.set("Authorization", `Bearer ${adminToken}`);
	assert.equal(dotDotRes.status, 400);
	assert.equal(dotDotRes.body.file, undefined);

	// 2. Encoded traversal (%2e%2e%2f)
	const encodedRes = await request(app)
		.get("/api/project/file?path=%2e%2e%2f%2e%2e%2fetc%2fpasswd")
		.set("Authorization", `Bearer ${adminToken}`);
	assert.equal(encodedRes.status, 400);
	assert.equal(encodedRes.body.file, undefined);

	// 3. Absolute path
	const absRes = await request(app)
		.get("/api/project/file?path=/etc/passwd")
		.set("Authorization", `Bearer ${adminToken}`);
	assert.equal(absRes.status, 400);
	assert.equal(absRes.body.file, undefined);

	// Null byte
	const nullRes = await request(app)
		.get("/api/project/file?path=package.json%00.png")
		.set("Authorization", `Bearer ${adminToken}`);
	assert.equal(nullRes.status, 400);
	assert.equal(nullRes.body.file, undefined);
});

test("/api/project/file rejects symlink escaping the project root", async () => {
	const projectRoot = config.projectRoot;
	const tempTarget = path.join(os.tmpdir(), "lavoro-test-outside.txt");
	const symlinkPath = path.join(projectRoot, "test-symlink.txt");
	fs.writeFileSync(tempTarget, "sensitive secret data");

	try {
		if (fs.existsSync(symlinkPath)) fs.unlinkSync(symlinkPath);
		fs.symlinkSync(tempTarget, symlinkPath);

		const res = await request(app)
			.get("/api/project/file?path=test-symlink.txt")
			.set("Authorization", `Bearer ${adminToken}`);
		assert.ok(
			[400, 403].includes(res.status),
			"Symlink pointing outside root must return 400 or 403",
		);
		assert.equal(res.body.file, undefined);
	} finally {
		if (fs.existsSync(symlinkPath)) fs.unlinkSync(symlinkPath);
		if (fs.existsSync(tempTarget)) fs.unlinkSync(tempTarget);
	}
});

test("/api/project/file blocks .env and key or certificate files with 403", async () => {
	// Block .env
	const envRes = await request(app)
		.get("/api/project/file?path=.env")
		.set("Authorization", `Bearer ${adminToken}`);
	assert.equal(envRes.status, 403);
	assert.equal(envRes.body.file, undefined);

	// Block .key file
	const keyRes = await request(app)
		.get("/api/project/file?path=server.key")
		.set("Authorization", `Bearer ${adminToken}`);
	assert.equal(keyRes.status, 403);
	assert.equal(keyRes.body.file, undefined);
});

test("/api/project/file rejects oversized files with 400", async () => {
	const projectRoot = config.projectRoot;
	const bigFilePath = path.join(projectRoot, "test-oversized.txt");
	// 205 KB exceeds the 200 KB cap
	fs.writeFileSync(bigFilePath, Buffer.alloc(205 * 1024, "X"));

	try {
		const res = await request(app)
			.get("/api/project/file?path=test-oversized.txt")
			.set("Authorization", `Bearer ${adminToken}`);
		assert.equal(res.status, 400);
		assert.equal(res.body.file, undefined);
	} finally {
		if (fs.existsSync(bigFilePath)) fs.unlinkSync(bigFilePath);
	}
});

test("/api/project/file rejects non-admin users with 403", async () => {
	const res = await request(app)
		.get("/api/project/file?path=README.md")
		.set("Authorization", `Bearer ${userToken}`);
	assert.equal(res.status, 403);
	assert.equal(res.body.file, undefined);
	assert.match(res.body.message, /permissions/i);
});

test("/api/project endpoints reject requests when ENABLE_PROJECT_TOOLS is false", async () => {
	process.env.ENABLE_PROJECT_TOOLS = "false";
	try {
		const res = await request(app)
			.get("/api/project/file?path=README.md")
			.set("Authorization", `Bearer ${adminToken}`);
		assert.equal(res.status, 403);
		assert.match(res.body.message, /disabled/i);
	} finally {
		delete process.env.ENABLE_PROJECT_TOOLS;
	}
});
