"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const {
	ResearchAgentService,
	decomposeObjective,
	planSearchQueries,
	verifyReportCitations,
	MAX_SEARCH_ITERATIONS,
} = require("../../backend/src/services/researchAgentService");

test("ResearchAgent: enforces bounded max iterations and verifies citations", async () => {
	const subQuestions = decomposeObjective(
		"Research the latest developments in agentic AI workflows",
	);
	assert.equal(subQuestions.length, 4);

	const queries = planSearchQueries(
		"Agentic AI workflows",
		subQuestions,
		99, // attempted unbounded count
	);
	assert.ok(queries.length <= MAX_SEARCH_ITERATIONS);

	let searchCalls = 0;
	const mockSearch = {
		async executeWebSearch(q) {
			searchCalls += 1;
			return {
				provider: "mock",
				isDemo: true,
				queries: [q],
				citations: [
					{
						index: 1,
						title: `Finding ${searchCalls} on Agentic Systems`,
						siteName: "arXiv",
						domain: "arxiv.org",
						url: `https://arxiv.org/abs/2601.0000${searchCalls}`,
						publishedAt: "2026-11-20",
						snippet: "Agentic workflows achieved 92% task reliability in 2026.",
						extractedText: "Agentic workflows achieved 92% task reliability in 2026.",
					},
				],
			};
		},
	};

	const service = new ResearchAgentService({ search: mockSearch });
	const report = await service.runResearch({
		objective: "Agentic AI architectures",
		sessionId: "research-unit-session",
		maxIterations: 100, // should cap strictly to MAX_SEARCH_ITERATIONS
	});

	assert.ok(searchCalls <= MAX_SEARCH_ITERATIONS);
	assert.ok(report.iterationsExecuted <= MAX_SEARCH_ITERATIONS);

	const requiredHeadings = [
		"## Executive Summary",
		"## Research Objective",
		"## Key Findings",
		"## Detailed Analysis",
		"## Comparison of Findings",
		"## Important Statistics",
		"## Supporting Sources",
		"## Conflicting Information",
		"## Limitations",
		"## Conclusion",
		"## References",
	];
	for (const heading of requiredHeadings) {
		assert.ok(
			report.reportMarkdown.includes(heading),
			`Report must include section ${heading}`,
		);
	}

	// Verify fabricated out-of-range citation [99] is stripped cleanly
	const cleaned = verifyReportCitations("Valid [1] and fake [99].", [{ index: 1 }]);
	assert.equal(cleaned, "Valid [1] and fake .");
});

test("Research API: full lifecycle, source curation, follow-up, tasks conversion, export, and isolation", async () => {
	const app = require("../../backend/src/app");
	const sessionA = `research-sess-a-${Date.now()}`;
	const sessionB = `research-sess-b-${Date.now()}`;

	// 1. Create research report
	const createRes = await request(app)
		.post("/api/research")
		.set("X-Session-Id", sessionA)
		.send({
			objective: "Research the latest developments in agentic AI",
			maxIterations: 2,
		});
	assert.equal(createRes.statusCode, 201);
	assert.equal(createRes.body.success, true);
	const report = createRes.body.report;
	assert.ok(report.id);
	assert.ok(report.sources.length >= 1);

	// 2. Cross-session isolation (Session B gets 403)
	const forbiddenGet = await request(app)
		.get(`/api/research/${report.id}`)
		.set("X-Session-Id", sessionB);
	assert.equal(forbiddenGet.statusCode, 403);

	// 3. Continue research
	const continueRes = await request(app)
		.post(`/api/research/${report.id}/continue`)
		.set("X-Session-Id", sessionA)
		.send({ followUp: "Security guardrails for tool calling" });
	assert.equal(continueRes.statusCode, 200);
	assert.ok(continueRes.body.report.subQuestions.includes("Security guardrails for tool calling"));

	// 4. Remove a source
	const initialCount = continueRes.body.report.sources.length;
	const removeRes = await request(app)
		.delete(`/api/research/${report.id}/sources`)
		.set("X-Session-Id", sessionA)
		.send({ index: 1 });
	assert.equal(removeRes.statusCode, 200);
	assert.equal(removeRes.body.report.sources.length, initialCount - 1);

	// 5. Convert findings into tasks
	const tasksRes = await request(app)
		.post(`/api/research/${report.id}/tasks`)
		.set("X-Session-Id", sessionA)
		.send({});
	assert.equal(tasksRes.statusCode, 200);
	assert.ok(tasksRes.body.createdCount >= 1);

	const workspaceTasks = await request(app)
		.get("/api/tasks")
		.set("X-Session-Id", sessionA);
	assert.ok(workspaceTasks.body.tasks.length >= 1);

	// 6. Export Markdown and HTML
	const mdExport = await request(app)
		.get(`/api/research/${report.id}/export?format=md`)
		.set("X-Session-Id", sessionA);
	assert.equal(mdExport.statusCode, 200);
	assert.match(mdExport.text, /## Executive Summary/);

	const htmlExport = await request(app)
		.get(`/api/research/${report.id}/export?format=html`)
		.set("X-Session-Id", sessionA);
	assert.equal(htmlExport.statusCode, 200);
	assert.match(htmlExport.text, /<!doctype html>/i);

	// 7. Chat integration with research mode
	const chatResearch = await request(app)
		.post("/api/chat")
		.set("X-Session-Id", sessionA)
		.send({
			message: "Research the latest developments in agentic AI and prepare a detailed report",
		});
	assert.equal(chatResearch.statusCode, 200);
	assert.equal(chatResearch.body.mode, "research");
	assert.ok(chatResearch.body.researchReportId);
	assert.match(chatResearch.body.message, /## Comparison of Findings/);
});
