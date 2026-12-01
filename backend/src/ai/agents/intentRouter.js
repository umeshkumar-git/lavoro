const { detectMode } = require("../modes");
const { detectToolIntent } = require("../providers");
const { shouldUseWebSearch } = require("../../services/searchService");

const CODE_PATTERNS = [
	/\b(explain|review|refactor|debug|optimize|audit)\s+(this\s+)?(code|function|class|snippet|bug|sql|script|endpoint)\b/i,
	/\b(potential bugs?|syntax error|stack trace|memory leak|race condition)\b/i,
	/\b(search the codebase|search codebase|search project)\b/i,
];

const KNOWLEDGE_PATTERNS = [
	/\b(search (my |our )?(knowledge base|notes|documents)|query documents|from my notes)\b/i,
	/\b(summarize (the )?(uploaded )?(document|pdf|docx|spec|specification|notes))\b/i,
];

/**
 * Classifies incoming user intent and selects the specialist agent route.
 */
function routeIntent({ message, requestedMode = "auto", webSearch, includeProject = false } = {}) {
	const text = String(message || "").trim();
	const mode = detectMode(text, requestedMode);
	const toolIntent = detectToolIntent(text);
	const webSearchDecision =
		toolIntent && webSearch !== true
			? { needsSearch: false, reason: "local-tool-intent" }
			: shouldUseWebSearch(text, { webSearch, mode });

	if (mode === "research" || webSearchDecision.needsSearch) {
		return {
			agent: "research",
			mode,
			toolIntent,
			webSearchDecision,
			reason: mode === "research" ? "deep-research-mode" : webSearchDecision.reason,
		};
	}

	if (
		mode === "knowledge" ||
		toolIntent?.name === "queryDocuments" ||
		KNOWLEDGE_PATTERNS.some((rx) => rx.test(text))
	) {
		return {
			agent: "knowledge",
			mode: requestedMode === "auto" || !requestedMode ? "knowledge" : mode,
			toolIntent,
			webSearchDecision: { needsSearch: false, reason: "knowledge-route" },
			reason: "knowledge-retrieval",
		};
	}

	if (
		mode === "code" ||
		includeProject ||
		toolIntent?.name === "searchProject" ||
		CODE_PATTERNS.some((rx) => rx.test(text))
	) {
		return {
			agent: "code",
			mode: requestedMode === "auto" || !requestedMode ? "code" : mode,
			toolIntent,
			webSearchDecision: { needsSearch: false, reason: "code-assistant-route" },
			reason: "code-analysis",
		};
	}

	if (
		toolIntent ||
		["planner", "tasks", "briefing", "email", "summary"].includes(mode)
	) {
		return {
			agent: "productivity",
			mode,
			toolIntent,
			webSearchDecision: { needsSearch: false, reason: "productivity-route" },
			reason: "productivity-workflow",
		};
	}

	return {
		agent: "assistant",
		mode,
		toolIntent: null,
		webSearchDecision,
		reason: "general-assistant",
	};
}

module.exports = {
	routeIntent,
};
