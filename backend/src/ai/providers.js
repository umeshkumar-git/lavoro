const { TOOL_DECLARATIONS, formatToolMessage } = require("./tools");
const { callGemini } = require("../services/geminiService");

function extractChunkText(chunk) {
	if (!chunk) return "";
	const parts = chunk?.candidates?.[0]?.content?.parts;
	if (Array.isArray(parts)) {
		return parts
			.filter((p) => typeof p?.text === "string" && p.text.length > 0)
			.map((p) => p.text)
			.join("");
	}
	try {
		const txt = typeof chunk.text === "function" ? chunk.text() : chunk.text;
		return typeof txt === "string" ? txt : "";
	} catch {
		return "";
	}
}

function extractChunkFunctionCalls(chunk) {
	if (!chunk) return [];
	if (typeof chunk.functionCalls === "function") {
		try {
			const calls = chunk.functionCalls();
			if (Array.isArray(calls) && calls.length > 0) return calls;
		} catch {
			/* ignore */
		}
	}
	const parts = chunk?.candidates?.[0]?.content?.parts;
	if (Array.isArray(parts)) {
		return parts.filter((p) => p?.functionCall).map((p) => p.functionCall);
	}
	return [];
}

function extractValidCandidateParts(chunk) {
	const rawParts = chunk?.candidates?.[0]?.content?.parts;
	if (!Array.isArray(rawParts)) return [];
	return rawParts.filter((part) => {
		if (!part || typeof part !== "object") return false;
		if (part.functionCall) return true;
		if (typeof part.text === "string" && part.text.length > 0) return true;
		return false;
	});
}

function toContentParts(input) {
	if (Array.isArray(input)) {
		return input.map((item) => (typeof item === "string" ? { text: item } : item));
	}
	return [{ text: String(input || "") }];
}

function historyEndsWithFunctionCall(history) {
	if (!Array.isArray(history) || history.length === 0) return false;
	const last = history[history.length - 1];
	return (
		last?.role === "model" &&
		Array.isArray(last?.parts) &&
		last.parts.some((p) => Boolean(p?.functionCall))
	);
}

class GeminiProvider {
	constructor({ apiKey, modelNames, GoogleGenerativeAI }) {
		this.modelNames = modelNames;
		this.client = apiKey ? new GoogleGenerativeAI(apiKey) : null;
	}

	isConfigured() {
		return Boolean(this.client);
	}

