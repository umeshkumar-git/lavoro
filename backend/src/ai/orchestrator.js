const { buildAssistantContext } = require("./context");
const { buildPrompt, buildStructuredPrompt } = require("./prompts");
const { executeTool } = require("./tools");
const { routeIntent } = require("./agents/intentRouter");
const { synthesizeResponse } = require("./agents/responseSynthesizer");
const { appendMessage } = require("../data/store");
const { queryDocuments, formatDocumentCitations } = require("../services/ragService");
const {
	searchService,
	generateSearchQueries,
} = require("../services/searchService");
const { researchAgentService } = require("../services/researchAgentService");

const MAX_MESSAGE_LENGTH = 24_000;
const MAX_ATTACHMENTS = 4;

function mergeToolCitations(existing = [], tools = []) {
	const merged = Array.isArray(existing) ? [...existing] : [];
	const seen = new Set(merged.map((c) => c?.url).filter(Boolean));

	for (const item of tools || []) {
		const toolName = item?.tool || item?.name;
		if (toolName !== "searchWeb") continue;
		const toolCitations = item?.result?.result;
		if (!Array.isArray(toolCitations)) continue;
		for (const c of toolCitations) {
			if (!c?.url || seen.has(c.url)) continue;
			seen.add(c.url);
			merged.push({
				...c,
				index: merged.length + 1,
			});
		}
	}
	return merged.map((c, idx) => ({ ...c, index: idx + 1 }));
}

function canUseFallbackProvider(fallbackProvider, primaryConfigured) {
	if (!fallbackProvider) return false;
	if (process.env.NODE_ENV === "production") return false;
	if (primaryConfigured && process.env.ALLOW_DEMO_FALLBACK !== "true") {
		return fallbackProvider.constructor?.name !== "DemoProvider";
	}
	return true;
}

class AIOrchestrator {
	constructor({ primaryProvider, fallbackProvider, getProjectStructure } = {}) {
		const { DemoProvider } = require("./providers");
		this.primaryProvider = primaryProvider;
		this.fallbackProvider = fallbackProvider || new DemoProvider();
		this.getProjectStructure = getProjectStructure || (async () => ({}));
	}

	async generate(request) {
		const prepared = await this.prepare(request, { performWebSearch: true });
		const startedAt = Date.now();

		if (prepared.mode === "research") {
			const report = await researchAgentService.runResearch({
				objective: prepared.message,
				sessionId: prepared.sessionId,
				userId: request.userId || null,
				conversationId: prepared.conversationId,
			});
			prepared.metadata.webSearch = {
				queries: report.queries,
				citations: report.sources,
			};
			this.recordExchange(prepared, report.reportMarkdown, []);
			return {
				success: true,
				message: report.reportMarkdown,
				tools: [],
				citations: report.sources || [],
				searchQueries: report.queries || [],
				researchReportId: report.id,
				mode: prepared.mode,
				model: "research-agent",
				latencyMs: Date.now() - startedAt,
			};
		}

		const primaryConfigured = Boolean(this.primaryProvider?.isConfigured?.());
		let result;
		let primaryError = null;
		if (primaryConfigured) {
			try {
				result = await this.primaryProvider.runAgentLoop({
					prompt: prepared.prompt,
					structuredPrompt: prepared.structuredPrompt,
					sessionId: prepared.sessionId,
					maxIterations: 4,
					executeTool: (name, args, ctx) =>
						executeTool(name, args, {
							...ctx,
							userId: request.userId || null,
							projectRoot: prepared.projectRoot,
						}),
					metadata: prepared.metadata,
				});
			} catch (error) {
				primaryError = error;
				console.error("Primary agent loop failed:", error.message);
			}
		}

		if (
			(!result || !String(result.text || "").trim()) &&
			canUseFallbackProvider(this.fallbackProvider, primaryConfigured)
		) {
			result = await this.fallbackProvider.runAgentLoop({
				prompt: prepared.prompt,
				sessionId: prepared.sessionId,
				executeTool: (name, args, ctx) =>
					executeTool(name, args, {
						...ctx,
						userId: request.userId || null,
						projectRoot: prepared.projectRoot,
					}),
				metadata: {
					...prepared.metadata,
					preExecutedTools: result?.tools || [],
				},
			});
		}

		if (!result || (!String(result.text || "").trim() && !(result.tools || []).length)) {
			const msg = primaryError?.message
				? `All AI providers failed: ${primaryError.message}`
				: process.env.NODE_ENV === "production" && !primaryConfigured
					? "AI service is not configured in production."
					: "All AI providers failed to generate a response. Please retry shortly.";
			throw Object.assign(new Error(msg), { statusCode: 503 });
		}

		const finalCitations = mergeToolCitations(
			prepared.metadata.webSearch?.citations,
			result.tools,
		);
		const failedSearchTool = (result.tools || []).find(
			(item) => (item?.tool || item?.name) === "searchWeb" && item?.result?.success === false,
		);
		if (finalCitations.length > 0) {
			prepared.metadata.webSearch = {
				queries: prepared.metadata.webSearch?.queries || [],
				citations: finalCitations,
			};
		} else if (!prepared.metadata.webSearch && failedSearchTool) {
			prepared.metadata.webSearch = {
				queries: failedSearchTool.args?.query ? [failedSearchTool.args.query] : [],
				citations: [],
				limitation:
					failedSearchTool.result?.error ||
					failedSearchTool.result?.message ||
					"Live web search is temporarily unavailable.",
			};
		}

		this.recordExchange(prepared, result.text, result.tools);

		return synthesizeResponse({
			text: result.text,
			tools: result.tools || [],
			citations: finalCitations,
			agent: prepared.agentRoute?.agent || "assistant",
			mode: prepared.mode,
			model: result.model,
			latencyMs: Date.now() - startedAt,
			extra: {
				searchQueries: prepared.metadata.webSearch?.queries || [],
				documentCitations: prepared.metadata.documentCitations || [],
			},
		});
	}

