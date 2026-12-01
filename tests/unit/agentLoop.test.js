const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
	executeTool,
	TOOL_DECLARATIONS,
	formatToolMessage,
} = require("../../backend/src/ai/tools");
const { AIOrchestrator } = require("../../backend/src/ai/orchestrator");
const {
	DemoProvider,
	GeminiProvider,
	detectToolIntent,
} = require("../../backend/src/ai/providers");
const { getTasks, getReminders } = require("../../backend/src/data/store");

test("TOOL_DECLARATIONS defines JSON Schema tools conforming to function calling standards", () => {
	const toolNames = TOOL_DECLARATIONS.map((t) => t.name);
	const expectedTools = [
		"createTask",
		"addReminder",
		"createDailyPlan",
		"searchProject",
		"queryDocuments",
		"getWorkspaceSummary",
	];

	for (const expected of expectedTools) {
		assert.ok(toolNames.includes(expected), `Tool '${expected}' must be declared`);
	}

	for (const tool of TOOL_DECLARATIONS) {
		assert.ok(tool.name);
		assert.ok(tool.description);
		assert.ok(tool.parameters);
		assert.equal(tool.parameters.type, "object");
	}
});

test("executeTool dispatches safely to domain operations and handles errors gracefully", async () => {
	const sessionId = "unit-test-agent-session";

	// 1. createTask
	const taskResult = await executeTool(
		"createTask",
		{
			title: "Ship Phase 5 unit tests",
			priority: "high",
			category: "testing",
		},
		{ sessionId },
	);
	assert.equal(taskResult.success, true);
	assert.equal(taskResult.tool, "createTask");
	assert.ok(taskResult.result);
	const tasks = getTasks(sessionId);
	assert.ok(tasks.some((t) => t.title === "Ship Phase 5 unit tests"));

	// 2. addReminder
	const reminderResult = await executeTool(
		"addReminder",
		{
			title: "Verify test coverage report",
			time: "today 19:00",
		},
		{ sessionId },
	);
	assert.equal(reminderResult.success, true);
	assert.equal(reminderResult.tool, "addReminder");
	const reminders = getReminders(sessionId);
	assert.ok(reminders.some((r) => r.title === "Verify test coverage report"));

	// 3. getWorkspaceSummary
	const summaryResult = await executeTool("getWorkspaceSummary", {}, { sessionId });
	assert.equal(summaryResult.success, true);
	assert.ok(summaryResult.result.activeTasks.length > 0);

	// 4. Unknown tool handling
	const unknownResult = await executeTool("nonExistentTool", {}, { sessionId });
	assert.equal(unknownResult.success, false);
	assert.match(unknownResult.error, /Unknown tool/);
});

test("formatToolMessage generates human-friendly action summaries", () => {
	const msg1 = formatToolMessage("createTask", {
		success: true,
		message: 'Created task: "Draft memo" with high priority.',
	});
	assert.match(msg1, /Created task: "Draft memo"/);

	const msg2 = formatToolMessage("addReminder", {
		success: true,
		message: 'Scheduled reminder: "Daily standup" for 09:00.',
	});
	assert.match(msg2, /Scheduled reminder: "Daily standup"/);

	const msg3 = formatToolMessage("randomTool", {
		success: true,
		message: "Action done",
	});
	assert.equal(msg3, "Action done");
});

test("AIOrchestrator generates response and executes tool calls via agent loop", async () => {
	const orchestrator = new AIOrchestrator();
	const sessionId = "orchestrator-test-session";

	const response = await orchestrator.generate({
		message: "Add a high priority task to review Q4 budget",
		sessionId,
	});

	assert.ok(response.message, "response message should be populated");
	assert.ok(Array.isArray(response.tools), "tools array should be included");
	assert.ok(response.tools.length > 0, "createTask tool should be invoked");
	assert.equal(response.tools[0].tool, "createTask");
	assert.ok(response.tools[0].message);
});

test("AIOrchestrator stream yields tool events before text chunks", async () => {
	const orchestrator = new AIOrchestrator();
	const sessionId = "stream-test-session";

	const events = [];
	for await (const chunk of orchestrator.stream({
		message: "Remind me to call the architect at 5pm",
		sessionId,
	})) {
		events.push(chunk);
	}

	assert.ok(events.length > 0);
	const toolEvents = events.filter((e) => e.type === "tool");
	const chunkEvents = events.filter((e) => e.type === "chunk");

	assert.ok(toolEvents.length > 0, "stream should yield tool event");
	assert.equal(toolEvents[0].tool, "addReminder");
	assert.ok(chunkEvents.length > 0, "stream should yield text chunks");

	// First tool event should precede first chunk event
	const firstToolIndex = events.findIndex((e) => e.type === "tool");
	const firstChunkIndex = events.findIndex((e) => e.type === "chunk");
	assert.ok(
		firstToolIndex < firstChunkIndex,
		"tool event must be emitted before text chunks",
	);
});

