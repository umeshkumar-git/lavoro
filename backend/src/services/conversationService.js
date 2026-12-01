const conversationRepository = require("../repositories/conversationRepository");

class ConversationService {
	constructor(repo = conversationRepository) {
		this.repo = repo;
	}

	async listConversations({ sessionId, userId }) {
		return this.repo.list({ sessionId, userId });
	}

	async getConversation(id, { sessionId, userId }) {
		const conversation = this.repo.findById(id);
		if (!conversation) {
			const error = new Error("Conversation not found.");
			error.statusCode = 404;
			throw error;
		}

		if (conversation.userId) {
			if (!userId || conversation.userId !== userId) {
				const error = new Error("Access denied to conversation.");
				error.statusCode = 403;
				throw error;
			}
		} else if (conversation.sessionId !== sessionId) {
			const error = new Error("Access denied to conversation.");
			error.statusCode = 403;
			throw error;
		}

		return conversation;
	}

	async createConversation({ sessionId, userId, title = "New Conversation" }) {
		return this.repo.create({ sessionId, userId, title });
	}

	async getOrCreateActiveConversation({ sessionId, userId, conversationId }) {
		if (conversationId) {
			return this.getConversation(conversationId, { sessionId, userId });
		}

		const existingList = this.repo.list({ sessionId, userId });
		if (existingList.length > 0) {
			return existingList[0];
		}

		return this.createConversation({
			sessionId,
			userId,
			title: "General Assistant",
		});
	}

	async updateConversation(id, { sessionId, userId, title, isPinned }) {
		await this.getConversation(id, { sessionId, userId });
		return this.repo.update(id, { title, isPinned });
	}

	async deleteConversation(id, { sessionId, userId }) {
		await this.getConversation(id, { sessionId, userId });
		return this.repo.delete(id);
	}

	async getMessages(id, { sessionId, userId }) {
		await this.getConversation(id, { sessionId, userId });
		return this.repo.getMessages(id);
	}

	async appendMessage(id, { sessionId, userId, role, content, metadata }) {
		await this.getConversation(id, { sessionId, userId });
		return this.repo.appendMessage({
			conversationId: id,
			sessionId,
			role,
			content,
			metadata,
		});
	}

	async autoTitleConversation(id, firstMessage) {
		const conv = this.repo.findById(id);
		if (!conv) return null;
		if (conv.title && conv.title !== "New Conversation" && conv.title !== "General Assistant") {
			return conv;
		}

		const cleanText = String(firstMessage || "").trim().replace(/\s+/g, " ");
		if (!cleanText) return conv;

		let title = cleanText.slice(0, 48);
		if (cleanText.length > 48) {
			title = `${title}...`;
		}

		return this.repo.update(id, { title });
	}
}

module.exports = new ConversationService();