	async runAgentLoop({
		prompt,
		sessionId,
		maxIterations = 4,
		executeTool,
		onToolCall,
		structuredPrompt,
	}) {
		if (!this.client) return null;

		const systemInstruction = structuredPrompt?.systemInstruction;
		const initialInput = structuredPrompt?.userMessage || prompt;
		const chatHistory =
			Array.isArray(structuredPrompt?.history) && structuredPrompt.history.length > 0
				? structuredPrompt.history
				: undefined;

		let lastError = null;
		for (const modelName of this.modelNames) {
			try {
				const model = this.client.getGenerativeModel({
					model: modelName,
					tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
					...(systemInstruction ? { systemInstruction } : {}),
				});

				const chat = model.startChat(chatHistory ? { history: chatHistory } : undefined);
				const geminiCall = await callGemini(({ signal }) =>
					chat.sendMessage(initialInput, { signal }),
				);

				if (!geminiCall.success && geminiCall.isFallback) {
					lastError = new Error(geminiCall.error || geminiCall.text);
					continue;
				}

				let response = geminiCall.raw;
				let lastText = geminiCall.text;
				let iteration = 0;
				const toolHistory = [];

				while (iteration < maxIterations) {
					const calls = response?.response?.functionCalls?.();
					if (!calls || calls.length === 0) {
						break;
					}

					const functionResponses = [];
					for (const call of calls) {
						const toolResult = await executeTool(call.name, call.args, {
							sessionId,
						});
						const toolEvent = {
							tool: call.name,
							args: call.args,
							result: toolResult,
							message: formatToolMessage(call.name, toolResult),
						};

						toolHistory.push(toolEvent);
						if (onToolCall) {
							onToolCall(toolEvent);
						}

						functionResponses.push({
							functionResponse: {
								name: call.name,
								response: toolResult,
							},
						});
					}

					iteration++;
					let nextCall;
					if (
						typeof model.generateContent === "function" &&
						Array.isArray(chat?._history)
					) {
						if (!historyEndsWithFunctionCall(chat._history)) {
							const modelParts = response?.response?.candidates?.[0]?.content?.parts ||
								calls.map((fc) => ({ functionCall: fc }));
							chat._history.push({
								role: "user",
								parts: toContentParts(iteration === 1 ? initialInput : functionResponses),
							});
							chat._history.push({
								role: "model",
								parts: modelParts,
							});
						}
						chat._history.push({
							role: "user",
							parts: functionResponses,
						});
						nextCall = await callGemini(({ signal }) =>
							model.generateContent({ contents: chat._history }, { signal }),
						);
					} else {
						nextCall = await callGemini(({ signal }) =>
							chat.sendMessage(functionResponses, { signal }),
						);
					}
					if (!nextCall.success && nextCall.isFallback) {
						return {
							text: nextCall.text,
							model: modelName,
							tools: toolHistory,
						};
					}
					response = nextCall.raw;
					lastText = nextCall.text;
				}

				return {
					text: lastText,
					model: modelName,
					tools: toolHistory,
				};
			} catch (error) {
				lastError = error;
				console.error(`Gemini agent loop failed on ${modelName}:`, error.message);
			}
		}

		throw (
			lastError || new Error("No Gemini model was available for agent execution.")
		);
	}

