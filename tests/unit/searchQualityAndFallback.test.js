"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const {
	SearchService,
	shouldUseWebSearch,
	generateSearchQueries,
	dedupeAndRankResults,
} = require("../../backend/src/services/searchService");
const { resolveSearchProviderChain } = require("../../backend/src/services/search");
const { TavilySearchAdapter } = require("../../backend/src/services/search/tavilyAdapter");
const { GoogleSearchAdapter } = require("../../backend/src/services/search/googleAdapter");
const { MockSearchAdapter } = require("../../backend/src/services/search/mockSearchAdapter");
const {
	indexDocuments,
	queryDocuments,
	clearDocuments,
} = require("../../backend/src/services/ragService");
const { DemoProvider, GeminiProvider } = require("../../backend/src/ai/providers");
const {
	callGemini,
	isTransientError,
	isQuotaExhaustedError,
	isDefinitiveNonRetryableGeminiError,
} = require("../../backend/src/services/geminiService");
const { AIOrchestrator } = require("../../backend/src/ai/orchestrator");
const { buildStructuredPrompt } = require("../../backend/src/ai/prompts");

const LEAKY_INTERNAL_RX =
	/TAVILY_API_KEY|BRAVE_SEARCH_API_KEY|GOOGLE_SEARCH_API_KEY|GOOGLE_SEARCH_ENGINE_ID|GEMINI_API_KEY|credentials|not configured in this environment|stack trace|ENOENT|ECONNREFUSED/i;

