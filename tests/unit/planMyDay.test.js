const { test } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const app = require("../../backend/src/app");
const {
	orderTasksByPriorityAndDueDate,
	buildPlanPrompt,
} = require("../../backend/src/ai/planner");
const { addTask, getTasks } = require("../../backend/src/data/store");

test("Plan My Day: empty task list produces a sensible prompt", () => {
	const prompt = buildPlanPrompt([], "2026-11-15");

	assert.equal(typeof prompt, "string");
	assert.ok(prompt.includes("Plan my day for 2026-11-15"));
	assert.ok(prompt.includes("None currently tracked"));
	assert.ok(prompt.includes("deep work focus blocks"));
});

test("Plan My Day: orders tasks by priority and due date purely without mutating input", () => {
	const originalTasks = [
		{ id: "1", title: "Low priority task", priority: "low", due: "2026-11-15" },
		{ id: "2", title: "High priority tomorrow", priority: "high", due: "2026-11-16" },
		{ id: "3", title: "High priority today", priority: "high", due: "2026-11-15" },
		{ id: "4", title: "Medium priority task", priority: "medium", due: "2026-11-15" },
		{ id: "5", title: "High priority no date", priority: "high" },
	];

	// Freeze to guarantee purity
	Object.freeze(originalTasks);

	const ordered = orderTasksByPriorityAndDueDate(originalTasks);

	assert.equal(ordered.length, 5);
	// High priority today should be first
	assert.equal(ordered[0].id, "3", "High priority with earlier due date should be first");
	// High priority tomorrow should be second
	assert.equal(ordered[1].id, "2", "High priority with later due date should be second");
	// High priority no date should be third
	assert.equal(ordered[2].id, "5", "High priority with no due date should be third");
	// Medium priority should be fourth
	assert.equal(ordered[3].id, "4", "Medium priority should be fourth");
	// Low priority should be fifth
	assert.equal(ordered[4].id, "1", "Low priority should be last");
});

test("Plan My Day: tasks are included in priority order in the prompt", () => {
	const tasks = [
		{ id: "t1", title: "Fix minor UI glitch", priority: "low" },
		{ id: "t2", title: "Patch critical security issue", priority: "high" },
		{ id: "t3", title: "Update sprint backlog", priority: "medium" },
	];

	const prompt = buildPlanPrompt(tasks, "2026-11-15");

	const highIdx = prompt.indexOf("Patch critical security issue");
	const medIdx = prompt.indexOf("Update sprint backlog");
	const lowIdx = prompt.indexOf("Fix minor UI glitch");

	assert.ok(highIdx !== -1, "Prompt should contain high priority task");
	assert.ok(medIdx !== -1, "Prompt should contain medium priority task");
	assert.ok(lowIdx !== -1, "Prompt should contain low priority task");

	assert.ok(highIdx < medIdx, "High priority task must appear before medium priority task");
	assert.ok(medIdx < lowIdx, "Medium priority task must appear before low priority task");
});

test("Plan My Day: multi-user isolation - tasks belonging to another user are never included", () => {
	const userASession = `session-user-a-${Date.now()}`;
	const userBSession = `session-user-b-${Date.now()}`;

	// Add tasks for User A
	addTask(userASession, {
		title: "User A confidential roadmap planning",
		priority: "high",
		due: "2026-11-15",
	});
	addTask(userASession, {
		title: "User A client demo preparation",
		priority: "medium",
		due: "2026-11-15",
	});

	// Add private tasks for User B
	addTask(userBSession, {
		title: "User B top secret salary review",
		priority: "high",
		due: "2026-11-15",
	});
	addTask(userBSession, {
		title: "User B executive confidential strategy",
		priority: "high",
		due: "2026-11-15",
	});

	// Retrieve tasks specifically for User A and User B
	const userATasks = getTasks(userASession);
	const userBTasks = getTasks(userBSession);

	// User A has User A tasks, and zero User B tasks
	assert.ok(userATasks.some((t) => t.title === "User A confidential roadmap planning"));
	assert.ok(userATasks.some((t) => t.title === "User A client demo preparation"));
	assert.ok(!userATasks.some((t) => t.title.includes("User B")));

	// User B has User B tasks, and zero User A tasks
	assert.ok(userBTasks.some((t) => t.title === "User B top secret salary review"));
	assert.ok(userBTasks.some((t) => t.title === "User B executive confidential strategy"));
	assert.ok(!userBTasks.some((t) => t.title.includes("User A")));

	// Build plan prompt for User A
	const userAPrompt = buildPlanPrompt(userATasks, "2026-11-15");

	// User A's prompt must contain their tasks
	assert.ok(userAPrompt.includes("User A confidential roadmap planning"));
	assert.ok(userAPrompt.includes("User A client demo preparation"));

	// EXPLICIT ASSERTION: User B's tasks are NEVER included in User A's plan prompt
	assert.equal(
		userAPrompt.includes("User B top secret salary review"),
		false,
		"Security violation: User B task leaked into User A prompt",
	);
	assert.equal(
		userAPrompt.includes("User B executive confidential strategy"),
		false,
		"Security violation: User B task leaked into User A prompt",
	);
});

test("Plan My Day: integration test for POST /api/plans verifies response shape", async () => {
	const testSessionId = `test-plan-session-${Date.now()}`;

	// Seed task for this session
	addTask(testSessionId, {
		title: "Integration Test Task",
		priority: "high",
		due: "2026-11-15",
	});

	const res = await request(app)
		.post("/api/plans")
		.set("X-Session-Id", testSessionId)
		.send({ prompt: "Focus on deep work and tests" })
		.expect(200);

	assert.equal(res.body.success, true);
	assert.ok(res.body.plan, "Response must include plan object");

	const plan = res.body.plan;
	assert.ok(typeof plan.id === "string", "Plan must have string id");
	assert.ok(typeof plan.summary === "string", "Plan must have summary text");
	assert.ok(typeof plan.createdAt === "string", "Plan must have createdAt timestamp");
	assert.equal(plan.prompt, "Focus on deep work and tests");
	assert.ok(Array.isArray(plan.tasks), "Plan must include tasks array");
	assert.ok(Array.isArray(plan.reminders), "Plan must include reminders array");
});
