const crypto = require("node:crypto");
const { getDb } = require("../db");

const inMemoryReports = new Map();

function mapRow(row) {
	if (!row) return null;
	return {
		id: row.id,
		sessionId: row.session_id,
		userId: row.user_id || null,
		conversationId: row.conversation_id || null,
		objective: row.objective,
		subQuestions: JSON.parse(row.sub_questions_json || "[]"),
		queries: JSON.parse(row.queries_json || "[]"),
		sources: JSON.parse(row.sources_json || "[]"),
		reportMarkdown: row.report_markdown,
		status: row.status,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

class ResearchRepository {
	_getDb() {
		return getDb();
	}

	list({ sessionId, userId }) {
		const db = this._getDb();
		if (!db) {
			return Array.from(inMemoryReports.values())
				.filter((r) =>
					r.userId
						? Boolean(userId && r.userId === userId)
						: r.sessionId === sessionId,
				)
				.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
		}

		const rows = userId
			? db
					.prepare(
						`SELECT * FROM research_reports WHERE user_id = ? OR (user_id IS NULL AND session_id = ?) ORDER BY updated_at DESC`,
					)
					.all(userId, sessionId)
			: db
					.prepare(
						`SELECT * FROM research_reports WHERE user_id IS NULL AND session_id = ? ORDER BY updated_at DESC`,
					)
					.all(sessionId);

		return rows.map(mapRow);
	}

	findById(id) {
		const db = this._getDb();
		if (!db) {
			return inMemoryReports.get(id) || null;
		}

		const row = db.prepare("SELECT * FROM research_reports WHERE id = ?").get(id);
		return mapRow(row);
	}

	create(data) {
		const id = data.id || `res-${crypto.randomUUID()}`;
		const now = new Date().toISOString();
		const record = {
			id,
			sessionId: data.sessionId,
			userId: data.userId || null,
			conversationId: data.conversationId || null,
			objective: String(data.objective || "").trim(),
			subQuestions: Array.isArray(data.subQuestions) ? data.subQuestions : [],
			queries: Array.isArray(data.queries) ? data.queries : [],
			sources: Array.isArray(data.sources) ? data.sources : [],
			reportMarkdown: String(data.reportMarkdown || ""),
			status: data.status || "completed",
			createdAt: now,
			updatedAt: now,
		};

		const db = this._getDb();
		if (!db) {
			inMemoryReports.set(id, record);
			return record;
		}

		const { ensureDbSession } = require("../data/store");
		ensureDbSession(db, record.sessionId);

		db.prepare(
			`
			INSERT INTO research_reports (
				id, session_id, user_id, conversation_id, objective,
				sub_questions_json, queries_json, sources_json,
				report_markdown, status, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
		).run(
			record.id,
			record.sessionId,
			record.userId,
			record.conversationId,
			record.objective,
			JSON.stringify(record.subQuestions),
			JSON.stringify(record.queries),
			JSON.stringify(record.sources),
			record.reportMarkdown,
			record.status,
			record.createdAt,
			record.updatedAt,
		);

		return this.findById(id);
	}

	update(id, updates = {}) {
		const existing = this.findById(id);
		if (!existing) return null;

		const updated = {
			...existing,
			subQuestions: updates.subQuestions ?? existing.subQuestions,
			queries: updates.queries ?? existing.queries,
			sources: updates.sources ?? existing.sources,
			reportMarkdown: updates.reportMarkdown ?? existing.reportMarkdown,
			status: updates.status ?? existing.status,
			updatedAt: new Date().toISOString(),
		};

		const db = this._getDb();
		if (!db) {
			inMemoryReports.set(id, updated);
			return updated;
		}

		db.prepare(
			`
			UPDATE research_reports
			SET sub_questions_json = ?, queries_json = ?, sources_json = ?, report_markdown = ?, status = ?, updated_at = ?
			WHERE id = ?
		`,
		).run(
			JSON.stringify(updated.subQuestions),
			JSON.stringify(updated.queries),
			JSON.stringify(updated.sources),
			updated.reportMarkdown,
			updated.status,
			updated.updatedAt,
			id,
		);

		return this.findById(id);
	}

	delete(id) {
		const db = this._getDb();
		if (!db) {
			return inMemoryReports.delete(id);
		}
		const info = db.prepare("DELETE FROM research_reports WHERE id = ?").run(id);
		return info.changes > 0;
	}
}

module.exports = new ResearchRepository();
module.exports.ResearchRepository = ResearchRepository;