test("Web Search Tests: missing keys, permanent 401 no-retry, timeout 504, URL secret redaction, OR queries, and gov ranking", async () => {
	// 1. Real-time intent detection covers current population queries even without year
	assert.equal(
		shouldUseWebSearch("current US population 2026 OR US population census bureau").needsSearch,
		true,
	);
	assert.equal(shouldUseWebSearch("current US population census bureau").needsSearch, true);

	// 2. Boolean OR query decomposition produces clean bounded queries
	const queries = generateSearchQueries(
		"current US population 2026 OR US population census bureau",
	);
	assert.ok(queries.includes("current US population 2026"));
	assert.ok(queries.includes("US population census bureau"));
	assert.ok(queries.length <= 3);

	// 3. Unconfigured production/mock-disabled chain exposes NO env vars or credentials
	const unconfiguredService = new SearchService({
		resolveChain: () =>
			resolveSearchProviderChain({ NODE_ENV: "development", ALLOW_MOCK_SEARCH: "false" }),
	});
	const progressEvents = [];
	const unconfRes = await unconfiguredService.executeWebSearch(
		"current US population 2026 OR US population census bureau",
		{
			onProgress: (e) => progressEvents.push(e),
		},
	);
	assert.equal(unconfRes.success, false);
	assert.equal(unconfRes.statusCode, 503);
	assert.doesNotMatch(unconfRes.limitation, LEAKY_INTERNAL_RX);
	assert.ok(progressEvents.some((e) => e.stage === "error" && !LEAKY_INTERNAL_RX.test(e.message)));

	// 4. Permanent 401 does NOT retry, while transient 503 retries boundedly and falls back
	let authCalls = 0;
	const permanentAuthFail = {
		name: "auth-fail",
		isConfigured: () => true,
		async search() {
			authCalls += 1;
			throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
		},
	};
	let transientCalls = 0;
	const transientTimeout = {
		name: "timeout-retry",
		isConfigured: () => true,
		async search() {
			transientCalls += 1;
			if (transientCalls === 1) {
				const err = new Error("Aborted");
				err.name = "AbortError";
				throw err;
			}
			return {
				provider: "timeout-retry",
				isDemo: false,
				results: [
					{
						title: "Census Bureau Population Clock",
						url: "https://www.census.gov/popclock/",
						domain: "census.gov",
						snippet: "Real-time U.S. Population Clock estimate.",
						publishedAt: "2026-04-01",
						score: 0.85,
					},
				],
			};
		},
	};

	const retrySvc = new SearchService({
		resolveChain: () => ({
			primary: permanentAuthFail,
			chain: [permanentAuthFail, transientTimeout],
		}),
	});
	const recovered = await retrySvc.executeWebSearch("US population", {
		maxRetries: 1,
		fetchContent: false,
	});
	assert.equal(authCalls, 1, "401 must not retry");
	assert.equal(transientCalls, 2, "transient timeout should retry once");
	assert.equal(recovered.success, true);
	assert.equal(recovered.citations[0].domain, "census.gov");

	// 4b. Decomposed OR queries do not re-call permanently failing 401 provider across sub-queries
	let authCallsMulti = 0;
	const multiFail = {
		name: "auth-fail-multi",
		isConfigured: () => true,
		async search() {
			authCallsMulti += 1;
			throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
		},
	};
	const multiFailSvc = new SearchService({
		resolveChain: () => ({ primary: multiFail, chain: [multiFail] }),
	});
	const multiFailRes = await multiFailSvc.executeWebSearch(
		"current US population 2026 OR US population census bureau",
		{ maxRetries: 1, fetchContent: false },
	);
	assert.equal(multiFailRes.success, false);
	assert.equal(authCallsMulti, 1, "permanent 403 must be skipped on subsequent decomposed queries");

	// 4c. Runtime provider recovery bypasses stale demo cache without service restart
	let useLiveProvider = false;
	const demoProvider = {
		name: "mock",
		isConfigured: () => true,
		async search() {
			return {
				provider: "mock",
				isDemo: true,
				results: [
					{
						title: "Offline Sample",
						url: "https://example.org/demo",
						snippet: "Demo sample",
						score: 0.6,
					},
				],
			};
		},
	};
	const liveProvider = {
		name: "tavily",
		isConfigured: () => useLiveProvider,
		async search() {
			return {
				provider: "tavily",
				isDemo: false,
				results: [
					{
						title: "Live Census Estimate",
						url: "https://www.census.gov/popclock/",
						domain: "census.gov",
						snippet: "Official U.S. Census Bureau Population Clock.",
						publishedAt: "2026-04-01",
						score: 0.95,
					},
				],
			};
		},
	};
	const hotSwapSvc = new SearchService({
		resolveChain: () =>
			useLiveProvider
				? { primary: liveProvider, chain: [liveProvider] }
				: { primary: demoProvider, chain: [demoProvider] },
	});
	const cachedDemoRes = await hotSwapSvc.executeWebSearch("US population census", {
		fetchContent: false,
	});
	assert.equal(cachedDemoRes.provider, "mock");
	useLiveProvider = true;
	const liveRecoveredRes = await hotSwapSvc.executeWebSearch("US population census", {
		fetchContent: false,
	});
	assert.equal(liveRecoveredRes.provider, "tavily");
	assert.equal(liveRecoveredRes.cached, false);
	assert.equal(liveRecoveredRes.citations[0].domain, "census.gov");

	// 5. Google adapter redacts URL query secrets on transport errors and maps AbortError to 504
	const googleSecretLeakRisk = new GoogleSearchAdapter({
		apiKey: "AIza-super-secret-key",
		engineId: "cx-secret-id",
		fetchImpl: async () => {
			throw new Error(
				"fetch failed for https://www.googleapis.com/customsearch/v1?key=AIza-super-secret-key",
			);
		},
	});
	await assert.rejects(
		() => googleSecretLeakRisk.search("test"),
		(err) =>
			err.statusCode === 503 && !String(err.message).includes("AIza-super-secret-key"),
	);

	const tavilyTimeout = new TavilySearchAdapter({
		apiKey: "tvly-test",
		fetchImpl: async () => {
			const e = new Error("timed out");
			e.name = "AbortError";
			throw e;
		},
	});
	await assert.rejects(() => tavilyTimeout.search("test"), (e) => e.statusCode === 504);

	// 6. MockSearchAdapter returns [] for unrelated topics instead of irrelevant AI corpus
	const mockAdapter = new MockSearchAdapter();
	const unmatched = await mockAdapter.search(
		"current US population 2026 OR US population census bureau",
	);
	assert.equal(unmatched.results.length, 0);

	// 7. Authoritative .gov Census result outranks non-authoritative generic result & dedupes www vs bare domain
	const ranked = dedupeAndRankResults([
		{
			title: "Generic Population Blog",
			url: "https://randomblog.example.com/us-pop",
			snippet: "Rough estimate",
			score: 0.78,
		},
		{
			title: "U.S. Census Bureau Population Clock",
			url: "https://www.census.gov/popclock/",
			snippet: "Official Census Bureau counter",
			publishedAt: "2026-04-01",
			score: 0.75,
		},
		{
			title: "Census Popclock Mirror",
			url: "https://census.gov/popclock",
			snippet: "Same resource without www",
			score: 0.7,
		},
	]);
	assert.equal(ranked.length, 2);
	assert.equal(ranked[0].domain, "census.gov");
});

