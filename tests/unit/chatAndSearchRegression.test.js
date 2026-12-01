"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const request = require("supertest");

const { AIOrchestrator } = require("../../backend/src/ai/orchestrator");
const { GeminiProvider, DemoProvider } = require("../../backend/src/ai/providers");
const { generateTokenPair } = require("../../backend/src/services/authService");
const {
	resolveSearchProviderChain,
	getSearchStatus,
} = require("../../backend/src/services/search");
const { SearchService } = require("../../backend/src/services/searchService");
const { TavilySearchAdapter } = require("../../backend/src/services/search/tavilyAdapter");
const { BraveSearchAdapter } = require("../../backend/src/services/search/braveAdapter");
const { GoogleSearchAdapter } = require("../../backend/src/services/search/googleAdapter");

test("GeminiProvider streamAgentLoop supports chat functionCalls once, incorporates result, and does not double-run runAgentLoop", async () => {
	let sendMessageStreamCalls = 0;
	let runAgentLoopCalled = false;
	let toolExecCount = 0;

	const fakeClient = {
		getGenerativeModel: () => ({
			startChat: () => ({
				async sendMessageStream(input) {
					sendMessageStreamCalls += 1;
					if (sendMessageStreamCalls === 1) {
						return {
							response: Promise.resolve({}),
							stream: (async function* () {
								yield {
									functionCalls: () => [
										{ name: "searchWeb", args: { query: "Next.js 16 release" } },
									],
									text: () => "",
								};
							})(),
						};
					}
					assert.ok(Array.isArray(input));
					assert.equal(input[0].functionResponse.name, "searchWeb");
					return {
						response: Promise.resolve({}),
						stream: (async function* () {
							yield { text: () => "Based on search results, " };
							yield { text: () => "Next.js added improved caching [1]." };
						})(),
					};
				},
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
	provider.runAgentLoop = async () => {
		runAgentLoopCalled = true;
		return { text: "should not run", tools: [], model: "gemini-3-flash-preview" };
	};

	const events = [];
	for await (const ev of provider.streamAgentLoop({
		prompt: "What is in the latest Next.js release?",
		sessionId: "stream-tool-test",
		executeTool: async (name, args) => {
			toolExecCount += 1;
			return {
				success: true,
				tool: name,
				message: `Found 1 source for ${args.query}`,
				provider: "tavily",
				isDemo: false,
				result: [
					{
						index: 1,
						title: "Next.js Release Notes",
						url: "https://nextjs.org/blog/next-16",
						domain: "nextjs.org",
						snippet: "Next.js 16 overview.",
					},
				],
			};
		},
	})) {
		events.push(ev);
	}

	assert.equal(sendMessageStreamCalls, 2);
	assert.equal(toolExecCount, 1);
	assert.equal(runAgentLoopCalled, false);
	assert.equal(events[0].type, "tool");
	assert.equal(events[0].tool, "searchWeb");
	const fullText = events
		.filter((e) => e.type === "token")
		.map((e) => e.text)
		.join("");
	assert.match(fullText, /Next\.js added improved caching \[1\]/);
});

test("GeminiProvider streamAgentLoop resets inactivity timer per chunk so healthy slow streams complete", async () => {
	const prevInactivity = process.env.GEMINI_STREAM_TIMEOUT_MS;
	const prevTotal = process.env.GEMINI_STREAM_TOTAL_TIMEOUT_MS;
	process.env.GEMINI_STREAM_TIMEOUT_MS = "60";
	process.env.GEMINI_STREAM_TOTAL_TIMEOUT_MS = "500";

	try {
		const fakeClient = {
			getGenerativeModel: () => ({
				generateContentStream: async (_prompt, { signal }) => ({
					response: Promise.resolve({}),
					stream: (async function* () {
						for (let i = 0; i < 3; i++) {
							await new Promise((r) => setTimeout(r, 35));
							assert.equal(signal.aborted, false, "stream should stay alive across active chunks");
							yield { text: () => `chunk-${i} ` };
						}
					})(),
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

		const tokens = [];
		for await (const ev of provider.streamAgentLoop({
			prompt: "Long healthy stream",
			sessionId: "inactivity-reset-session",
			executeTool: async () => ({ success: true }),
		})) {
			if (ev.type === "token") tokens.push(ev.text);
		}
		assert.equal(tokens.join(""), "chunk-0 chunk-1 chunk-2 ");
	} finally {
		if (prevInactivity === undefined) delete process.env.GEMINI_STREAM_TIMEOUT_MS;
		else process.env.GEMINI_STREAM_TIMEOUT_MS = prevInactivity;
		if (prevTotal === undefined) delete process.env.GEMINI_STREAM_TOTAL_TIMEOUT_MS;
		else process.env.GEMINI_STREAM_TOTAL_TIMEOUT_MS = prevTotal;
	}
});

test("AIOrchestrator propagates searchWeb tool citations into SSE search/done events and surfaces total failure", async () => {
	// 1. Dynamically invoked searchWeb propagates citations in both non-stream & SSE stream
	const citationObj = {
		index: 1,
		title: "Official Next.js Blog",
		url: "https://nextjs.org/blog",
		domain: "nextjs.org",
		snippet: "Latest Next.js release details.",
	};

	const mockPrimary = {
		isConfigured: () => true,
		async *streamAgentLoop() {
			yield {
				type: "tool",
				tool: "searchWeb",
				args: { query: "latest Next.js release" },
				message: "Consulted 1 source",
				result: {
					success: true,
					provider: "tavily",
					isDemo: false,
					result: [citationObj],
				},
			};
			yield {
				type: "token",
				text: "Next.js announced a new release [1].",
				model: "gemini-3-flash-preview",
			};
		},
	};

	const orch = new AIOrchestrator({
		primaryProvider: mockPrimary,
		fallbackProvider: new DemoProvider(),
	});

	const streamEvents = [];
	for await (const ev of orch.stream({
		message: "Tell me about web tooling",
		sessionId: `tool-cite-${Date.now()}`,
		webSearch: false,
	})) {
		streamEvents.push(ev);
	}

	const searchEvt = streamEvents.find((e) => e.type === "search");
	const doneEvt = streamEvents.find((e) => e.type === "done");
	assert.ok(searchEvt, "SSE must emit search event when searchWeb tool returns sources");
	assert.equal(searchEvt.sources[0].url, "https://nextjs.org/blog");
	assert.equal(doneEvt.citations.length, 1);
	assert.equal(doneEvt.citations[0].url, "https://nextjs.org/blog");

	// 2. When primary fails AND no fallback exists, explicit error is thrown instead of silent empty reply
	const failingPrimary = {
		isConfigured: () => true,
		async runAgentLoop() {
			throw new Error("Upstream Gemini 503");
		},
		streamAgentLoop() {
			return {
				[Symbol.asyncIterator]() {
					return {
						async next() {
							throw new Error("Upstream Gemini 503");
						},
					};
				},
			};
		},
	};
	const noFallbackOrch = new AIOrchestrator({
		primaryProvider: failingPrimary,
		fallbackProvider: null,
	});
	noFallbackOrch.fallbackProvider = null;

	await assert.rejects(
		() =>
			noFallbackOrch.generate({
				message: "Hello",
				sessionId: `all-fail-${Date.now()}`,
			}),
		/All AI providers failed/i,
	);
});

test("Chat API enforces strict conversation ownership BEFORE opening SSE stream", async () => {
	const app = require("../../backend/src/app");
	const session = `chat-iso-${Date.now()}`;
	const userA = generateTokenPair({ id: "chat-user-a", email: "ca@example.com", role: "user" }).accessToken;
	const userB = generateTokenPair({ id: "chat-user-b", email: "cb@example.com", role: "user" }).accessToken;

	const createConv = await request(app)
		.post("/api/conversations")
		.set("Authorization", `Bearer ${userA}`)
		.set("X-Session-Id", session)
		.send({ title: "Private Chat A" });
	assert.equal(createConv.statusCode, 201);
	const convId = createConv.body.conversation.id;

	// User B attempting to stream or post to User A's conversation gets immediate 403
	const bStream = await request(app)
		.post("/api/chat/stream")
		.set("Authorization", `Bearer ${userB}`)
		.set("X-Session-Id", session)
		.send({ message: "Read secret", conversationId: convId });
	assert.equal(bStream.statusCode, 403);

	// Non-existent conversationId returns 404 before opening SSE stream
	const missingStream = await request(app)
		.post("/api/chat/stream")
		.set("Authorization", `Bearer ${userA}`)
		.set("X-Session-Id", session)
		.send({ message: "Hello", conversationId: "conv-does-not-exist" });
	assert.equal(missingStream.statusCode, 404);
});

test("Web Search blocks silent mock results in production, propagates malformed 502 fallback, and returns 429/503 HTTP errors", async () => {
	// 1. Production with unset search keys returns chain: [] & isLiveSearch: false
	const prodChain = resolveSearchProviderChain({ NODE_ENV: "production" });
	assert.equal(prodChain.chain.length, 0);
	assert.equal(prodChain.primary, null);
	assert.equal(getSearchStatus({ NODE_ENV: "production" }).activeProvider, "none");

	const unconfiguredService = new SearchService({
		resolveChain: () => resolveSearchProviderChain({ NODE_ENV: "production" }),
	});
	const unconfRes = await unconfiguredService.executeWebSearch("latest Next.js release");
	assert.equal(unconfRes.success, false);
	assert.equal(unconfRes.statusCode, 503);
	assert.equal(unconfRes.citations.length, 0);
	assert.match(unconfRes.limitation, /unavailable/i);
	assert.doesNotMatch(
		unconfRes.limitation,
		/TAVILY_API_KEY|BRAVE_SEARCH_API_KEY|GOOGLE_SEARCH_API_KEY|GOOGLE_SEARCH_ENGINE_ID|credentials|not configured/i,
	);

	// 2. Malformed upstream JSON / payload triggers fallback to healthy secondary provider
	const malformedTavily = new TavilySearchAdapter({
		apiKey: "mock-tavily-stub",
		fetchImpl: async () => ({
			ok: true,
			json: async () => ({ unexpected: true }),
		}),
	});
	const goodBrave = new BraveSearchAdapter({
		apiKey: "mock-brave-stub",
		fetchImpl: async () => ({
			ok: true,
			json: async () => ({
				web: {
					results: [
						{
							title: "Next.js Official Release",
							url: "https://nextjs.org/blog/next-16",
							description: "Official release notes",
						},
					],
				},
			}),
		}),
	});
	const failoverService = new SearchService({
		resolveChain: () => ({ primary: malformedTavily, chain: [malformedTavily, goodBrave] }),
		fetchPage: async () => ({ extractedText: "Full official release notes" }),
	});
	const fallbackRes = await failoverService.executeWebSearch("latest Next.js release", {
		fetchContent: true,
		maxRetries: 0,
	});
	assert.equal(fallbackRes.success, true);
	assert.equal(fallbackRes.provider, "brave");
	assert.equal(fallbackRes.citations[0].url, "https://nextjs.org/blog/next-16");

	// 3. Upstream 429 propagates HTTP 429 cleanly
	const rateLimitedGoogle = new GoogleSearchAdapter({
		apiKey: "mock-google-stub",
		engineId: "cx-test",
		fetchImpl: async () => ({ ok: false, status: 429 }),
	});
	const rlService = new SearchService({
		resolveChain: () => ({ primary: rateLimitedGoogle, chain: [rateLimitedGoogle] }),
	});
	const rlRes = await rlService.executeWebSearch("latest Next.js release", { maxRetries: 0 });
	assert.equal(rlRes.success, false);
	assert.equal(rlRes.statusCode, 429);
	assert.match(rlRes.limitation, /rate limit/i);

	// 4. Route propagates error HTTP code in production when unconfigured
	const app = require("../../backend/src/app");
	const prevEnv = process.env.NODE_ENV;
	process.env.NODE_ENV = "production";
	try {
		const routeRes = await request(app)
			.post("/api/search")
			.send({ query: "latest Next.js release" });
		assert.equal(routeRes.statusCode, 503);
		assert.equal(routeRes.body.success, false);
		assert.equal(routeRes.body.citations.length, 0);
	} finally {
		process.env.NODE_ENV = prevEnv;
	}
});

test("Frontend apiFetch proactively refreshes expiring JWT and preserves POST body across 401 retry", async () => {
	const store = new Map();
	const fakePayload = Buffer.from(
		JSON.stringify({ sub: "u1", exp: Math.floor(Date.now() / 1000) - 30 }),
	).toString("base64url");
	const expiredJwt = `h.${fakePayload}.s`;
	const freshPayload = Buffer.from(
		JSON.stringify({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 600 }),
	).toString("base64url");
	const freshJwt = `h.${freshPayload}.s`;

	store.set("lavoro-auth-token", expiredJwt);
	store.set("lavoro-refresh-token", "placeholder-refresh-initial");
	store.set("lavoroSessionId", "sess-refresh-test");

	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, String(v)),
		removeItem: (k) => store.delete(k),
	};
	globalThis.window = {
		location: { hostname: "localhost", protocol: "http:", port: "10000", origin: "http://localhost:10000" },
		dispatchEvent: () => {},
	};
	globalThis.CustomEvent = class {
		constructor(type, init) {
			this.type = type;
			this.detail = init?.detail;
		}
	};

	const seenCalls = [];
	const origFetch = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		seenCalls.push({ url, method: init?.method, auth: init?.headers?.Authorization, body: init?.body });
		if (url.endsWith("/api/auth/refresh")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({ token: freshJwt, refreshToken: "placeholder-refresh-rotated" }),
			};
		}
		if (seenCalls.filter((c) => c.url.endsWith("/api/chat/stream")).length === 1) {
			return { ok: false, status: 401, json: async () => ({ message: "Expired" }) };
		}
		return { ok: true, status: 200, body: { getReader: () => ({}) } };
	};

	try {
		const apiModUrl = pathToFileURL(path.resolve(__dirname, "../../frontend/js/api.js")).href;
		const { apiFetch } = await import(`${apiModUrl}?t=${Date.now()}`);
		const payloadBody = JSON.stringify({ message: "Hello stream", mode: "assistant" });
		const res = await apiFetch("/api/chat/stream", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: payloadBody,
		});
		assert.equal(res.status, 200);
		assert.equal(seenCalls[0].url.endsWith("/api/auth/refresh"), true);
		const streamAttempts = seenCalls.filter((c) => c.url.endsWith("/api/chat/stream"));
		assert.equal(streamAttempts.length, 2);
		assert.equal(streamAttempts[0].body, payloadBody);
		assert.equal(streamAttempts[1].body, payloadBody);
	} finally {
		globalThis.fetch = origFetch;
		delete globalThis.localStorage;
		delete globalThis.window;
		delete globalThis.CustomEvent;
	}
});
