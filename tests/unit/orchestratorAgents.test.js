"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const { routeIntent } = require("../../backend/src/ai/agents/intentRouter");
const {
	ALLOWED_TOOLS,
	runControlledTool,
} = require("../../backend/src/ai/agents/toolRegistry");
const {
	deduplicateCitations,
	synthesizeResponse,
} = require("../../backend/src/ai/agents/responseSynthesizer");
const { executeTool } = require("../../backend/src/ai/tools");

test("IntentRouter classifies specialist agents accurately", () => {
	assert.equal(
		routeIntent({ message: "Research the latest developments in agentic AI" }).agent,
		"research",
	);
	assert.equal(
		routeIntent({ message: "Search documents for project roadmap" }).agent,
		"knowledge",
	);
	assert.equal(
		routeIntent({ message: "Review this code function for potential bugs" }).agent,
		"code",
	);
	assert.equal(
		routeIntent({ message: "Add a high priority task to ship tests" }).agent,
		"productivity",
	);
	assert.equal(
		routeIntent({ message: "Hello, how can you help today?" }).agent,
		"assistant",
	);
});

test("Controlled Tool Registry enforces allowlists, Zod schemas, permissions, and timeouts", async () => {
	assert.ok(ALLOWED_TOOLS.has("searchWeb"));
	assert.ok(ALLOWED_TOOLS.has("createTask"));

	// Unknown / disallowed tool
	const unknown = await executeTool("execShell", { cmd: "rm -rf /" }, {});
	assert.equal(unknown.success, false);
	assert.match(unknown.error, /Unknown tool/);

	// Zod input schema validation failure
	const invalidTask = await executeTool("createTask", { title: "" }, {});
	assert.equal(invalidTask.success, false);
	assert.match(invalidTask.error, /Task title is required/);

	// Permission enforcement on admin-restricted searchProject
	const denied = await executeTool(
		"searchProject",
		{ query: "authService" },
		{ enforcePermissions: true, userRole: "user" },
	);
	assert.equal(denied.success, false);
	assert.match(denied.error, /Permission denied/);

	// Timeout enforcement
	const timedOut = await runControlledTool(
		"getWorkspaceSummary",
		{},
		{ timeoutMs: 30 },
		() => new Promise((resolve) => setTimeout(() => resolve({ success: true }), 250)),
	);
	assert.equal(timedOut.success, false);
	assert.match(timedOut.error, /timed out/i);
});

test("ResponseSynthesizer deduplicates citations and formats output consistently", () => {
	const deduped = deduplicateCitations([
		{ index: 1, url: "https://react.dev/learn/?utm_source=x", title: "React" },
		{ index: 2, url: "https://react.dev/learn", title: "React Dup" },
		{ index: 3, url: "https://arxiv.org/abs/1", title: "Paper" },
	]);
	assert.equal(deduped.length, 2);
	assert.equal(deduped[0].index, 1);
	assert.equal(deduped[1].index, 2);

	const out = synthesizeResponse({
		text: "Structured code review.",
		citations: deduped,
		agent: "code",
		mode: "code",
		model: "demo",
	});
	assert.equal(out.success, true);
	assert.equal(out.agent, "code");
	assert.equal(out.citations.length, 2);
});

test("API Integration: /api/chat supports code and knowledge modes with agent attribution", async () => {
	const app = require("../../backend/src/app");

	const codeRes = await request(app)
		.post("/api/chat")
		.set("X-Session-Id", "phase5-agent-test")
		.send({
			message: "Review this code snippet for race conditions",
			mode: "code",
		});
	assert.equal(codeRes.statusCode, 200);
	assert.equal(codeRes.body.agent, "code");
	assert.equal(codeRes.body.mode, "code");

	const knowledgeRes = await request(app)
		.post("/api/chat")
		.set("X-Session-Id", "phase5-agent-test")
		.send({
			message: "Summarize project architecture from my notes",
			mode: "knowledge",
		});
	assert.equal(knowledgeRes.statusCode, 200);
	assert.equal(knowledgeRes.body.agent, "knowledge");
	assert.equal(knowledgeRes.body.mode, "knowledge");
});