test("Response Quality Tests: US population fallback separates historical baseline, avoids fabrication, handles undated & conflicting sources", async () => {
	const demo = new DemoProvider();
	const query = "current US population 2026 OR US population census bureau";

	// 1. Unavailable search fallback for US population
	const unavailableReply = await demo.runAgentLoop({
		prompt: query,
		metadata: {
			mode: "assistant",
			message: query,
			webSearch: {
				success: false,
				citations: [],
				limitation: "Live web search is currently unavailable.",
			},
		},
		executeTool: async () => ({ success: true }),
	});
	assert.doesNotMatch(unavailableReply.text, LEAKY_INTERNAL_RX);
	assert.doesNotMatch(unavailableReply.text, /knowledge base|indexed document/i);
	assert.doesNotMatch(unavailableReply.text, /\[1\]/);
	assert.match(unavailableReply.text, /2020 U\.S\. Decennial Census/i);
	assert.match(unavailableReply.text, /331,449,281/);
	assert.match(unavailableReply.text, /April 1, 2020/);
	assert.match(unavailableReply.text, /https:\/\/www\.census\.gov\/popclock\//);
	assert.match(unavailableReply.text, /unverified|cannot verify|cannot retrieve/i);

	// 2. Undated + conflicting retrieved citations are clearly labeled without inventing dates
	const conflictingCitations = [
		{
			index: 1,
			title: "U.S. Census Bureau Population Clock",
			domain: "census.gov",
			url: "https://www.census.gov/popclock/",
			publishedAt: null,
			retrievedAt: "2026-06-01T12:00:00.000Z",
			snippet: "Estimated U.S. population is 341.8 million according to modeled counter.",
		},
		{
			index: 2,
			title: "Secondary Demographic Overview",
			domain: "example.org",
			url: "https://example.org/demographics",
			publishedAt: "2025-07-01",
			retrievedAt: "2026-06-01T12:00:00.000Z",
			snippet: "Estimated U.S. population listed at 336.5 million.",
		},
	];
	const groundedReply = await demo.runAgentLoop({
		prompt: query,
		metadata: {
			mode: "assistant",
			message: query,
			webSearch: {
				provider: "tavily",
				isDemo: false,
				citations: conflictingCitations,
			},
		},
		executeTool: async () => ({ success: true }),
	});
	assert.doesNotMatch(groundedReply.text, LEAKY_INTERNAL_RX);
	assert.match(groundedReply.text, /undated, retrieved 2026-06-01/i);
	assert.match(groundedReply.text, /Cross-source comparison/i);
	assert.match(groundedReply.text, /\[1\]/);
	assert.match(groundedReply.text, /\[2\]/);

	// 3. Prompt builder embeds attribution, undated, and KB-isolation instructions
	const structured = buildStructuredPrompt({
		message: query,
		context: {
			mode: "research",
			webSearch: {
				queries: [query],
				limitation: "Live web search is currently unavailable.",
				citations: [],
			},
		},
	});
	assert.match(structured.systemInstruction, /Never fabricate citations or URLs/i);
	assert.match(structured.systemInstruction, /publishedAt is null/i);
	assert.match(structured.systemInstruction, /knowledge-base boundaries/i);

	// 4. Client-disabled webSearch: false on US population query still avoids fabrication and separates historical baseline
	const clientDisabledReply = await demo.runAgentLoop({
		prompt: query,
		metadata: {
			mode: "assistant",
			message: query,
		},
		executeTool: async () => ({ success: true }),
	});
	assert.doesNotMatch(clientDisabledReply.text, LEAKY_INTERNAL_RX);
	assert.match(clientDisabledReply.text, /331,449,281/);
	assert.match(clientDisabledReply.text, /https:\/\/www\.census\.gov\/popclock\//);

	// 5. Irrelevant search sources add explicit relevance caveat rather than false confidence
	const irrelevantCitations = [
		{
			index: 1,
			title: "Cooking Tips for Beginners",
			domain: "example.com",
			url: "https://example.com/cooking",
			publishedAt: "2025-05-01",
			retrievedAt: "2026-06-01T12:00:00.000Z",
			snippet: "How to boil pasta al dente in 8 minutes.",
		},
	];
	const weakMatchReply = await demo.runAgentLoop({
		prompt: query,
		metadata: {
			mode: "assistant",
			message: query,
			webSearch: {
				provider: "tavily",
				isDemo: false,
				citations: irrelevantCitations,
			},
		},
		executeTool: async () => ({ success: true }),
	});
	assert.match(weakMatchReply.text, /Relevance limitation/i);
});

test("Knowledge-Base Tests: irrelevant KB docs do not leak into current-fact answers and outdated KB notes are caveated", async () => {
	clearDocuments();
	const sessionId = `kb-quality-${Date.now()}`;

	// Upload completely unrelated documents
	await indexDocuments(
		[
			{
				id: "pasta-recipe",
				title: "Homemade Marinara Recipe",
				content: "Simmer crushed tomatoes with garlic, olive oil, and fresh basil.",
			},
			{
				id: "sprint-retro",
				title: "Q1 Engineering Sprint Notes",
				content: "Improve SQLite migration latency and reduce bundle size.",
			},
		],
		{ sessionId },
	);

	// 1. Querying unrelated current public fact must return 0 KB matches
	const unrelatedHits = await queryDocuments(
		"current US population 2026 OR US population census bureau",
		5,
		{ sessionId },
	);
	assert.equal(unrelatedHits.length, 0);

	// 2. Uploading an older census doc and asking in knowledge mode includes freshness caveat
	await indexDocuments(
		[
			{
				id: "census-2020-note",
				title: "2020 Census Baseline Memo",
				content: "2020 US Census bureau population count was 331,449,281.",
			},
		],
		{ sessionId },
	);
	const censusHits = await queryDocuments("US populations census bureau", 5, { sessionId });
	assert.ok(censusHits.length >= 1, "plural/singular query variation should match relevant KB doc");

	const demo = new DemoProvider();
	const kbReply = await demo.runAgentLoop({
		prompt: "current US population 2026 OR US population census bureau",
		metadata: {
			mode: "knowledge",
			message: "current US population 2026 OR US population census bureau",
			context: { ragDocs: censusHits },
		},
		executeTool: async () => ({ success: true }),
	});
	assert.match(kbReply.text, /do not independently verify current external public statistics/i);
});

test("Agent Loop & Integration Tests: stream rebuilds structuredPrompt, handles failed searchWeb cleanly, and /api/chat routes work end-to-end", async () => {
	// 1. AIOrchestrator.stream rebuilds structuredPrompt after pre-stream web search runs
	let seenSystemInstruction = "";
	const spyPrimary = {
		isConfigured: () => true,
		async *streamAgentLoop({ structuredPrompt }) {
			seenSystemInstruction = structuredPrompt?.systemInstruction || "";
			yield {
				type: "token",
				text: "Verified response.",
				model: "gemini-mock",
			};
		},
	};
	const orch = new AIOrchestrator({
		primaryProvider: spyPrimary,
		fallbackProvider: new DemoProvider(),
	});

	const prevMock = process.env.ALLOW_MOCK_SEARCH;
	process.env.ALLOW_MOCK_SEARCH = "false";
	try {
		const events = [];
		for await (const ev of orch.stream({
			message: "current US population 2026 OR US population census bureau",
			sessionId: `stream-sync-${Date.now()}`,
		})) {
			events.push(ev);
		}
		assert.match(seenSystemInstruction, /"webSearchLimitation": "Live web search is currently unavailable\."/);
		const errEvt = events.find((e) => e.type === "search" && e.stage === "error");
		assert.ok(errEvt);
		assert.doesNotMatch(errEvt.message, LEAKY_INTERNAL_RX);

		// 2. When Gemini invokes searchWeb and it fails, tool result propagates cleanly to SSE & Demo fallback
		const failingToolPrimary = {
			isConfigured: () => true,
			async *streamAgentLoop({ executeTool, sessionId }) {
				const toolResult = await executeTool(
					"searchWeb",
					{ query: "current US population 2026" },
					{ sessionId },
				);
				yield {
					type: "tool",
					tool: "searchWeb",
					args: { query: "current US population 2026" },
					message: toolResult.message,
					result: toolResult,
				};
			},
		};
		const prevFallback = process.env.ALLOW_DEMO_FALLBACK;
		process.env.ALLOW_DEMO_FALLBACK = "true";
		try {
			const toolOrch = new AIOrchestrator({
				primaryProvider: failingToolPrimary,
				fallbackProvider: new DemoProvider(),
			});
			const toolEvents = [];
			for await (const ev of toolOrch.stream({
				message: "Tell me about demography",
				sessionId: `tool-fail-${Date.now()}`,
				webSearch: false,
			})) {
				toolEvents.push(ev);
			}
			const searchErr = toolEvents.find((e) => e.type === "search" && e.stage === "error");
			assert.ok(searchErr);
			assert.doesNotMatch(searchErr.message, LEAKY_INTERNAL_RX);
			const textCombined = toolEvents
				.filter((e) => e.type === "token" || e.type === "chunk")
				.map((e) => e.text)
				.join("");
			assert.match(textCombined, /Unable to Verify Live Information/i);
			assert.doesNotMatch(textCombined, LEAKY_INTERNAL_RX);
		} finally {
			if (prevFallback === undefined) delete process.env.ALLOW_DEMO_FALLBACK;
			else process.env.ALLOW_DEMO_FALLBACK = prevFallback;
		}

		// 3. Full Express HTTP /api/chat and /api/chat/stream with ALLOW_MOCK_SEARCH=false
		const app = require("../../backend/src/app");
		const chatRes = await request(app)
			.post("/api/chat")
			.set("X-Session-Id", `us-pop-http-${Date.now()}`)
			.send({ message: "current US population 2026 OR US population census bureau" });
		assert.equal(chatRes.statusCode, 200);
		assert.equal(chatRes.body.success, true);
		assert.doesNotMatch(chatRes.body.message, LEAKY_INTERNAL_RX);
		assert.doesNotMatch(chatRes.body.message, /knowledge base|indexed document/i);
		assert.match(chatRes.body.message, /331,449,281/);
		assert.match(chatRes.body.message, /census\.gov\/popclock/);

		const streamRes = await request(app)
			.post("/api/chat/stream")
			.set("X-Session-Id", `us-pop-sse-${Date.now()}`)
			.send({ message: "current US population 2026 OR US population census bureau" });
		assert.equal(streamRes.statusCode, 200);
		assert.doesNotMatch(streamRes.text, LEAKY_INTERNAL_RX);
		assert.match(streamRes.text, /event: search/);
		assert.match(streamRes.text, /event: done/);
	} finally {
		if (prevMock === undefined) delete process.env.ALLOW_MOCK_SEARCH;
		else process.env.ALLOW_MOCK_SEARCH = prevMock;
	}
});

test("Gemini 429 Quota, Timeout, and Fast DemoProvider Fallback Regression Tests", async () => {
	// 1. Definitive quota-exhaustion 429 skips retries in callGemini while preserving transient 429 handling
	const quotaErr = Object.assign(
		new Error(
			"[429 Too Many Requests] You exceeded your current quota, please check your plan and billing details. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests",
		),
		{ status: 429 },
	);
	assert.equal(isQuotaExhaustedError(quotaErr), true);
	assert.equal(isDefinitiveNonRetryableGeminiError(quotaErr), true);
	assert.equal(isTransientError(quotaErr), false);
	assert.equal(isTransientError({ status: 429 }), true);

	let nonStreamAttempts = 0;
	const nonStreamRes = await callGemini(
		async () => {
			nonStreamAttempts += 1;
			throw quotaErr;
		},
		{ maxRetries: 2, baseDelay: 50 },
	);
	assert.equal(nonStreamRes.success, false);
	assert.equal(nonStreamRes.isFallback, true);
	assert.equal(nonStreamAttempts, 1, "definitive quota-exhausted 429 must skip retry sleeps");

	// 2. GeminiProvider.streamAgentLoop exits immediately on 429 quota exhaustion without cascading remaining models
	let quotaModelAttempts = 0;
	const quotaClient = class {
		getGenerativeModel() {
			return {
				startChat: () => ({
					async sendMessageStream() {
						quotaModelAttempts += 1;
						throw quotaErr;
					},
				}),
			};
		}
	};
	const quotaProvider = new GeminiProvider({
		apiKey: "fake-key",
		modelNames: [
			"gemini-3-flash-preview",
			"gemini-3.8-flash",
			"gemini-3.5-flash-lite",
			"gemini-3.1-flash-lite",
		],
		GoogleGenerativeAI: quotaClient,
	});

	const prevAllowFallback = process.env.ALLOW_DEMO_FALLBACK;
	const prevMockSearch = process.env.ALLOW_MOCK_SEARCH;
	process.env.ALLOW_DEMO_FALLBACK = "true";
	process.env.ALLOW_MOCK_SEARCH = "false";
	try {
		const orch = new AIOrchestrator({
			primaryProvider: quotaProvider,
			fallbackProvider: new DemoProvider(),
		});
		const startedAt = Date.now();
		const events = [];
		for await (const ev of orch.stream({
			message: "current US population 2026 OR US population census bureau",
			sessionId: `quota-fallback-${Date.now()}`,
		})) {
			events.push(ev);
		}
		const elapsedMs = Date.now() - startedAt;
		assert.equal(quotaModelAttempts, 1, "must abort remaining models immediately on 429 quota exhaustion");
		assert.ok(elapsedMs < 2000, `Expected immediate fallback, took ${elapsedMs}ms`);
		const combinedText = events
			.filter((e) => e.type === "token" || e.type === "chunk")
			.map((e) => e.text)
			.join("");
		assert.match(combinedText, /331,449,281/);
		assert.doesNotMatch(combinedText, LEAKY_INTERNAL_RX);
		assert.ok(events.some((e) => e.type === "done" && e.model === "demo"));
	} finally {
		if (prevAllowFallback === undefined) delete process.env.ALLOW_DEMO_FALLBACK;
		else process.env.ALLOW_DEMO_FALLBACK = prevAllowFallback;
		if (prevMockSearch === undefined) delete process.env.ALLOW_MOCK_SEARCH;
		else process.env.ALLOW_MOCK_SEARCH = prevMockSearch;
	}

	// 3. Transient 503 on primary model fails over to secondary model cleanly
	let failoverAttempts = 0;
	const transientClient = class {
		getGenerativeModel({ model }) {
			return {
				startChat: () => ({
					async sendMessageStream() {
						failoverAttempts += 1;
						if (model === "gemini-3-flash-preview") {
							throw Object.assign(new Error("503 Service Unavailable"), { status: 503 });
						}
						return {
							response: Promise.resolve({}),
							stream: (async function* () {
								yield { text: () => "Secondary model succeeded." };
							})(),
						};
					},
				}),
			};
		}
	};
	const failoverProvider = new GeminiProvider({
		apiKey: "fake-key",
		modelNames: ["gemini-3-flash-preview", "gemini-3.8-flash"],
		GoogleGenerativeAI: transientClient,
	});
	const failoverTokens = [];
	for await (const ev of failoverProvider.streamAgentLoop({
		prompt: "Say hello",
		sessionId: "transient-failover-session",
		executeTool: async () => ({ success: true }),
	})) {
		if (ev.type === "token") failoverTokens.push(ev.text);
	}
	assert.equal(failoverAttempts, 2);
	assert.equal(failoverTokens.join(""), "Secondary model succeeded.");

	// 4. Shared streaming total timeout prevents multi-model inactivity waits from compounding
	const prevInactivity = process.env.GEMINI_STREAM_TIMEOUT_MS;
	const prevTotal = process.env.GEMINI_STREAM_TOTAL_TIMEOUT_MS;
	process.env.GEMINI_STREAM_TIMEOUT_MS = "60";
	process.env.GEMINI_STREAM_TOTAL_TIMEOUT_MS = "110";
	process.env.ALLOW_DEMO_FALLBACK = "true";
	try {
		let timeoutModelCalls = 0;
		const hangingClient = class {
			getGenerativeModel() {
				return {
					startChat: () => ({
						async sendMessageStream(_input, { signal }) {
							timeoutModelCalls += 1;
							return await new Promise((_resolve, reject) => {
								if (signal.aborted) {
									const err = new Error("Aborted");
									err.name = "AbortError";
									return reject(err);
								}
								signal.addEventListener("abort", () => {
									const err = new Error("Aborted");
									err.name = "AbortError";
									reject(err);
								});
							});
						},
					}),
				};
			}
		};
		const hangingProvider = new GeminiProvider({
			apiKey: "fake-key",
			modelNames: ["m1", "m2", "m3", "m4"],
			GoogleGenerativeAI: hangingClient,
		});
		const timeoutOrch = new AIOrchestrator({
			primaryProvider: hangingProvider,
			fallbackProvider: new DemoProvider(),
		});
		const startedAt = Date.now();
		const timeoutEvents = [];
		for await (const ev of timeoutOrch.stream({
			message: "Plan a focused study session",
			sessionId: `shared-timeout-${Date.now()}`,
			webSearch: false,
		})) {
			timeoutEvents.push(ev);
		}
		const elapsed = Date.now() - startedAt;
		assert.ok(timeoutModelCalls < 4, `shared total timeout should cap model cascade (saw ${timeoutModelCalls})`);
		assert.ok(elapsed < 500, `shared timeout should bound total wait (took ${elapsed}ms)`);
		assert.ok(timeoutEvents.some((e) => e.type === "done" && e.model === "demo"));
	} finally {
		if (prevInactivity === undefined) delete process.env.GEMINI_STREAM_TIMEOUT_MS;
		else process.env.GEMINI_STREAM_TIMEOUT_MS = prevInactivity;
		if (prevTotal === undefined) delete process.env.GEMINI_STREAM_TOTAL_TIMEOUT_MS;
		else process.env.GEMINI_STREAM_TOTAL_TIMEOUT_MS = prevTotal;
		if (prevAllowFallback === undefined) delete process.env.ALLOW_DEMO_FALLBACK;
		else process.env.ALLOW_DEMO_FALLBACK = prevAllowFallback;
	}

	// 5. Partial output followed by mid-stream failure never cascades to another model or DemoProvider
	let partialCascadeModels = 0;
	const midStreamFailClient = class {
		getGenerativeModel() {
			return {
				startChat: () => ({
					async sendMessageStream() {
						partialCascadeModels += 1;
						return {
							response: Promise.resolve({}),
							stream: (async function* () {
								yield { text: () => "Partial verified answer " };
								throw new Error("Mid-stream socket reset");
							})(),
						};
					},
				}),
			};
		}
	};
	const midStreamPrimary = new GeminiProvider({
		apiKey: "fake-key",
		modelNames: ["m1", "m2"],
		GoogleGenerativeAI: midStreamFailClient,
	});
	process.env.ALLOW_DEMO_FALLBACK = "true";
	try {
		const midOrch = new AIOrchestrator({
			primaryProvider: midStreamPrimary,
			fallbackProvider: new DemoProvider(),
		});
		const observed = [];
		await assert.rejects(
			async () => {
				for await (const ev of midOrch.stream({
					message: "Explain photosynthesis",
					sessionId: `partial-err-${Date.now()}`,
					webSearch: false,
				})) {
					observed.push(ev);
				}
			},
			/Mid-stream socket reset/i,
		);
		assert.equal(partialCascadeModels, 1, "must not run secondary model after emitting partial output");
		assert.equal(
			observed.some((e) => e.type === "done" || e.model === "demo"),
			false,
			"must never emit done or DemoProvider output after partial primary stream failure",
		);
	} finally {
		if (prevAllowFallback === undefined) delete process.env.ALLOW_DEMO_FALLBACK;
		else process.env.ALLOW_DEMO_FALLBACK = prevAllowFallback;
	}

	// 6. Nested Gemini SDK error wrappers (cause / errorDetails / nested Google error object) are classified properly
	assert.equal(
		isQuotaExhaustedError({
			cause: { status: 429, message: "You exceeded your current quota" },
		}),
		true,
	);
	assert.equal(
		isQuotaExhaustedError({
			error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded for quota metric" },
		}),
		true,
	);
	assert.equal(
		isDefinitiveNonRetryableGeminiError({
			errorDetails: [{ reason: "API_KEY_INVALID" }],
			message: "API_KEY_INVALID",
		}),
		true,
	);
});
