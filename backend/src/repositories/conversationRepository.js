const crypto = require("crypto");
const { getDb } = require("../db");

/**
 * In-memory conversation fallback store when DATABASE_URL is unset.
 */
const inMemoryConversations = new Map();
const inMemoryMessages = [];

class ConversationRepository {
	_getDb() {
		return getDb();
	}

	list({ sessionId, userId }) {
		const db = this._getDb();
		if (!db) {
			const list = Array.from(inMemoryConversations.values()).filter((c) =>
				c.userId
					? Boolean(userId && c.userId === userId)
					: c.sessionId === sessionId,
			);
			return list.sort((a, b) => {
				if (a.isPinned !== b.isPinned) return b.isPinned - a.isPinned;
				return new Date(b.updatedAt) - new Date(a.updatedAt);
			});
		}

		if (userId) {
			return db
				.prepare(`
					SELECT id, session_id as sessionId, user_id as userId, title, is_pinned as isPinned, created_at as createdAt, updated_at as updatedAt
					FROM conversations
					WHERE user_id = ? OR (user_id IS NULL AND session_id = ?)
					ORDER BY is_pinned DESC, updated_at DESC
				`)
				.all(userId, sessionId);
		}

		return db
			.prepare(`
				SELECT id, session_id as sessionId, user_id as userId, title, is_pinned as isPinned, created_at as createdAt, updated_at as updatedAt
				FROM conversations
				WHERE user_id IS NULL AND session_id = ?
				ORDER BY is_pinned DESC, updated_at DESC
			`)
			.all(sessionId);
	}

	findById(id) {
		const db = this._getDb();
		if (!db) {
			return inMemoryConversations.get(id) || null;
		}

		return (
			db
				.prepare(`
					SELECT id, session_id as sessionId, user_id as userId, title, is_pinned as isPinned, created_at as createdAt, updated_at as updatedAt
					FROM conversations
					WHERE id = ?
				`)
				.get(id) || null
		);
	}

	create({ id, sessionId, userId = null, title = "New Conversation", isPinned = 0 }) {
		const convId = id || `conv-${crypto.randomUUID()}`;
		const now = new Date().toISOString();
		const record = {
			id: convId,
			sessionId,
			userId: userId || null,
			title: title.trim() || "New Conversation",
			isPinned: isPinned ? 1 : 0,
			createdAt: now,
			updatedAt: now,
		};

		const db = this._getDb();
		if (!db) {
			inMemoryConversations.set(convId, record);
			return record;
		}

		const { ensureDbSession } = require("../data/store");
		ensureDbSession(db, sessionId);

		db.prepare(`
			INSERT INTO conversations (id, session_id, user_id, title, is_pinned, created_at, updated_at)
			VALUES (@id, @sessionId, @userId, @title, @isPinned, @createdAt, @updatedAt)
		`).run(record);

		return record;
	}

	update(id, updates = {}) {
		const existing = this.findById(id);
		if (!existing) return null;

		const title = updates.title !== undefined ? String(updates.title).trim() : existing.title;
		const isPinned = updates.isPinned !== undefined ? (updates.isPinned ? 1 : 0) : existing.isPinned;
		const updatedAt = new Date().toISOString();

		const db = this._getDb();
		if (!db) {
			const updated = {
				...existing,
				title,
				isPinned,
				updatedAt,
			};
			inMemoryConversations.set(id, updated);
			return updated;
		}

		db.prepare(`
			UPDATE conversations
			SET title = ?, is_pinned = ?, updated_at = ?
			WHERE id = ?
		`).run(title, isPinned, updatedAt, id);

		return this.findById(id);
	}

	delete(id) {
		const db = this._getDb();
		if (!db) {
			const existed = inMemoryConversations.delete(id);
			for (let i = inMemoryMessages.length - 1; i >= 0; i--) {
				if (inMemoryMessages[i].conversationId === id) {
					inMemoryMessages.splice(i, 1);
				}
			}
			return existed;
		}

		const tx = db.transaction(() => {
			db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(id);
			const info = db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
			return info.changes > 0;
		});

		return tx();
	}

	getMessages(conversationId) {
		const db = this._getDb();
		if (!db) {
			return inMemoryMessages
				.filter((m) => m.conversationId === conversationId)
				.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
		}

		const rows = db
			.prepare(`
				SELECT id, session_id as sessionId, conversation_id as conversationId, role, content, metadata_json as metadataJson, created_at as createdAt
				FROM messages
				WHERE conversation_id = ?
				ORDER BY created_at ASC
			`)
			.all(conversationId);

		return rows.map((r) => {
			let metadata = {};
			try {
				metadata = JSON.parse(r.metadataJson || "{}");
			} catch {
				/* ignore */
			}
			return {
				id: r.id,
				role: r.role,
				content: r.content,
				metadata,
				createdAt: r.createdAt,
			};
		});
	}

	appendMessage({ conversationId, sessionId, role, content, metadata = {} }) {
		const msgId = `msg-${crypto.randomUUID()}`;
		const now = new Date().toISOString();
		const metadataJson = JSON.stringify(metadata);

		const db = this._getDb();
		if (!db) {
			const msg = {
				id: msgId,
				conversationId,
				sessionId,
				role,
				content,
				metadata,
				createdAt: now,
			};
			inMemoryMessages.push(msg);
			const conv = inMemoryConversations.get(conversationId);
			if (conv) {
				conv.updatedAt = now;
			}
			return msg;
		}

		const tx = db.transaction(() => {
			db.prepare(`
				INSERT INTO messages (id, session_id, conversation_id, role, content, metadata_json, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?)
			`).run(msgId, sessionId, conversationId, role, content, metadataJson, now);

			db.prepare(`
				UPDATE conversations
				SET updated_at = ?
				WHERE id = ?
			`).run(now, conversationId);
		});

		tx();

		return {
			id: msgId,
			conversationId,
			sessionId,
			role,
			content,
			metadata,
			createdAt: now,
		};
	}

	clear() {
		inMemoryConversations.clear();
		inMemoryMessages.length = 0;
		const db = this._getDb();
		if (db) {
			db.prepare("DELETE FROM messages").run();
			db.prepare("DELETE FROM conversations").run();
		}
	}
}

module.exports = new ConversationRepository();