	async *streamAgentLoop({
		prompt,
		sessionId,
		maxIterations = 4,
		executeTool,
		structuredPrompt,
		signal,
	}) {
		if (!this.client) return;

		const systemInstruction = structuredPrompt?.systemInstruction;
		const initialInput = structuredPrompt?.userMessage || prompt;
		const chatHistory =
			Array.isArray(structuredPrompt?.history) && structuredPrompt.history.length > 0
				? structuredPrompt.history
				: undefined;

		let hasStreamMethod = false;
		let lastError = null;

		for (const modelName of this.modelNames) {
			if (signal?.aborted) return;
			try {
				const model = this.client.getGenerativeModel({
					model: modelName,
					tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
					...(systemInstruction ? { systemInstruction } : {}),
				});

				const chat =
					typeof model.startChat === "function"
						? model.startChat(chatHistory ? { history: chatHistory } : undefined)
						: null;
				const canStreamChat =
					chat && typeof chat.sendMessageStream === "function";
				const canStreamDirect =
					typeof model.generateContentStream === "function";

				if (canStreamChat || canStreamDirect) {
					hasStreamMethod = true;
					const inactivityTimeoutMs = Number(
						process.env.GEMINI_STREAM_TIMEOUT_MS ||
							process.env.GEMINI_STREAM_INACTIVITY_MS ||
							25_000,
					);
					const totalTimeoutMs = Number(
						process.env.GEMINI_STREAM_TOTAL_TIMEOUT_MS ||
							Math.max(60_000, inactivityTimeoutMs * 2),
					);
					const timeoutController = new AbortController();
					const onParentAbort = () => timeoutController.abort(signal.reason);
					if (signal) {
						if (signal.aborted) return;
						signal.addEventListener("abort", onParentAbort, { once: true });
					}

					let inactivityTimer = null;
					const resetInactivityTimer = () => {
						if (inactivityTimer) clearTimeout(inactivityTimer);
						inactivityTimer = setTimeout(
							() =>
								timeoutController.abort(
									new Error(
										`Gemini stream stalled for ${inactivityTimeoutMs}ms`,
									),
								),
							inactivityTimeoutMs,
						);
					};
					const totalTimer = setTimeout(
						() =>
							timeoutController.abort(
								new Error(
									`Gemini stream exceeded total limit of ${totalTimeoutMs}ms`,
								),
							),
						totalTimeoutMs,
					);

					let yieldedText = false;
					try {
						let currentInput = initialInput;
						let explicitContents = null;
						let iteration = 0;

						while (iteration <= maxIterations) {
							resetInactivityTimer();
							const streamResult = explicitContents
								? await model.generateContentStream(
										{ contents: explicitContents },
										{ signal: timeoutController.signal },
									)
								: canStreamChat
									? await chat.sendMessageStream(currentInput, {
											signal: timeoutController.signal,
										})
									: await model.generateContentStream(currentInput, {
											signal: timeoutController.signal,
										});

							// Attach a noop catch on the secondary tee'd response promise so
							// aborted/failed Gemini streams never trigger an unhandledRejection crash.
							if (
								streamResult?.response &&
								typeof streamResult.response.catch === "function"
							) {
								streamResult.response.catch(() => {});
							}

							const pendingCalls = [];
							const capturedModelParts = [];
							let turnYieldedText = false;

							for await (const chunk of streamResult.stream) {
								if (signal?.aborted) return;
								resetInactivityTimer();

								const candidateParts = extractValidCandidateParts(chunk);
								if (candidateParts.length > 0) {
									capturedModelParts.push(...candidateParts);
								}

								const chunkText = extractChunkText(chunk);
								if (chunkText) {
									yieldedText = true;
									turnYieldedText = true;
									yield { type: "token", text: chunkText, model: modelName };
								}

								const calls = extractChunkFunctionCalls(chunk);
								if (calls.length > 0) {
									pendingCalls.push(...calls);
								}
							}

							if (pendingCalls.length > 0 && iteration < maxIterations) {
								const functionResponses = [];
								for (const call of pendingCalls) {
									const toolResult = await executeTool(call.name, call.args, {
										sessionId,
									});
									const event = {
										type: "tool",
										tool: call.name,
										args: call.args,
										message: formatToolMessage(call.name, toolResult),
										result: toolResult,
									};
									yield event;
									functionResponses.push({
										functionResponse: {
											name: call.name,
											response: toolResult,
										},
									});
								}

								iteration += 1;
								if (canStreamChat) {
									// Guard against @google/generative-ai ChatSession dropping functionCall
									// turns or emitting legacy role: "function" rejected by Gemini 3.x models.
									if (streamResult?.response) {
										try {
											await streamResult.response;
										} catch {
											/* handled via capturedModelParts fallback */
										}
									}
									if (typeof chat.getHistory === "function") {
										try {
											await chat.getHistory();
										} catch {
											/* ignore */
										}
									}
									if (
										Array.isArray(chat._history) &&
										!historyEndsWithFunctionCall(chat._history)
									) {
										const fallbackParts =
											capturedModelParts.length > 0
												? capturedModelParts
												: pendingCalls.map((fc) => ({ functionCall: fc }));
										chat._history.push({
											role: "user",
											parts: toContentParts(currentInput),
										});
										chat._history.push({
											role: "model",
											parts: fallbackParts,
										});
									}
									if (canStreamDirect && Array.isArray(chat._history)) {
										const modelTurnParts =
											capturedModelParts.length > 0
												? capturedModelParts
												: pendingCalls.map((fc) => ({ functionCall: fc }));
										const baseHistory =
											explicitContents || [...chat._history];
										if (explicitContents && !historyEndsWithFunctionCall(baseHistory)) {
											baseHistory.push({
												role: "model",
												parts: modelTurnParts,
											});
										}
										explicitContents = [
											...baseHistory,
											{ role: "user", parts: functionResponses },
										];
									}
									currentInput = functionResponses;
									continue;
								}
								break;
							}

							if (turnYieldedText || yieldedText) {
								return;
							}
							break;
						}

						if (yieldedText) return;
					} finally {
						if (inactivityTimer) clearTimeout(inactivityTimer);
						clearTimeout(totalTimer);
						if (signal) signal.removeEventListener("abort", onParentAbort);
					}
				}
			} catch (err) {
				if (signal?.aborted) return;
				lastError = err;
				console.error(`Gemini stream failed on ${modelName}:`, err.message);
			}
		}

		// Do not retry non-streaming runAgentLoop when generateContentStream already failed on all models
		if (hasStreamMethod && lastError) {
			throw lastError;
		}

		// Fallback to agent loop if generateContentStream is not directly implemented
		const toolEvents = [];
		const result = await this.runAgentLoop({
			prompt,
			sessionId,
			maxIterations,
			executeTool,
			onToolCall: (event) => toolEvents.push(event),
		});

		// Yield tool execution events first
		for (const event of toolEvents) {
			if (signal?.aborted) return;
			yield {
				type: "tool",
				tool: event.tool,
				message: event.message,
				result: event.result,
			};
		}

		// Chunked delivery for UI/UX pacing
		const chunks = result.text.match(/.{1,60}(\s|$)/g) || [result.text];
		for (const chunk of chunks) {
			if (signal?.aborted) return;
			yield { type: "chunk", text: chunk, model: result.model };
		}
	}
}

