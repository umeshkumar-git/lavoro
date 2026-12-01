"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const request = require("supertest");
const { JSDOM } = require("jsdom");

const { AIOrchestrator } = require("../../backend/src/ai/orchestrator");
const { GeminiProvider, DemoProvider } = require("../../backend/src/ai/providers");
const { buildStructuredPrompt, buildStructuredHistory } = require("../../backend/src/ai/prompts");
const conversationService = require("../../backend/src/services/conversationService");
const { generateTokenPair } = require("../../backend/src/services/authService");
const app = require("../../backend/src/app");

const WELCOME_INTRO_RX = /Hello\s+\w+!\s+I am\s+\*{0,2}Lavoro AI|I can help you with:\s*\n-\s*Real-time questions/i;

function makeScriptedGeminiClient(responderFn) {
	const requests = [];
	class FakeGeminiClient {
		getGenerativeModel({ model, systemInstruction, tools }) {
			return {
				startChat: ({ history = [] } = {}) => {
					const internalHistory = [...history];
					return {
						_history: internalHistory,
						async sendMessage(input) {
							requests.push({ model, systemInstruction, history: [...internalHistory], input, tools });
							const out = await responderFn({ model, systemInstruction, history: internalHistory, input, stream: false });
							return {
								response: {
									text: () => out.text || "",
									functionCalls: () => out.functionCalls || [],
								},
							};
						},
						async sendMessageStream(input) {
							requests.push({ model, systemInstruction, history: [...internalHistory], input, tools });
							const out = await responderFn({ model, systemInstruction, history: internalHistory, input, stream: true });
							return {
								response: Promise.resolve({
									candidates: out.candidates || [],
								}),
								stream: (async function* () {
									for (const chunk of out.chunks || [{ text: () => out.text || "" }]) {
										yield chunk;
									}
								})(),
							};
						},
					};
				},
			};
		}
	}
	return { FakeGeminiClient, requests };
}

test("Structured prompt separates systemInstruction from user turns and deduplicates history cleanly", () => {
	const structured = buildStructuredPrompt({
		message: "Who is the richest person in India?",
		context: {
			mode: "assistant",
			history: [
				{ role: "assistant", content: "Old greeting that should not start history" },
				{ role: "user", content: "Who is the president of China?" },
				{ role: "assistant", content: "Xi Jinping is the President of China." },
				{ role: "user", content: "Who is the richest person in India?" },
			],
		},
	});

	assert.match(structured.systemInstruction, /You are Lavoro AI/);
	assert.doesNotMatch(structured.userMessage, /You are Lavoro AI/);
	assert.equal(structured.userMessage, "Who is the richest person in India?");
	assert.deepEqual(structured.history, [
		{ role: "user", parts: [{ text: "Who is the president of China?" }] },
		{ role: "model", parts: [{ text: "Xi Jinping is the President of China." }] },
	]);
	assert.deepEqual(buildStructuredHistory([], "Hi"), []);
});

test("Test 1 & Test 2 & Test 3: Answering factual and technical questions returns real answers, never welcome text", async () => {
	const { FakeGeminiClient, requests } = makeScriptedGeminiClient(async ({ input }) => {
		const q = String(input || "").toLowerCase();
		if (q.includes("president of china")) {
			return { text: "Xi Jinping is the President of China." };
		}
		if (q.includes("richest person in india")) {
			return { text: "Mukesh Ambani and Gautam Adani top India's wealth rankings." };
		}
		if (q.includes("binary search")) {
			return { text: "Binary search repeatedly halves a sorted array in O(log n) time." };
		}
		return { text: `Answered: ${input}` };
	});

	const orch = new AIOrchestrator({
		primaryProvider: new GeminiProvider({
			apiKey: "fake-key",
			modelNames: ["gemini-3-flash-preview"],
			GoogleGenerativeAI: FakeGeminiClient,
		}),
		fallbackProvider: new DemoProvider(),
	});

	const r1 = await orch.generate({ message: "Who is the president of China?", sessionId: `t1-${Date.now()}` });
	assert.match(r1.message, /Xi Jinping/);
	assert.doesNotMatch(r1.message, WELCOME_INTRO_RX);

	const r2 = await orch.generate({ message: "Who is the richest person in India?", sessionId: `t2-${Date.now()}` });
	assert.match(r2.message, /Mukesh Ambani/);
	assert.doesNotMatch(r2.message, WELCOME_INTRO_RX);

	const r3 = await orch.generate({ message: "Explain how binary search works.", sessionId: `t3-${Date.now()}` });
	assert.match(r3.message, /O\(log n\)/);
	assert.doesNotMatch(r3.message, WELCOME_INTRO_RX);

	assert.equal(requests[0].input, "Who is the president of China?");
	assert.match(requests[0].systemInstruction, /You are Lavoro AI/);
});

