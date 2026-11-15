const { test } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const app = require("../../backend/src/app");

test("Zod Chat Validation: valid chat payload passes", async () => {
	const res = await request(app)
		.post("/api/chat")
		.send({ message: "Hello assistant, plan my day." });

	assert.equal(res.status, 200);
	assert.ok(res.body.reply || res.body.message || res.body.text);
});

test("Zod Chat Validation: empty message returns 400 with consistent error shape", async () => {
	const emptyRes = await request(app)
		.post("/api/chat")
		.send({ message: "" });

	assert.equal(emptyRes.status, 400);
	assert.equal(typeof emptyRes.body.error, "string");
	assert.ok(Array.isArray(emptyRes.body.details));
	assert.ok(emptyRes.body.details.some((d) => d.field === "message"));

	const whitespaceRes = await request(app)
		.post("/api/chat")
		.send({ message: "    " });

	assert.equal(whitespaceRes.status, 400);
	assert.equal(typeof whitespaceRes.body.error, "string");
	assert.ok(Array.isArray(whitespaceRes.body.details));
	assert.ok(whitespaceRes.body.details.some((d) => d.field === "message"));
});

test("Zod Chat Validation: message exceeding 2000 characters returns 400", async () => {
	const longMessage = "a".repeat(2001);
	const res = await request(app)
		.post("/api/chat")
		.send({ message: longMessage });

	assert.equal(res.status, 400);
	assert.equal(typeof res.body.error, "string");
	assert.ok(Array.isArray(res.body.details));
	assert.ok(res.body.details.some((d) => d.field === "message"));
});

test("Zod Chat Validation: invalid mode enum returns 400", async () => {
	const res = await request(app)
		.post("/api/chat")
		.send({ message: "Valid message", mode: "non-existent-mode" });

	assert.equal(res.status, 400);
	assert.equal(typeof res.body.error, "string");
	assert.ok(Array.isArray(res.body.details));
	assert.ok(res.body.details.some((d) => d.field === "mode"));
});

test("Zod Task Validation: valid payload passes", async () => {
	const res = await request(app)
		.post("/api/tasks")
		.send({
			title: "Refactor validation middleware",
			priority: "high",
			status: "in-progress",
			due: "2026-11-15T18:00:00Z",
		});

	assert.equal(res.status, 200);
	assert.equal(res.body.success, true);
	assert.ok(Array.isArray(res.body.tasks));
});

test("Zod Task Validation: empty title returns 400 with consistent error shape", async () => {
	const res = await request(app)
		.post("/api/tasks")
		.send({ title: "   ", priority: "medium" });

	assert.equal(res.status, 400);
	assert.equal(typeof res.body.error, "string");
	assert.ok(Array.isArray(res.body.details));
	assert.ok(res.body.details.some((d) => d.field === "title"));
});

test("Zod Task Validation: title exceeding 200 characters returns 400", async () => {
	const res = await request(app)
		.post("/api/tasks")
		.send({ title: "x".repeat(201), priority: "medium" });

	assert.equal(res.status, 400);
	assert.equal(typeof res.body.error, "string");
	assert.ok(Array.isArray(res.body.details));
	assert.ok(res.body.details.some((d) => d.field === "title"));
});

test("Zod Task Validation: invalid priority enum returns 400", async () => {
	const res = await request(app)
		.post("/api/tasks")
		.send({ title: "Deploy app", priority: "urgent" });

	assert.equal(res.status, 400);
	assert.equal(typeof res.body.error, "string");
	assert.ok(Array.isArray(res.body.details));
	assert.ok(res.body.details.some((d) => d.field === "priority"));
});

test("Zod Task Validation: invalid status enum returns 400", async () => {
	const res = await request(app)
		.post("/api/tasks")
		.send({ title: "Deploy app", status: "completed" });

	assert.equal(res.status, 400);
	assert.equal(typeof res.body.error, "string");
	assert.ok(Array.isArray(res.body.details));
	assert.ok(res.body.details.some((d) => d.field === "status"));
});

test("Zod Task Validation: bad ISO dates return 400", async () => {
	const cases = ["not-a-date", "today", "2026-02-31", "2026/11/15", "5pm"];

	for (const badDate of cases) {
		const res = await request(app)
			.post("/api/tasks")
			.send({ title: "Ship product", due: badDate });

		assert.equal(res.status, 400, `Expected 400 for due='${badDate}', got ${res.status}`);
		assert.equal(typeof res.body.error, "string");
		assert.ok(Array.isArray(res.body.details));
		assert.ok(res.body.details.some((d) => d.field === "due"));
	}
});

test("Zod Task Validation: valid date-only and datetime ISO formats pass", async () => {
	const validDates = ["2026-11-15", "2026-11-15T12:00:00Z", "2026-11-15T12:00:00.000Z"];

	for (const date of validDates) {
		const res = await request(app)
			.post("/api/tasks")
			.send({ title: "Review PR", due: date });

		assert.equal(res.status, 200, `Expected 200 for due='${date}', got ${res.status}`);
	}
});