	async *stream(request) {
		const prepared = await this.prepare(request, { performWebSearch: false });
		const startedAt = Date.now();
		let fullText = "";
		let model = "demo";
		let streamedText = false;
		const executedTools = [];
		const signal = request.signal;

		if (prepared.mode === "research" && !signal?.aborted) {
			const progressEvents = [];
			const report = await researchAgentService.runResearch({
				objective: prepared.message,
				sessionId: prepared.sessionId,
				userId: request.userId || null,
				conversationId: prepared.conversationId,
				onProgress: (evt) => progressEvents.push(evt),
			});

			yield {
				type: "search",
				stage: report.sources.length > 0 ? "sources" : "error",
				isError: report.sources.length === 0,
				message:
					report.sources.length > 0
						? `Deep research completed (${report.sources.length} sources across ${report.iterationsExecuted} queries)`
						: "Live web search is unavailable to verify sources for deep research.",
				queries: report.queries,
				sources: report.sources,
				sourcesCount: report.sources.length,
			};

			prepared.metadata.webSearch = {
				queries: report.queries,
				citations: report.sources,
			};

			const chunks = report.reportMarkdown.match(/.{1,120}(\s|$)/gs) || [report.reportMarkdown];
			for (const chunk of chunks) {
				if (signal?.aborted) return;
				yield { type: "chunk", text: chunk, model: "research-agent" };
			}

			this.recordExchange(prepared, report.reportMarkdown, []);
			yield {
				type: "done",
				mode: prepared.mode,
				model: "research-agent",
				tools: [],
				citations: report.sources || [],
				searchQueries: report.queries || [],
				researchReportId: report.id,
				latencyMs: Date.now() - startedAt,
			};
			return;
		}

		if (prepared.webSearchDecision?.needsSearch && !signal?.aborted) {
			const queries = generateSearchQueries(prepared.message);
			yield {
				type: "search",
				stage: "searching",
				message: "Searching the web...",
				queries,
				sourcesCount: 0,
			};

			const searchResult = await searchService.executeWebSearch(prepared.message, {
				queries,
				webSearch: request.webSearch,
				fetchContent: true,
			});

			prepared.context.webSearch = searchResult;
			prepared.metadata.webSearch = searchResult;
			prepared.prompt = buildPrompt({ message: prepared.message, context: prepared.context });
			prepared.structuredPrompt = buildStructuredPrompt({
				message: prepared.message,
				context: prepared.context,
			});

			const searchFailed = !searchResult.success && searchResult.citations.length === 0;
			yield {
				type: "search",
				stage: searchFailed ? "error" : "sources",
				isError: searchFailed,
				message: searchResult.citations.length
					? `Consulted ${searchResult.citations.length} source${searchResult.citations.length === 1 ? "" : "s"}`
					: searchResult.limitation || "No verified web sources found.",
				queries: searchResult.queries,
				sources: searchResult.citations,
				sourcesCount: searchResult.citations.length,
				provider: searchResult.provider,
				isDemo: searchResult.isDemo,
			};
		}

		const primaryConfigured = Boolean(this.primaryProvider?.isConfigured?.());
		let primaryError = null;
		if (primaryConfigured) {
			try {
				for await (const event of this.primaryProvider.streamAgentLoop({
					prompt: prepared.prompt,
					structuredPrompt: prepared.structuredPrompt,
					sessionId: prepared.sessionId,
					maxIterations: 4,
					executeTool: (name, args, ctx) =>
						executeTool(name, args, {
							...ctx,
							userId: request.userId || null,
							projectRoot: prepared.projectRoot,
						}),
					signal,
				})) {
					if (signal?.aborted) return;
					if (event.type === "tool") {
						executedTools.push(event);
						yield event;
						if (event.tool === "searchWeb") {
							if (event.result?.success && Array.isArray(event.result?.result)) {
								const mergedCitations = mergeToolCitations(
									prepared.metadata.webSearch?.citations,
									[event],
								);
								prepared.metadata.webSearch = {
									queries: Array.from(
										new Set([
											...(prepared.metadata.webSearch?.queries || []),
											...(event.args?.query ? [event.args.query] : []),
										]),
									),
									citations: mergedCitations,
								};
								yield {
									type: "search",
									stage: "sources",
									isError: false,
									message: event.message || `Consulted ${mergedCitations.length} sources`,
									queries: prepared.metadata.webSearch.queries,
									sources: mergedCitations,
									sourcesCount: mergedCitations.length,
									provider: event.result?.provider || "live",
									isDemo: Boolean(event.result?.isDemo),
								};
							} else if (event.result?.success === false) {
								const cleanLimitation =
									event.result?.error ||
									event.result?.message ||
									"Live web search is temporarily unavailable.";
								if (!prepared.metadata.webSearch?.citations?.length) {
									prepared.metadata.webSearch = {
										queries: Array.from(
											new Set([
												...(prepared.metadata.webSearch?.queries || []),
												...(event.args?.query ? [event.args.query] : []),
											]),
										),
										citations: [],
										limitation: cleanLimitation,
									};
								}
								yield {
									type: "search",
									stage: "error",
									isError: true,
									message: cleanLimitation,
									queries: event.args?.query ? [event.args.query] : [],
									sources: [],
									sourcesCount: 0,
								};
							}
						}
					} else if (event.type === "chunk" || event.type === "token") {
						streamedText = true;
						model = event.model;
						fullText += event.text;
						yield event;
					}
				}
			} catch (error) {
				if (signal?.aborted) return;
				primaryError = error;
				console.error("Primary streamAgentLoop failed:", error.message);
			}
		}

		if (
			(!streamedText || !fullText.trim()) &&
			!signal?.aborted &&
			canUseFallbackProvider(this.fallbackProvider, primaryConfigured)
		) {
			for await (const event of this.fallbackProvider.streamAgentLoop({
				prompt: prepared.prompt,
				sessionId: prepared.sessionId,
				executeTool: (name, args, ctx) =>
					executeTool(name, args, {
						...ctx,
						userId: request.userId || null,
						projectRoot: prepared.projectRoot,
					}),
				metadata: {
					...prepared.metadata,
					preExecutedTools: executedTools,
				},
				signal,
			})) {
				if (signal?.aborted) return;
				if (event.type === "tool") {
					executedTools.push(event);
					yield event;
				} else if (event.type === "chunk" || event.type === "token") {
					model = event.model;
					fullText += event.text;
					yield event;
				}
			}
		}

		if (signal?.aborted) return;

		if (primaryError && streamedText && fullText.trim()) {
			throw Object.assign(
				new Error(primaryError.message || "Primary stream interrupted before completion."),
				{ statusCode: primaryError.statusCode || 503 },
			);
		}

		if (!fullText.trim()) {
			const msg = primaryError?.message
				? `All AI providers failed: ${primaryError.message}`
				: process.env.NODE_ENV === "production" && !primaryConfigured
					? "AI service is not configured in production."
					: "All AI providers failed to generate a response. Please retry shortly.";
			throw Object.assign(new Error(msg), { statusCode: 503 });
		}

		this.recordExchange(prepared, fullText, executedTools);

		yield {
			type: "done",
			agent: prepared.agentRoute?.agent || "assistant",
			mode: prepared.mode,
			model,
			tools: executedTools,
			citations: prepared.metadata.webSearch?.citations || [],
			documentCitations: prepared.metadata.documentCitations || [],
			searchQueries: prepared.metadata.webSearch?.queries || [],
			latencyMs: Date.now() - startedAt,
		};
	}