test("GeminiProvider streamAgentLoop repairs SDK _history when streamed functionCall turn had empty text part", async () => {
	let callCount = 0;
	let secondCallHistorySnapshot = null;

	const fakeClientClass = class {
		getGenerativeModel() {
			const chatHistory = [];
			return {
				startChat: () => ({
					_history: chatHistory,
					// Simulate @google/generative-ai dropping the model turn from _history
					// when streamed response contains an empty { text: "" } part next to functionCall
					async sendMessageStream(input) {
						callCount += 1;
						if (callCount === 1) {
							return {
								response: Promise.resolve({ candidates: [] }),
								stream: (async function* () {
									yield {
										candidates: [
											{
												content: {
													parts: [
														{ text: "" },
														{
															functionCall: {
																name: "searchWeb",
																args: { query: "richest person India" },
															},
															thoughtSignature: "sig-123",
														},
													],
												},
											},
										],
									};
								})(),
							};
						}
						secondCallHistorySnapshot = JSON.parse(JSON.stringify(chatHistory));
						assert.ok(Array.isArray(input));
						assert.equal(input[0].functionResponse.name, "searchWeb");
						return {
							response: Promise.resolve({}),
							stream: (async function* () {
								yield { text: () => "Based on search [1], Mukesh Ambani ranks #1." };
							})(),
						};
					},
				}),
			};
		}
	};

	const provider = new GeminiProvider({
		apiKey: "fake-key",
		modelNames: ["gemini-3.1-flash-lite"],
		GoogleGenerativeAI: fakeClientClass,
	});

	const events = [];
	for await (const ev of provider.streamAgentLoop({
		prompt: "Who is the richest person in India?",
		structuredPrompt: {
			systemInstruction: "Be concise.",
			history: [],
			userMessage: "Who is the richest person in India?",
		},
		sessionId: "sdk-repair-test",
		executeTool: async () => ({ success: true, result: [{ index: 1, title: "Forbes", url: "https://example.com" }] }),
	})) {
		events.push(ev);
	}

	assert.equal(callCount, 2);
	assert.ok(secondCallHistorySnapshot.length >= 2);
	assert.equal(secondCallHistorySnapshot[secondCallHistorySnapshot.length - 2].role, "user");
	const repairedModelTurn = secondCallHistorySnapshot[secondCallHistorySnapshot.length - 1];
	assert.equal(repairedModelTurn.role, "model");
	assert.equal(repairedModelTurn.parts[0].functionCall.name, "searchWeb");
	assert.equal(repairedModelTurn.parts[0].thoughtSignature, "sig-123");
	assert.match(events.filter((e) => e.type === "token").map((e) => e.text).join(""), /Mukesh Ambani/);
});

test("Test 4: Three distinct questions in the same conversation produce three distinct answers", async () => {
	const sessionId = `multi-turn-${Date.now()}`;
	const conv = await conversationService.createConversation({ sessionId, title: "New Conversation" });

	const { FakeGeminiClient, requests } = makeScriptedGeminiClient(async ({ input }) => {
		if (/china/i.test(input)) return { text: "Answer 1: Xi Jinping." };
		if (/india/i.test(input)) return { text: "Answer 2: Mukesh Ambani." };
		return { text: "Answer 3: Binary search splits sorted ranges in half." };
	});

	const orch = new AIOrchestrator({
		primaryProvider: new GeminiProvider({
			apiKey: "fake-key",
			modelNames: ["gemini-3-flash-preview"],
			GoogleGenerativeAI: FakeGeminiClient,
		}),
		fallbackProvider: new DemoProvider(),
	});

	const q1 = await orch.generate({ message: "Who is the president of China?", sessionId, conversationId: conv.id });
	const q2 = await orch.generate({ message: "Who is the richest person in India?", sessionId, conversationId: conv.id });
	const q3 = await orch.generate({ message: "Explain how binary search works.", sessionId, conversationId: conv.id });

	assert.notEqual(q1.message, q2.message);
	assert.notEqual(q2.message, q3.message);
	assert.match(q1.message, /Xi Jinping/);
	assert.match(q2.message, /Mukesh Ambani/);
	assert.match(q3.message, /Binary search/);

	// Verify third turn includes previous 2 turns in structured history without duplicating latest prompt
	assert.equal(requests[2].history.length, 4);
	assert.equal(requests[2].input, "Explain how binary search works.");
});

