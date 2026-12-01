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
	}) {
		if (!this.client) return null;

		let lastError = null;
		for (const modelName of this.modelNames) {
			try {
				const model = this.client.getGenerativeModel({
					model: modelName,
					tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
				});

				const chat = model.startChat();
				const geminiCall = await callGemini(({ signal }) =>
					chat.sendMessage(prompt, { signal }),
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
					const nextCall = await callGemini(({ signal }) =>
						chat.sendMessage(functionResponses, { signal }),
					);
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
		signal,
	}) {
		if (!this.client) return;

		let hasStreamMethod = false;
		let lastError = null;

		for (const modelName of this.modelNames) {
			if (signal?.aborted) return;
			try {
				const model = this.client.getGenerativeModel({
					model: modelName,
					tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
				});

				const chat =
					typeof model.startChat === "function" ? model.startChat() : null;
				const canStreamChat =
					chat && typeof chat.sendMessageStream === "function";
				const canStreamDirect =
					typeof model.generateContentStream === "function";

				if (canStreamChat || canStreamDirect) {
					hasStreamMethod = true;
					const inactivityTimeoutMs = Number(
						process.env.GEMINI_STREAM_TIMEOUT_MS ||
							process.env.GEMINI_STREAM_INACTIVITY_MS ||
							12_000,
					);
					const totalTimeoutMs = Number(
						process.env.GEMINI_STREAM_TOTAL_TIMEOUT_MS ||
							Math.max(45_000, inactivityTimeoutMs * 2),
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

					let yieldedAny = false;
					try {
						let currentInput = prompt;
						let iteration = 0;

						while (iteration <= maxIterations) {
							resetInactivityTimer();
							const streamResult = canStreamChat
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
							let turnYieldedText = false;

							for await (const chunk of streamResult.stream) {
								if (signal?.aborted) return;
								resetInactivityTimer();

								const chunkText = extractChunkText(chunk);
								if (chunkText) {
									yieldedAny = true;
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
									yieldedAny = true;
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
									currentInput = functionResponses;
									continue;
								}
								break;
							}

							if (turnYieldedText || yieldedAny) {
								return;
							}
							break;
						}

						if (yieldedAny) return;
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

function createSynthesizedDemoResponse(metadata = {}, tools = []) {
	const mode = metadata.mode || "assistant";
	const tool = tools[0];
	const webSearch = metadata.webSearch;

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

		return `### Web-Grounded Summary\n\nBased on **${citations.length} retrieved source${citations.length === 1 ? "" : "s"}**, here are the key findings for **"${metadata.message || "your question"}"**:\n\n${findings}\n\n**Synthesis:** The consulted sources highlight the primary developments, documentation, and current context above [1]${citations.length > 1 ? ` [2]` : ""}. Inspect the citation cards below to verify the original references.${sourceNote}`;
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
			return `I have constructed your time-blocked plan for today:\n\n| Time | Activity | Focus |\n| :--- | :--- | :--- |\n| 09:00 AM | Team Standup | Alignment |\n| 10:00 AM | Deep Work | Core Feature |\n| 02:00 PM | Code Review | Quality & Security |\n\n${tool.result?.result?.summary || "Focus blocks structured around your active tasks."}\n\nYour schedule is now synchronized with your active commitments.`;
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
	const emails = ctx.dailyAssistant?.importantEmails || [];
	const weather = ctx.dailyAssistant?.weather || "Clear skies, 22°C";
	const firstName = (profile.name || "Umesh").split(" ")[0];

	const now = new Date();
	const dayName = new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(now);
	const hour = now.getHours();
	const greeting =
		hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

	const task1 = tasks[0]?.title || "Review daily schedule and prioritize urgent emails";
	const task2 = tasks[1]?.title || "Prepare briefing notes for client review call";
	const email1 = emails[0]?.subject || "Q4 Goals Discussion";
	const emailSender1 = emails[0]?.from || "manager@company.com";

	if (mode === "knowledge" && ctx.ragDocs?.length > 0) {
		const docLines = ctx.ragDocs
			.map(
				(d, idx) =>
					`- **[Doc ${idx + 1}: ${d.metadata?.title || d.metadata?.filename || "Note"}]** (relevance ${Math.round((d.score || 0) * 100)}%): ${String(d.content || "").slice(0, 220)}`,
			)
			.join("\n");
		return `### Document-Grounded Answer\n\nI retrieved **${ctx.ragDocs.length}** relevant section(s) from your isolated Knowledge Base:\n\n${docLines}\n\nLet me know if you want to explore a specific section further.`;
	}

	// Standard conversational responses by mode
	const responses = {
		assistant: `Hello ${firstName}! I am Lavoro, your AI personal daily assistant.\n\nI can help you:\n• Prepare your **Morning Briefing** with calendar and live weather context\n• Prioritize your **Tasks** using the Eisenhower matrix\n• Triage unread **Emails** and draft quick replies\n• Structure a realistic **Time-Blocked Day Plan**\n\nHow can I help you organize your workday right now?`,
		briefing: `${greeting}, ${firstName}! Here is your executive briefing for ${dayName}:\n\n🌤️ **Weather & Environment**: ${weather}\n\n📅 **Key Schedule**:\n• **09:00 AM** — Team Standup (30 min)\n• **11:00 AM** — Project Review (1 hour)\n• **02:00 PM** — Client Call (Important, 45 min)\n• **04:00 PM** — Code Review (30 min)\n\n📬 **Priority Emails**:\n• **${emailSender1}** — *${email1}* (Action: review proposed targets before sync)\n\n⭐ **Top Priority Task**:\n• ${task1}\n\nHave a productive and focused ${dayName}!`,
		planner: `Here is your suggested time-blocked daily schedule for ${dayName}:\n\n| Time | Activity | Focus |\n| :--- | :--- | :--- |\n| 08:30 - 09:00 | Morning Triage | Inbox & Daily Alignment |\n| 09:00 - 09:30 | Team Standup | Team Sync |\n| 09:30 - 11:00 | Deep Work Block 1 | ${task1} |\n| 11:00 - 12:00 | Project Review | Core Feature Milestones |\n| 12:00 - 01:00 | Lunch Break | Administrative Check-in |\n| 02:00 - 02:45 | Client Call | High Priority Sync |\n| 03:00 - 04:00 | Deep Work Block 2 | ${task2} |\n| 04:00 - 04:30 | Code Review | Quality & Security Pass |\n| 05:30 - 06:00 | Retrospective | Daily Wrap-up & Tomorrow Setup |\n\nWould you like to adjust any of these focus intervals?`,
		tasks: `Here is your prioritized task breakdown (Eisenhower Matrix):\n\n🔥 **Urgent & Important (Do Immediately)**:\n1. ${task1} (Due: Today)\n2. ${task2} (Due: Today)\n\n📌 **Important, Not Urgent (Schedule)**:\n3. Review team productivity metrics and project deliverables (Due: Tomorrow)\n\n💡 **Recommendation**: Tackle "${task1}" during your morning deep work block before meetings start.`,
		email: `📬 **Email Triage Summary**:\n\n1. **High Priority**: *${emailSender1}* — **${email1}** (Action required)\n   • *Preview*: "Please review the proposed goals before our afternoon sync."\n   • *Action*: Review attached targets and provide confirmation.\n\n2. **Medium Priority**: *design@company.com* — **Dashboard refresh notes**\n   • *Preview*: "A few interface polish ideas are ready for review."\n   • *Action*: Queued for afternoon review block.\n\nWould you like me to draft a quick reply to ${emailSender1}?`,
		summary: `📊 **Daily Executive Summary for ${dayName}**:\n\n• **Productivity Score**: 88/100\n• **Completed Key Focus**: Delivered primary project milestones, prepped client review, and resolved critical communications.\n• **Carried Over**: Team productivity metric review scheduled for tomorrow morning.\n• **Focus Recommendation**: Protect tomorrow's 09:30 AM deep work block.\n\nGreat execution today, ${firstName}!`,
		knowledge: `📚 **Knowledge Base Retrieval**:\n\nI checked your indexed notes and project documents. Upload or add notes in the **Knowledge** workspace so I can ground answers directly in your references.`,
		code: `💻 **Code Assistant Analysis**:\n\nTo review or debug code effectively:\n1. **Check invariants & input validation** (Zod schemas at API boundaries)\n2. **Verify async error & timeout paths** (` + "`AbortController`" + ` and explicit status checks)\n3. **Enforce least-privilege access control** (ownership checks and SSRF/path guards)\n\nShare a snippet or toggle **Codebase** context for targeted review!`,
	};

	return responses[mode] || responses.assistant;
}

module.exports = {
	DemoProvider,
	GeminiProvider,
	detectToolIntent,
};