class DemoProvider {
	async runAgentLoop({ prompt, sessionId, executeTool, onToolCall, metadata = {} }) {
		if (Array.isArray(metadata.preExecutedTools) && metadata.preExecutedTools.length > 0) {
			return {
				text: createSynthesizedDemoResponse(metadata, metadata.preExecutedTools),
				model: "demo",
				tools: [],
			};
		}

		const message = String(metadata.message || prompt || "").trim();
		const toolCall = detectToolIntent(message);
		const toolHistory = [];

		if (toolCall && executeTool) {
			const toolResult = await executeTool(toolCall.name, toolCall.args, {
				sessionId,
			});
			const toolEvent = {
				tool: toolCall.name,
				args: toolCall.args,
				result: toolResult,
				message: formatToolMessage(toolCall.name, toolResult),
			};
			toolHistory.push(toolEvent);
			if (onToolCall) {
				onToolCall(toolEvent);
			}
		}

		const responseText = createSynthesizedDemoResponse(metadata, toolHistory);

		return {
			text: responseText,
			model: "demo",
			tools: toolHistory,
		};
	}

	async *streamAgentLoop({ prompt, sessionId, executeTool, metadata = {}, signal }) {
		const toolEvents = [];
		const result = await this.runAgentLoop({
			prompt,
			sessionId,
			executeTool,
			onToolCall: (event) => toolEvents.push(event),
			metadata,
		});

		for (const event of toolEvents) {
			if (signal?.aborted) return;
			yield {
				type: "tool",
				tool: event.tool,
				message: event.message,
				result: event.result,
			};
		}

		// Chunked delivery for UI/UX pacing
		const chunks = result.text.match(/.{1,60}(\s|$)/g) || [result.text];
		for (const chunk of chunks) {
			if (signal?.aborted) return;
			yield { type: "chunk", text: chunk, model: "demo" };
		}
	}
}