	async prepare(request, options = {}) {
		const message = validateMessage(request.message);
		const attachments = validateAttachments(request.attachments);
		const agentRoute = routeIntent({
			message,
			requestedMode: request.mode,
			webSearch: request.webSearch,
			includeProject: Boolean(request.includeProject),
		});
		const mode = agentRoute.mode;
		const projectStructure = request.includeProject
			? await this.getProjectStructure()
			: null;

		const webSearchDecision = agentRoute.webSearchDecision;

		let webSearch = null;
		if (webSearchDecision.needsSearch && options.performWebSearch && mode !== "research") {
			webSearch = await searchService.executeWebSearch(message, {
				webSearch: request.webSearch,
				fetchContent: true,
			});
		}

		let ragDocs = [];
		let documentCitations = [];
		if (agentRoute.agent === "knowledge" || mode === "knowledge") {
			ragDocs = await queryDocuments(message, 4, {
				sessionId: request.sessionId,
				userId: request.userId || null,
			});
			documentCitations = formatDocumentCitations(ragDocs);
		}

		const context = buildAssistantContext({
			sessionId: request.sessionId,
			userId: request.userId || null,
			conversationId: request.conversationId || null,
			mode,
			projectStructure,
			attachments,
			dailyAssistantContext: validateDailyAssistantContext(
				request.assistantContext,
			),
			webSearch,
			ragDocs,
		});

		return {
			sessionId: request.sessionId,
			conversationId: request.conversationId || null,
			message,
			mode,
			agentRoute,
			projectRoot: process.cwd(),
			context,
			webSearchDecision,
			prompt: buildPrompt({ message, context }),
			structuredPrompt: buildStructuredPrompt({ message, context }),
			metadata: {
				mode,
				agent: agentRoute.agent,
				message,
				sessionId: request.sessionId,
				conversationId: request.conversationId || null,
				context,
				webSearch,
				documentCitations,
			},
		};
	}

