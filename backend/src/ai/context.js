const {
	getConversation,
	getMemories,
	getPlans,
	getProfile,
	getReminders,
	getTasks,
} = require("../data/store");
const { orderTasksByPriorityAndDueDate } = require("./planner");
const memoryService = require("../services/memoryService");
const conversationRepository = require("../repositories/conversationRepository");

/**
 * Builds the comprehensive productivity context with token-aware layering:
 * 1) Recent conversation window
 * 2) Conversation summary for older turns
 * 3) User-approved persistent memories
 * 4) Project-specific context
 * 5) Retrieved isolated RAG documents
 */
function buildAssistantContext({
	sessionId,
	userId = null,
	conversationId = null,
	mode,
	projectStructure = null,
	attachments = [],
	dailyAssistantContext = null,
	webSearch = null,
	ragDocs = [],
}) {
	const profile = getProfile(sessionId);
	const rawHistory = conversationId
		? conversationRepository.getMessages(conversationId)
		: getConversation(sessionId);
	const conversationSummary = conversationId
		? memoryService.saveConversationSummary({
				conversationId,
				sessionId,
				userId,
				messages: rawHistory,
			})
		: "";

	const approvedMemories = memoryService.listMemories({
		sessionId,
		userId,
		onlyApproved: true,
	});
	const legacyMemories = getMemories(sessionId);
	const mergedMemories = [...approvedMemories, ...legacyMemories].slice(0, 12);

	const layered = memoryService.selectTokenAwareContext({
		history: rawHistory,
		summary: conversationSummary,
		memories: mergedMemories,
		ragDocs,
		maxTokenBudget: 2400,
	});

	const tasks = orderTasksByPriorityAndDueDate(getTasks(sessionId)).slice(0, 8);
	const reminders = getReminders(sessionId).slice(0, 8);
	const plans = getPlans(sessionId).slice(0, 3);

	return {
		mode,
		profile,
		conversationSummary: layered.summary,
		history: layered.history,
		memories: layered.memories,
		ragDocs: layered.ragDocs,
		tokenBudgetUsed: layered.estimatedTokens,
		tasks,
		reminders,
		plans,
		dailyAssistant: dailyAssistantContext,
		webSearch,
		project: projectStructure
			? {
					summary: projectStructure.summary,
					files: projectStructure.files.slice(0, 80),
				}
			: null,
		attachments: attachments.map((attachment) => ({
			name: String(attachment.name || "attachment").slice(0, 120),
			language: String(attachment.language || "text").slice(0, 40),
			content: String(attachment.content || "").slice(0, 12_000),
		})),
	};
}

module.exports = {
	buildAssistantContext,
};