test("DemoProvider enforces maxIterations cap to prevent runaway loops", async () => {
	const provider = new DemoProvider();
	let iterations = 0;

	// Custom execute tool that keeps returning a trigger
	const loopingExecute = async () => {
		iterations++;
		return { success: true, loop: true };
	};

	const result = await provider.runAgentLoop({
		prompt: "Add a task to check loop limits",
		sessionId: "cap-test-session",
		maxIterations: 3,
		executeTool: loopingExecute,
	});

	assert.ok(result);
	assert.ok(
		iterations <= 3,
		`iterations (${iterations}) should not exceed maxIterations (3)`,
	);
});

test("detectToolIntent parses natural language queries into correct tool calls", () => {
	const reminder = detectToolIntent("Remind me tomorrow at 4pm to call the dentist");
	assert.equal(reminder?.name, "addReminder");
	assert.equal(reminder?.args?.title, "call the dentist");

	const plan = detectToolIntent("Plan my day with deep work blocks");
	assert.equal(plan?.name, "createDailyPlan");

	const search = detectToolIntent("Search the codebase for authService");
	assert.equal(search?.name, "searchProject");
	assert.match(search?.args?.query, /authService/);

	const rag = detectToolIntent("Search documents for quarterly review");
	assert.equal(rag?.name, "queryDocuments");
	assert.match(rag?.args?.query, /quarterly review/);

	const none = detectToolIntent("What is the capital of Italy?");
	assert.equal(none, null);
});

test("DemoProvider produces tailored responses for each productivity mode", async () => {
	const provider = new DemoProvider();
	const modes = ["briefing", "planner", "tasks", "email", "summary", "assistant"];

	for (const mode of modes) {
		const res = await provider.runAgentLoop({
			prompt: "General check-in",
			metadata: { mode },
			executeTool: async () => ({ success: true }),
		});
		assert.ok(res.text.length > 20, `mode ${mode} should return meaningful text`);
	}
});

test("GeminiProvider streamAgentLoop attaches catch to streamResult.response so stream read errors do not trigger unhandledRejection", async () => {
	let unhandled = false;
	const onUnhandled = () => {
		unhandled = true;
	};
	process.on("unhandledRejection", onUnhandled);

	try {
		const fakeClient = {
			getGenerativeModel: () => ({
				generateContentStream: async () => ({
					stream: {
						[Symbol.asyncIterator]() {
							return {
								async next() {
									throw new Error("Error reading from the stream");
								},
							};
						},
					},
					response: Promise.reject(new Error("Error reading from the stream")),
				}),
			}),
		};

		const provider = new GeminiProvider({
			apiKey: "fake-key",
			modelNames: ["gemini-3-flash-preview"],
			GoogleGenerativeAI: class {
				constructor() {
					return fakeClient;
				}
			},
		});

		await assert.rejects(async () => {
			for await (const _chunk of provider.streamAgentLoop({
				prompt: "Hello",
				sessionId: "stream-err-test",
				executeTool: async () => ({ success: true }),
			})) {
				/* consume */
			}
		}, /Error reading from the stream/);

		await new Promise((r) => setTimeout(r, 20));
		assert.equal(unhandled, false);
	} finally {
		process.off("unhandledRejection", onUnhandled);
	}
});

test("GeminiProvider runAgentLoop fails over to secondary model on 400/401/quota failure instead of returning early error string", async () => {
	const modelsTried = [];
	const fakeClient = {
		getGenerativeModel: ({ model }) => ({
			startChat: () => ({
				sendMessage: async () => {
					modelsTried.push(model);
					if (model === "gemini-3-flash-preview") {
						const err = new Error("Quota exceeded");
						err.status = 403;
						throw err;
					}
					return {
						response: {
							text: () => "Fallback model response succeeded.",
							functionCalls: () => [],
						},
					};
				},
			}),
		}),
	};

	const provider = new GeminiProvider({
		apiKey: "fake-key",
		modelNames: ["gemini-3-flash-preview", "gemini-3.1-flash-lite"],
		GoogleGenerativeAI: class {
			constructor() {
				return fakeClient;
			}
		},
	});

	const result = await provider.runAgentLoop({
		prompt: "Summarize priorities",
		sessionId: "gemini-model-failover",
		executeTool: async () => ({ success: true }),
	});

	assert.deepEqual(modelsTried, ["gemini-3-flash-preview", "gemini-3.1-flash-lite"]);
	assert.equal(result.model, "gemini-3.1-flash-lite");
	assert.equal(result.text, "Fallback model response succeeded.");
});

