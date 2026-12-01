const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
	getTasks,
	getReminders,
	getMemories,
	getProfile,
} = require("../../backend/src/data/store");
const { DemoProvider } = require("../../backend/src/ai/providers");
const { AIOrchestrator } = require("../../backend/src/ai/orchestrator");

test("new sessions start completely empty with no auto-seeded tasks, reminders, or personal profile values", () => {
	const freshSessionId = `fresh-chat-first-${Date.now()}`;
	const tasks = getTasks(freshSessionId);
	const reminders = getReminders(freshSessionId);
	const memories = getMemories(freshSessionId);
	const profile = getProfile(freshSessionId);

	assert.deepEqual(tasks, []);
	assert.deepEqual(reminders, []);
	assert.deepEqual(memories, []);
	assert.equal(profile.name, "");
	assert.equal(profile.workingHours, "");
	assert.equal(profile.goal, "");
});

test("DemoProvider and AIOrchestrator never invent fake meetings, emails, scores, or unsolicited memories", async () => {
	const sessionId = `no-fake-data-${Date.now()}`;
	const orchestrator = new AIOrchestrator({ provider: new DemoProvider() });

	const result = await orchestrator.generate({
		message: "Help me focus on debugging my API latency issue",
		mode: "assistant",
		sessionId,
	});

	const output = result.message || "";
	assert.equal(result.success, true);
	assert.ok(output.length > 0, "orchestrator should return response text");
	assert.doesNotMatch(output, /Team Standup/);
	assert.doesNotMatch(output, /manager@company\.com/);
	assert.doesNotMatch(output, /Productivity Score: 88\/100/);

	for (const mode of ["briefing", "planner", "email", "summary"]) {
		const modeRes = await orchestrator.generate({
			message: `Show ${mode}`,
			mode,
			sessionId,
		});
		assert.doesNotMatch(modeRes.message, /Team Standup/);
		assert.doesNotMatch(modeRes.message, /manager@company\.com/);
		assert.doesNotMatch(modeRes.message, /Productivity Score: 88\/100/);
	}

	// Verify heuristic auto-memory did not write unsolicited memories
	assert.equal(getMemories(sessionId).length, 0);
	// Verify no tasks or reminders were created unless requested
	assert.equal(getTasks(sessionId).length, 0);
	assert.equal(getReminders(sessionId).length, 0);
});
