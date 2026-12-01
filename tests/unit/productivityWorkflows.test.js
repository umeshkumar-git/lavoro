"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const { executeTool } = require("../../backend/src/ai/tools");
const { ALLOWED_TOOLS } = require("../../backend/src/ai/agents/toolRegistry");

test("Phase 7 REST API: tasks & reminders support PATCH and DELETE + dashboard eisenhower summary", async () => {
	const app = require("../../backend/src/app");
	const sessionId = `prod-api-${Date.now()}`;

	const createRes = await request(app)
		.post("/api/tasks")
		.set("x-session-id", sessionId)
		.send({
			title: "Prepare Q4 architecture briefing",
			priority: "high",
			due: "2026-12-02",
			category: "architecture",
		});
	assert.equal(createRes.statusCode, 200);
	const created = createRes.body.tasks.find((t) =>
		t.title.includes("Prepare Q4 architecture briefing"),
	);
	assert.ok(created, "created task must exist");

	const patchRes = await request(app)
		.patch(`/api/tasks/${encodeURIComponent(created.id)}`)
		.set("x-session-id", sessionId)
		.send({ status: "done", priority: "medium" });
	assert.equal(patchRes.statusCode, 200);
	const updated = patchRes.body.tasks.find((t) => t.id === created.id);
	assert.equal(updated.status, "done");
	assert.equal(updated.priority, "medium");

	const dashRes = await request(app)
		.get("/api/dashboard/summary")
		.set("x-session-id", sessionId);
	assert.equal(dashRes.statusCode, 200);
	assert.ok(dashRes.body.metrics.eisenhower);
	assert.ok(dashRes.body.metrics.eisenhower.completed >= 1);
	assert.ok(Array.isArray(dashRes.body.metrics.suggestions));

	const delRes = await request(app)
		.delete(`/api/tasks/${encodeURIComponent(created.id)}`)
		.set("x-session-id", sessionId);
	assert.equal(delRes.statusCode, 200);
	assert.equal(
		delRes.body.tasks.some((t) => t.id === created.id),
		false,
	);

	// Reminders PATCH & DELETE
	const remCreate = await request(app)
		.post("/api/reminders")
		.set("x-session-id", sessionId)
		.send({ title: "Submit sprint review", when: "today 17:00" });
	assert.equal(remCreate.statusCode, 200);
	const createdRem = remCreate.body.reminders.find((r) =>
		r.title.includes("Submit sprint review"),
	);
	assert.ok(createdRem);

	const remPatch = await request(app)
		.patch(`/api/reminders/${encodeURIComponent(createdRem.id)}`)
		.set("x-session-id", sessionId)
		.send({ done: true });
	assert.equal(remPatch.statusCode, 200);
	assert.equal(
		remPatch.body.reminders.find((r) => r.id === createdRem.id).done,
		true,
	);

	const remDel = await request(app)
		.delete(`/api/reminders/${encodeURIComponent(createdRem.id)}`)
		.set("x-session-id", sessionId);
	assert.equal(remDel.statusCode, 200);
	assert.equal(
		remDel.body.reminders.some((r) => r.id === createdRem.id),
		false,
	);
});

test("Phase 7 AI Tooling: updateTask completes matching workspace tasks safely", async () => {
	assert.ok(ALLOWED_TOOLS.has("updateTask"));
	const sessionId = `prod-tool-${Date.now()}`;

	const addResult = await executeTool(
		"createTask",
		{
			title: "Finalize Phase 7 Eisenhower tests",
			priority: "high",
			due: "2026-12-02",
		},
		{ sessionId },
	);
	assert.equal(addResult.success, true);

	const updateResult = await executeTool(
		"updateTask",
		{
			titleMatch: "Eisenhower tests",
			status: "done",
		},
		{ sessionId },
	);
	assert.equal(updateResult.success, true);
	assert.equal(updateResult.result.status, "done");

	const badResult = await executeTool("updateTask", {}, { sessionId });
	assert.equal(badResult.success, false);
});