test("DemoProvider createSynthesizedDemoResponse handles comparison, table, and ordinary web-search responses cleanly", async () => {
	const provider = new DemoProvider();
	const sampleCitations = [
		{
			index: 1,
			title: "API Architecture Reference",
			domain: "developer.mozilla.org",
			publishedAt: "2026-11-15",
			snippet: "Overview of HTTP caching, endpoints, and schema design.",
		},
		{
			index: 2,
			title: "Modern Distributed Systems",
			domain: "arxiv.org",
			publishedAt: "2026-11-20",
			snippet: "Evaluation of latency and contract strictness across protocols.",
		},
	];

	// 1. Comparison request without web search
	const comparisonNoSearch = await provider.runAgentLoop({
		prompt: "Compare REST vs GraphQL",
		metadata: {
			mode: "assistant",
			message: "Compare REST vs GraphQL",
		},
		executeTool: async () => ({ success: true }),
	});
	assert.match(comparisonNoSearch.text, /### Technical Comparison/);
	assert.match(comparisonNoSearch.text, /\| Approach \| Strengths \| Common Use Cases \|/);
	assert.match(comparisonNoSearch.text, /\| :--- \| :--- \| :--- \|/);
	assert.match(comparisonNoSearch.text, /\| REST API \|/);
	assert.doesNotMatch(comparisonNoSearch.text, /Web-Grounded Summary/);

	// 2. Comparison request with web-search citations retains citations alongside table
	const comparisonWithSearch = await provider.runAgentLoop({
		prompt: "Compare REST vs GraphQL",
		metadata: {
			mode: "assistant",
			message: "Compare REST vs GraphQL",
			webSearch: {
				provider: "mock",
				isDemo: true,
				citations: sampleCitations,
			},
		},
		executeTool: async () => ({ success: true }),
	});
	assert.match(comparisonWithSearch.text, /### Web-Grounded Summary/);
	assert.match(comparisonWithSearch.text, /\| Approach \| Strengths \| Common Use Cases \|/);
	assert.match(comparisonWithSearch.text, /\| :--- \| :--- \| :--- \|/);
	assert.match(comparisonWithSearch.text, /API Architecture Reference/);
	assert.match(comparisonWithSearch.text, /Modern Distributed Systems/);
	assert.match(comparisonWithSearch.text, /\[1\]/);
	assert.match(comparisonWithSearch.text, /\[2\]/);

	// 3. Ordinary web-search request without comparison does not include a comparison table
	const ordinarySearch = await provider.runAgentLoop({
		prompt: "What are the latest developments in artificial intelligence?",
		metadata: {
			mode: "assistant",
			message: "What are the latest developments in artificial intelligence?",
			webSearch: {
				provider: "mock",
				isDemo: true,
				citations: sampleCitations,
			},
		},
		executeTool: async () => ({ success: true }),
	});
	assert.match(ordinarySearch.text, /### Web-Grounded Summary/);
	assert.match(ordinarySearch.text, /API Architecture Reference/);
	assert.match(ordinarySearch.text, /\[1\]/);
	assert.doesNotMatch(ordinarySearch.text, /\| Approach \| Strengths \| Common Use Cases \|/);
	assert.doesNotMatch(ordinarySearch.text, /\| :--- \|/);
	assert.doesNotMatch(ordinarySearch.text, /### Technical Comparison/);

	// 4. Explicit Markdown table request with web-search citations includes table and retains citations
	const explicitTableWithSearch = await provider.runAgentLoop({
		prompt: "Summarize these findings in a markdown table",
		metadata: {
			mode: "assistant",
			message: "Summarize these findings in a markdown table",
			webSearch: {
				provider: "mock",
				isDemo: true,
				citations: sampleCitations,
			},
		},
		executeTool: async () => ({ success: true }),
	});
	assert.match(explicitTableWithSearch.text, /### Web-Grounded Summary/);
	assert.match(explicitTableWithSearch.text, /\| Approach \| Strengths \| Common Use Cases \|/);
	assert.match(explicitTableWithSearch.text, /\| :--- \| :--- \| :--- \|/);
	assert.match(explicitTableWithSearch.text, /API Architecture Reference/);
	assert.match(explicitTableWithSearch.text, /Modern Distributed Systems/);
	assert.match(explicitTableWithSearch.text, /\[1\]/);
	assert.match(explicitTableWithSearch.text, /\[2\]/);
});
