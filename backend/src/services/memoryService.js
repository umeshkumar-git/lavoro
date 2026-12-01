const crypto = require("node:crypto");
const { getDb } = require("../db");

const inMemoryUserMemories = new Map();
const inMemorySummaries = new Map();

function estimateTokens(text) {
	return Math.ceil(String(text || "").length / 4);
}

function mapMemoryRow(row) {
	if (!row) return null;
	return {
		id: row.id,
		sessionId: row.session_id,
		userId: row.user_id || null,
		category: row.category,
		content: row.content,
		approved: Boolean(row.approved),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

class MemoryService {
	_getDb() {
		return getDb();
	}

	listMemories({ sessionId, userId, onlyApproved = false }) {
		const db = this._getDb();
		if (!db) {
			return Array.from(inMemoryUserMemories.values())
				.filter(
					(m) =>
						(m.userId ? Boolean(userId && m.userId === userId) : m.sessionId === sessionId) &&
						(!onlyApproved || m.approved),
				)
				.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
		}

		const rows = userId
			? db
					.prepare(
						`SELECT * FROM user_memories WHERE (user_id = ? OR (user_id IS NULL AND session_id = ?)) ${onlyApproved ? "AND approved = 1" : ""} ORDER BY updated_at DESC`,
					)
					.all(userId, sessionId)
			: db
					.prepare(
						`SELECT * FROM user_memories WHERE user_id IS NULL AND session_id = ? ${onlyApproved ? "AND approved = 1" : ""} ORDER BY updated_at DESC`,
					)
					.all(sessionId);

		return rows.map(mapMemoryRow);
	}

	createMemory({ sessionId, userId = null, category = "preference", content, approved = true }) {
		const clean = String(content || "").trim();
		if (!clean) {
			throw Object.assign(new Error("Memory content cannot be empty."), { statusCode: 400 });
		}

		const now = new Date().toISOString();
		const record = {
			id: `mem-${crypto.randomUUID()}`,
			sessionId,
			userId: userId || null,
			category: String(category || "preference").slice(0, 40),
			content: clean.slice(0, 500),
			approved: approved ? 1 : 0,
			createdAt: now,
			updatedAt: now,
		};

		const db = this._getDb();
		if (!db) {
			const memRecord = { ...record, approved: Boolean(record.approved) };
			inMemoryUserMemories.set(record.id, memRecord);
			return memRecord;
		}

		const { ensureDbSession } = require("../data/store");
		ensureDbSession(db, sessionId);

		db.prepare(
			`
			INSERT INTO user_memories (id, session_id, user_id, category, content, approved, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`,
		).run(
			record.id,
			record.sessionId,
			record.userId,
			record.category,
			record.content,
			record.approved,
			record.createdAt,
			record.updatedAt,
		);

		return mapMemoryRow(db.prepare("SELECT * FROM user_memories WHERE id = ?").get(record.id));
	}

	getMemoryOwned(id, { sessionId, userId }) {
		const db = this._getDb();
		const record = db
			? mapMemoryRow(db.prepare("SELECT * FROM user_memories WHERE id = ?").get(id))
			: inMemoryUserMemories.get(id) || null;

		if (!record) {
			throw Object.assign(new Error("Memory not found."), { statusCode: 404 });
		}
		if (record.userId) {
			if (!userId || record.userId !== userId) {
				throw Object.assign(new Error("Access denied to memory item."), { statusCode: 403 });
			}
		} else if (record.sessionId !== sessionId) {
			throw Object.assign(new Error("Access denied to memory item."), { statusCode: 403 });
		}
		return record;
	}

	updateMemory(id, { sessionId, userId, content, approved, category }) {
		const existing = this.getMemoryOwned(id, { sessionId, userId });
		const nextContent =
			content !== undefined ? String(content).trim().slice(0, 500) : existing.content;
		if (!nextContent) {
			throw Object.assign(new Error("Memory content cannot be empty."), { statusCode: 400 });
		}
		const nextApproved = approved !== undefined ? Boolean(approved) : existing.approved;
		const nextCategory = category !== undefined ? String(category).slice(0, 40) : existing.category;
		const updatedAt = new Date().toISOString();

		const db = this._getDb();
		if (!db) {
			const updated = {
				...existing,
				content: nextContent,
				approved: nextApproved,
				category: nextCategory,
				updatedAt,
			};
			inMemoryUserMemories.set(id, updated);
			return updated;
		}

		db.prepare(
			`UPDATE user_memories SET content = ?, approved = ?, category = ?, updated_at = ? WHERE id = ?`,
		).run(nextContent, nextApproved ? 1 : 0, nextCategory, updatedAt, id);

		return this.getMemoryOwned(id, { sessionId, userId });
	}

	deleteMemory(id, { sessionId, userId }) {
		this.getMemoryOwned(id, { sessionId, userId });
		const db = this._getDb();
		if (!db) {
			return inMemoryUserMemories.delete(id);
		}
		const info = db.prepare("DELETE FROM user_memories WHERE id = ?").run(id);
		return info.changes > 0;
	}

	clearMemories({ sessionId, userId }) {
		const db = this._getDb();
		if (!db) {
			for (const [id, m] of inMemoryUserMemories.entries()) {
				const owned = m.userId ? Boolean(userId && m.userId === userId) : m.sessionId === sessionId;
				if (owned) {
					inMemoryUserMemories.delete(id);
				}
			}
			return true;
		}
		if (userId) {
			db.prepare("DELETE FROM user_memories WHERE user_id = ? OR (user_id IS NULL AND session_id = ?)").run(
				userId,
				sessionId,
			);
		} else {
			db.prepare("DELETE FROM user_memories WHERE user_id IS NULL AND session_id = ?").run(sessionId);
		}
		return true;
	}

	buildConversationSummary(messages = []) {
		if (!messages || messages.length <= 6) return "";
		const older = messages.slice(0, messages.length - 6);
		const userTopics = older
			.filter((m) => m.role === "user")
			.map((m) => String(m.content || "").trim().slice(0, 90))
			.slice(-4);
		if (!userTopics.length) return "";
		return `Earlier in this conversation (${older.length} older turns), user covered: ${userTopics.join(" | ")}.`;
	}

	saveConversationSummary({ conversationId, sessionId, userId = null, messages = [] }) {
		if (!conversationId) return "";
		const summaryText = this.buildConversationSummary(messages);
		if (!summaryText) return "";

		const updatedAt = new Date().toISOString();
		const db = this._getDb();
		if (!db) {
			inMemorySummaries.set(conversationId, {
				conversationId,
				sessionId,
				userId,
				summaryText,
				messageCount: messages.length,
				updatedAt,
			});
			return summaryText;
		}

		db.prepare(
			`
			INSERT OR REPLACE INTO conversation_summaries (conversation_id, session_id, user_id, summary_text, message_count, updated_at)
			VALUES (?, ?, ?, ?, ?, ?)
		`,
		).run(conversationId, sessionId, userId, summaryText, messages.length, updatedAt);

		return summaryText;
	}

	/**
	 * Token-aware layered context selection preventing prompt bloat.
	 */
	selectTokenAwareContext({
		history = [],
		summary = "",
		memories = [],
		ragDocs = [],
		maxTokenBudget = 2400,
	} = {}) {
		let usedTokens = 0;
		const cleanSummary = summary ? String(summary).slice(0, 600) : "";
		usedTokens += estimateTokens(cleanSummary);

		const selectedMemories = [];
		for (const m of memories) {
			const t = estimateTokens(m.content || m.summary || "");
			if (usedTokens + t > maxTokenBudget * 0.35) break;
			usedTokens += t;
			selectedMemories.push(m);
		}

		const selectedDocs = [];
		for (const doc of ragDocs) {
			const t = estimateTokens(doc.content || "");
			if (usedTokens + t > maxTokenBudget * 0.65) continue;
			usedTokens += t;
			selectedDocs.push(doc);
		}

		// Take most recent messages fitting remaining budget
		const selectedHistory = [];
		for (let i = history.length - 1; i >= 0; i--) {
			const msg = history[i];
			const t = estimateTokens(msg.content || "");
			if (usedTokens + t > maxTokenBudget && selectedHistory.length >= 2) break;
			usedTokens += t;
			selectedHistory.unshift(msg);
		}

		return {
			summary: cleanSummary,
			memories: selectedMemories,
			ragDocs: selectedDocs,
			history: selectedHistory,
			estimatedTokens: usedTokens,
		};
	}
}

module.exports = new MemoryService();
module.exports.MemoryService = MemoryService;
module.exports.estimateTokens = estimateTokens;