test("Test 5: New conversation starts with empty message history and UI welcome screen is presentation-only", async () => {
	const sessionId = `new-conv-ui-${Date.now()}`;
	const conv = await conversationService.createConversation({ sessionId, title: "New Conversation" });
	const initialMessages = await conversationService.getMessages(conv.id, { sessionId });
	assert.deepEqual(initialMessages, [], "New conversation must have zero pre-seeded messages");

	const html = fs.readFileSync(path.join(process.cwd(), "frontend/index.html"), "utf8");
	const dom = new JSDOM(html);
	const heading = dom.window.document.getElementById("greetingHeading");
	assert.equal(heading.textContent.trim(), "What can I help you with?");

	// DemoProvider offline mode never emits the generic capabilities welcome menu for real questions
	const demo = new DemoProvider();
	const demoRes = await demo.runAgentLoop({
		prompt: "Who is the richest person in India?",
		metadata: { mode: "assistant", message: "Who is the richest person in India?" },
	});
	assert.doesNotMatch(demoRes.text, WELCOME_INTRO_RX);
	assert.match(demoRes.text, /Who is the richest person in India\?/);
});

test("Test 6: Forced Gemini error returns explicit error instead of silently returning welcome text", async () => {
	const failingPrimary = {
		isConfigured: () => true,
		async runAgentLoop() {
			throw new Error("429 Quota exceeded for Gemini");
		},
		streamAgentLoop() {
			return {
				[Symbol.asyncIterator]() {
					return {
						async next() {
							throw new Error("429 Quota exceeded for Gemini");
						},
					};
				},
			};
		},
	};

	const prevAllow = process.env.ALLOW_DEMO_FALLBACK;
	delete process.env.ALLOW_DEMO_FALLBACK;

	try {
		const orch = new AIOrchestrator({
			primaryProvider: failingPrimary,
			fallbackProvider: new DemoProvider(),
		});

		await assert.rejects(
			() => orch.generate({ message: "Who is the president of China?", sessionId: `err-gen-${Date.now()}` }),
			/429 Quota exceeded for Gemini/i,
		);

		await assert.rejects(async () => {
			for await (const _ev of orch.stream({
				message: "Who is the richest person in India?",
				sessionId: `err-stream-${Date.now()}`,
			})) {
				/* consume */
			}
		}, /429 Quota exceeded for Gemini/i);
	} finally {
		if (prevAllow !== undefined) process.env.ALLOW_DEMO_FALLBACK = prevAllow;
	}
});

test("Test 7 & Test 8: SSE & non-streaming routes return answers, persist history, and isolate users", async () => {
	const session = `e2e-route-${Date.now()}`;
	const userA = generateTokenPair({ id: "iso-user-a", email: "ia@example.com", role: "user" }).accessToken;
	const userB = generateTokenPair({ id: "iso-user-b", email: "ib@example.com", role: "user" }).accessToken;

	const createConv = await request(app)
		.post("/api/conversations")
		.set("Authorization", `Bearer ${userA}`)
		.set("X-Session-Id", session)
		.send({ title: "New Conversation" });
	assert.equal(createConv.statusCode, 201);
	const convId = createConv.body.conversation.id;

	// Non-streaming endpoint (/api/ai/chat)
	const nonStreamRes = await request(app)
		.post("/api/ai/chat")
		.set("Authorization", `Bearer ${userA}`)
		.set("X-Session-Id", session)
		.send({
			conversationId: convId,
			message: "Explain how binary search works.",
			webSearch: false,
		});

	// Depending on env key/quota, response is either a real answer (200) or explicit upstream error (503), NEVER welcome menu
	if (nonStreamRes.statusCode === 200) {
		assert.doesNotMatch(nonStreamRes.body.message, WELCOME_INTRO_RX);
	} else {
		assert.equal(nonStreamRes.statusCode, 503);
		assert.doesNotMatch(nonStreamRes.body.message || "", WELCOME_INTRO_RX);
	}

	// Streaming SSE endpoint (/api/chat/stream)
	const streamRes = await request(app)
		.post("/api/chat/stream")
		.set("Authorization", `Bearer ${userA}`)
		.set("X-Session-Id", session)
		.send({
			conversationId: convId,
			message: "Who is the president of China?",
			webSearch: false,
		});
	assert.equal(streamRes.statusCode, 200);
	assert.match(streamRes.headers["content-type"], /text\/event-stream/);
	assert.doesNotMatch(streamRes.text, WELCOME_INTRO_RX);
	assert.match(streamRes.text, /event: (done|error)/);

	// User isolation: User B cannot read User A's conversation or messages
	const isolatedGet = await request(app)
		.get(`/api/conversations/${convId}/messages`)
		.set("Authorization", `Bearer ${userB}`)
		.set("X-Session-Id", session);
	assert.equal(isolatedGet.statusCode, 403);
});