function detectToolIntent(message) {
	const text = String(message || "").trim();
	const lower = text.toLowerCase();

	// 0. Task Completion / Status Update
	const completeMatch = text.match(
		/\b(?:mark|complete|finish)\s+(?:task\s+)?["']?(.+?)["']?(?:\s+as\s+(done|completed|in[- ]progress|todo|high priority))?\s*$/i,
	);
	if (
		completeMatch &&
		/\b(mark|complete|finish)\b/i.test(lower) &&
		(/\btask\b/i.test(lower) || /\bas\s+(done|completed|in[- ]progress|todo)\b/i.test(lower) || /^complete\s+/i.test(lower))
	) {
		const rawTarget = completeMatch[1]
			.replace(/\s+(?:as\s+)?(?:done|completed)$/i, "")
			.trim();
		const targetStatus =
			completeMatch[2] && /progress/i.test(completeMatch[2])
				? "in-progress"
				: completeMatch[2] && /todo/i.test(completeMatch[2])
					? "todo"
					: "done";
		if (rawTarget) {
			return {
				name: "updateTask",
				args: {
					titleMatch: rawTarget,
					status: targetStatus,
				},
			};
		}
	}

	// 1. Task Creation
	if (
		/\b(add (?:a |an )?(?:high |medium |low )?(?:priority )?task|create (?:a |an )?(?:high |medium |low )?(?:priority )?task|new task|add to-do|add todo|add a to-do|create a to-do|put ['"].*?['"] on my task list)\b/i.test(
			lower,
		) ||
		/\b(add|create)\b.*\btask\b/i.test(lower) ||
		lower.startsWith("put ")
	) {
		let title = text
			.replace(
				/^.*?\b(add|create)\s+(?:a\s+|an\s+)?(?:high\s+|medium\s+|low\s+)?(?:priority\s+)?(?:task|to-do|todo)(?:\s+to|\s*:)?/i,
				"",
			)
			.replace(
				/\b(on my task list|on my to-do list|with high priority|with medium priority|with low priority)\b/gi,
				"",
			)
			.replace(/\b(tomorrow|today|this week)\b/gi, "")
			.replace(/^[\s:'"]+|[\s:'"]+$/g, "")
			.trim();

		if (!title) title = "New task item";

		let priority = "medium";
		if (/\b(high priority|urgent|important|asap)\b/i.test(lower)) priority = "high";
		else if (/\b(low priority|minor)\b/i.test(lower)) priority = "low";

		let due = "today";
		if (/\btomorrow\b/i.test(lower)) due = "tomorrow";
		else if (/\b(this week|next week)\b/i.test(lower)) due = "this week";

		return {
			name: "createTask",
			args: { title, priority, due },
		};
	}

	// 2. Reminder Creation
	if (
		/\b(remind me|set a reminder|add reminder|don't let me forget|dont let me forget)\b/i.test(
			lower,
		)
	) {
		let title = text
			.replace(
				/^.*?\b(remind me|set a reminder|add reminder|don't let me forget|dont let me forget)\s*(?:tomorrow|today)?\s*(?:at [^,\s]+)?\s*(?:to|for|about|:)?\s*/i,
				"",
			)
			.replace(/^(tomorrow|today|at|on)\s+/i, "")
			.replace(/[.!?]+$/, "")
			.trim();

		if (!title) title = "Scheduled reminder";

		let when = "today 18:00";
		const timeMatch = text.match(
			/\b(at \d{1,2}(?::\d{2})?\s*(?:am|pm)?|\d{1,2}\s*(?:am|pm))\b/i,
		);
		if (timeMatch) {
			when = (lower.includes("tomorrow") ? "tomorrow " : "today ") + timeMatch[1];
		} else if (lower.includes("tomorrow")) {
			when = "tomorrow 09:00";
		}

		return {
			name: "addReminder",
			args: { title, when },
		};
	}

	// 3. Daily Plan Creation
	if (
		/\b(plan my day|plan my schedule|create a daily plan|build a schedule|schedule my day|schedule my afternoon|daily schedule|give me a schedule|schedule|ask for a schedule)\b/i.test(
			lower,
		)
	) {
		return {
			name: "createDailyPlan",
			args: { prompt: text },
		};
	}

	// 4. Project Search
	if (
		/\b(search the codebase|search codebase|search project|find references|search in our repository|search the repo)\b/i.test(
			lower,
		)
	) {
		const query =
			text
				.replace(
					/^.*?\b(search the codebase for|search codebase for|search project for|find references to|search in our repository for|search the repo for)\b/i,
					"",
				)
				.replace(/^[\s:'"]+|[\s:'"]+$/g, "")
				.trim() || text;

		return {
			name: "searchProject",
			args: { query },
		};
	}

	// 5. Document Query (RAG)
	if (
		/\b(query documents|search our knowledge base|search knowledge base|find any documents|search documents|search notes)\b/i.test(
			lower,
		)
	) {
		const query =
			text
				.replace(
					/^.*?\b(query documents for|search our knowledge base for|find any documents about|search documents for|search notes for)\b/i,
					"",
				)
				.replace(/^[\s:'"]+|[\s:'"]+$/g, "")
				.trim() || text;

		return {
			name: "queryDocuments",
			args: { query },
		};
	}

	return null;
}

const COMPARISON_TABLE_MARKDOWN =
	"| Approach | Strengths | Common Use Cases |\n| :--- | :--- | :--- |\n| REST API | Simple HTTP caching, predictable resource URLs | Public APIs, CRUD services |\n| GraphQL | Flexible client-driven queries, single endpoint | Complex UI data graphs |\n| gRPC | Compact binary payloads, strict protobuf contracts | Low-latency microservice calls |";

function createSynthesizedDemoResponse(metadata = {}, tools = []) {
	const mode = metadata.mode || "assistant";
	const tool = tools[0];
	const webSearch = metadata.webSearch;
	const wantsComparisonTable = /\b(compare|comparison|vs\.?|markdown table|table)\b/i.test(
		String(metadata.message || ""),
	);

	if (webSearch) {
		const citations = webSearch.citations || [];
		if (citations.length === 0) {
			return `### Web Search Limitation\n\nI attempted to search the web for **"${metadata.message || "your query"}"**, but ${webSearch.limitation || "no verified web sources were returned."}\n\nPlease refine your query or check your configured search provider credentials before retrying.`;
		}

		const findings = citations
			.map(
				(c) =>
					`- **${c.title}** (${c.domain}${c.publishedAt ? `, ${c.publishedAt}` : ""}) [${c.index}]: ${c.snippet || String(c.extractedText || "").slice(0, 220)}`,
			)
			.join("\n");

		const sourceNote = webSearch.isDemo
			? `\n> *Note: Running with the offline demo search corpus (` +
			`${webSearch.provider}). Configure \`TAVILY_API_KEY\`, \`BRAVE_SEARCH_API_KEY\`, or \`GOOGLE_SEARCH_API_KEY\` for live web results.*`
			: "";

		const tableSection = wantsComparisonTable ? `${COMPARISON_TABLE_MARKDOWN}\n\n` : "";

		return `### Web-Grounded Summary\n\nBased on **${citations.length} retrieved source${citations.length === 1 ? "" : "s"}**, here are the key findings for **"${metadata.message || "your question"}"**:\n\n${tableSection}${findings}\n\n**Synthesis:** The consulted sources highlight the primary developments, documentation, and current context above [1]${citations.length > 1 ? ` [2]` : ""}. Inspect the citation cards below to verify the original references.${sourceNote}`;
	}

	if (tool) {
		if (tool.tool === "createTask") {
			return `I have added the task **"${tool.args.title}"** to your workspace with **${tool.args.priority || "medium"} priority** (due: ${tool.args.due || "today"}). It is now tracked in your priority board.`;
		}
		if (tool.tool === "updateTask") {
			if (tool.result?.success && tool.result?.result) {
				const updated = tool.result.result;
				return `Updated task **"${updated.title}"** -> status **${updated.status}**, priority **${updated.priority}**. Your productivity metrics have been synchronized.`;
			}
			return `I couldn't find a task matching **"${tool.args.titleMatch || tool.args.taskId}"** in your current workspace.`;
		}
		if (tool.tool === "addReminder") {
			return `I've scheduled a reminder for you: **"${tool.args.title}"** set for **${tool.args.when || "today 18:00"}**. I will notify you when it is time.`;
		}
		if (tool.tool === "createDailyPlan") {
			return `I have drafted a structured plan based on your request:\n\n${tool.result?.result?.summary || "Focus blocks structured around your goals."}`;
		}
		if (tool.tool === "searchProject") {
			return `I searched the project workspace for **"${tool.args.query}"** and found ${tool.result?.result?.length || 0} relevant locations.`;
		}
		if (tool.tool === "queryDocuments") {
			return `I searched your knowledge base for **"${tool.args.query}"** and retrieved ${tool.result?.result?.length || 0} relevant document sections.`;
		}
	}

	const ctx = metadata.context || {};
	const profile = ctx.profile || {};
	const tasks = ctx.tasks || [];
	const firstName = profile.name ? profile.name.split(" ")[0] : "";

	const now = new Date();
	const dayName = new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(now);

	if (mode === "knowledge" && ctx.ragDocs?.length > 0) {
		const docLines = ctx.ragDocs
			.map(
				(d, idx) =>
					`- **[Doc ${idx + 1}: ${d.metadata?.title || d.metadata?.filename || "Note"}]** (relevance ${Math.round((d.score || 0) * 100)}%): ${String(d.content || "").slice(0, 220)}`,
			)
			.join("\n");
		return `### Document-Grounded Answer\n\nI retrieved **${ctx.ragDocs.length}** relevant section(s) from your isolated Knowledge Base:\n\n${docLines}\n\nLet me know if you want to explore a specific section further.`;
	}

	const taskListText = tasks.length
		? tasks.map((t, i) => `${i + 1}. **${t.title}** (${t.priority || "medium"})`).join("\n")
		: "You do not have any tasks yet. Ask me to create one anytime if needed.";

	if (wantsComparisonTable) {
		return `### Technical Comparison\n\n${COMPARISON_TABLE_MARKDOWN}\n\nLet me know if you want to explore trade-offs for a specific architecture.`;
	}

	const userQuestion = String(metadata.message || "").trim();
	const isPureGreeting =
		/^(hi|hello|hey|good morning|good afternoon|good evening|greetings)[!.?\s]*$/i.test(
			userQuestion,
		);
	const assistantOfflineReply = isPureGreeting
		? `${firstName ? `Hello ${firstName}! ` : "Hello! "}What question or topic would you like to explore today?`
		: `Live AI generation is currently unavailable in offline demo mode for your question: **"${userQuestion || "your request"}"**.\n\nConfigure a valid \`GEMINI_API_KEY\` (or enable **Web Search** / upload documents in **Knowledge**) to receive real-time generated answers.`;

	// Standard responses by mode (strictly grounded; never returns welcome brochure for questions)
	const responses = {
		assistant: assistantOfflineReply,
		research: `### Research Assistant Ready\n\nEnable **Web Search** or use the **Research** view to query live web sources and compile a cited report on your topic.`,
		briefing: tasks.length
			? `Here is a summary of your current tasks for ${dayName}:\n\n${taskListText}`
			: `No preset briefing data is loaded. Add notes, documents, or tasks — or ask any real-time question with **Web Search** enabled!`,
		planner: tasks.length
			? `Here are the tasks currently in your workspace:\n\n${taskListText}\n\nTell me how you would like to organize them.`
			: `You have no scheduled tasks yet. Share what you want to work on and I can help structure a plan.`,
		tasks: `### Your Tasks\n\n${taskListText}`,
		email: `No email inbox is connected. Paste an email draft or message below if you would like help summarizing or writing a reply.`,
		summary: tasks.length
			? `### Summary (${dayName})\n\n${taskListText}`
			: `No workspace activity recorded yet for this session. Start chatting, researching, or indexing documents anytime.`,
		knowledge: `### Knowledge Base Retrieval\n\nI checked your indexed notes and uploaded documents. Upload PDF, DOCX, TXT, or Markdown files in the **Knowledge** workspace so I can cite your materials directly.`,
		code: `### Code Assistant\n\nTo inspect or debug code effectively:\n1. **Check invariants & input validation** (schemas at API boundaries)\n2. **Verify async error & timeout paths** (` + "`AbortController`" + ` and explicit status checks)\n3. **Enforce access control & safe parsing**\n\nShare a code snippet or enable **Codebase** context for targeted review.`,
	};

	return responses[mode] || responses.assistant;
}

module.exports = {
	DemoProvider,
	GeminiProvider,
	detectToolIntent,
};