	recordExchange(prepared, assistantText, tools = []) {
		appendMessage(prepared.sessionId, {
			role: "user",
			content: prepared.message,
			mode: prepared.mode,
			conversationId: prepared.conversationId || null,
		});
		appendMessage(prepared.sessionId, {
			role: "assistant",
			content: assistantText,
			mode: prepared.mode,
			conversationId: prepared.conversationId || null,
			tools,
			citations: prepared.metadata.webSearch?.citations || [],
		});
	}
}

function validateMessage(message) {
	const value = String(message || "").trim();
	if (!value) {
		const error = new Error("Please send a non-empty message.");
		error.statusCode = 400;
		throw error;
	}

	if (value.length > MAX_MESSAGE_LENGTH) {
		const error = new Error("Message is too long for a single request.");
		error.statusCode = 413;
		throw error;
	}

	return value;
}

function validateAttachments(attachments) {
	if (!attachments) return [];
	if (!Array.isArray(attachments)) {
		const error = new Error("Attachments must be an array.");
		error.statusCode = 400;
		throw error;
	}

	return attachments.slice(0, MAX_ATTACHMENTS).map((attachment) => ({
		name: String(attachment.name || "attachment").slice(0, 120),
		language: String(attachment.language || "text").slice(0, 40),
		content: String(attachment.content || "").slice(0, 12_000),
	}));
}

function validateDailyAssistantContext(context) {
	if (!context || typeof context !== "object" || Array.isArray(context)) {
		return null;
	}

	return {
		weather: String(context.weather || "").slice(0, 500),
		calendarEvents: sanitizeList(context.calendarEvents, 8),
		importantEmails: sanitizeList(context.importantEmails, 8),
		tasks: sanitizeList(context.tasks, 12),
		reminders: sanitizeList(context.reminders, 8),
	};
}

function sanitizeList(items, limit) {
	if (!Array.isArray(items)) return [];

	return items.slice(0, limit).map((item) => {
		if (!item || typeof item !== "object") {
			return String(item || "").slice(0, 300);
		}

		return Object.fromEntries(
			Object.entries(item)
				.slice(0, 12)
				.map(([key, value]) => [
					String(key).slice(0, 80),
					typeof value === "boolean"
						? value
						: String(value ?? "").slice(0, 500),
				]),
		);
	});
}

module.exports = {
	AIOrchestrator,
	validateMessage,
};
