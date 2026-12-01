const { GoogleGenerativeAI } = require("@google/generative-ai");
const { getDb } = require("../db");

const DEFAULT_CHUNK_SIZE = 500;
const DEFAULT_CHUNK_OVERLAP = 100;
const EMBEDDING_MODELS = ["gemini-embedding-001", "gemini-embedding-2-preview"];

let _geminiClient = null;
let _hasLoggedEmbeddingFallback = false;

/**
 * In-memory fallback documents used only when DATABASE_URL is unset.
 */
const memoryDocuments = [];

function getGeminiClient() {
	const apiKey = process.env.GEMINI_API_KEY;
	if (!apiKey) return null;
	if (!_geminiClient) {
		_geminiClient = new GoogleGenerativeAI(apiKey);
	}
	return _geminiClient;
}

/**
 * Splits text into overlapping chunks along natural boundary breaks (paragraphs, sentences, words).
 * @param {string} text
 * @param {number} [chunkSize=500]
 * @param {number} [overlap=100]
 * @returns {string[]}
 */
function chunkText(
	text,
	chunkSize = DEFAULT_CHUNK_SIZE,
	overlap = DEFAULT_CHUNK_OVERLAP,
) {
	const content = String(text || "").trim();
	if (!content) return [];
	if (content.length <= chunkSize) return [content];

	const chunks = [];
	let start = 0;

	while (start < content.length) {
		let end = Math.min(start + chunkSize, content.length);

		if (end < content.length) {
			// Attempt to find a clean break point looking backwards
			const slice = content.slice(start, end);
			const paragraphBreak = slice.lastIndexOf("\n\n");
			const newlineBreak = slice.lastIndexOf("\n");
			const sentenceBreak = slice.lastIndexOf(". ");
			const wordBreak = slice.lastIndexOf(" ");

			const minBreakPoint = Math.floor(chunkSize * 0.4);
			let chosenBreak = -1;

			if (paragraphBreak > minBreakPoint) {
				chosenBreak = paragraphBreak + 2;
			} else if (newlineBreak > minBreakPoint) {
				chosenBreak = newlineBreak + 1;
			} else if (sentenceBreak > minBreakPoint) {
				chosenBreak = sentenceBreak + 2;
			} else if (wordBreak > minBreakPoint) {
				chosenBreak = wordBreak + 1;
			}

			if (chosenBreak > 0) {
				end = start + chosenBreak;
			}
		}

		const chunk = content.slice(start, end).trim();
		if (chunk.length > 0) {
			chunks.push(chunk);
		}

		if (end >= content.length) {
			break;
		}

		start = Math.max(start + 1, end - overlap);
	}

	return chunks;
}

/**
 * Chunks a document object into one or more chunk objects with parent metadata.
 * @param {Object} doc
 * @param {Object} [options]
 * @returns {Array<Object>}
 */
function chunkDocument(doc, options = {}) {
	const content = String(doc?.content || "").trim();
	if (!content) return [];

	const chunkSize = options.chunkSize || DEFAULT_CHUNK_SIZE;
	const overlap = options.overlap || DEFAULT_CHUNK_OVERLAP;
	const baseId = String(
		doc.id || `doc-${Date.now()}-${Math.random().toString(16).slice(2)}`,
	);

	const rawChunks = chunkText(content, chunkSize, overlap);
	const mergedMeta = {
		...(doc.metadata || {}),
		...(doc.title ? { title: doc.title } : {}),
		...(doc.tags ? { tags: doc.tags } : {}),
		...(doc.fileType ? { fileType: doc.fileType } : {}),
		...(doc.filename ? { filename: doc.filename } : {}),
	};

	if (rawChunks.length <= 1) {
		return [
			{
				id: baseId,
				content,
				metadata: {
					...mergedMeta,
					chunkIndex: 0,
					totalChunks: 1,
					parentDocId: baseId,
				},
			},
		];
	}

	return rawChunks.map((chunkContent, idx) => ({
		id: `${baseId}#chunk-${idx}`,
		content: chunkContent,
		metadata: {
			...mergedMeta,
			parentDocId: baseId,
			chunkIndex: idx,
			totalChunks: rawChunks.length,
		},
	}));
}

/**
 * Generates vector embeddings for a given text snippet.
 * Uses Gemini's neural embedding model if API key is present; otherwise
 * uses a deterministic local term-frequency/n-gram embedding generator for offline testing.
 * @param {string} text
 * @returns {Promise<number[]>} Vector of floats
 */
async function generateEmbedding(text) {
	const client = getGeminiClient();

	if (client) {
		for (const modelName of EMBEDDING_MODELS) {
			try {
				const model = client.getGenerativeModel({ model: modelName });
				const res = await model.embedContent(text);
				if (res?.embedding?.values) {
					return res.embedding.values;
				}
			} catch {
				/* ignore and try next fallback model */
			}
		}
	}

	if (!_hasLoggedEmbeddingFallback && process.env.NODE_ENV !== "test") {
		console.warn(
			"⚠️  GEMINI_API_KEY not configured or embedding API unavailable — using deterministic local embedding generator for test/dev mode.",
		);
		_hasLoggedEmbeddingFallback = true;
	}

	return createLocalDeterministicEmbedding(text);
}

/**
 * Deterministic local 64-dimensional n-gram embedding generator with L2 normalization.
 * Used for offline CI runs and development without external API costs.
 * @param {string} text
 * @returns {number[]}
 */
function createLocalDeterministicEmbedding(text) {
	const dim = 64;
	const vector = new Array(dim).fill(0);
	const tokens = String(text || "")
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, " ")
		.split(/\s+/)
		.filter(Boolean);

	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		let hash = 0;
		for (let j = 0; j < token.length; j++) {
			hash = (hash * 31 + token.charCodeAt(j)) >>> 0;
		}
		vector[hash % dim] += 1;

		if (i < tokens.length - 1) {
			const bigram = `${token}_${tokens[i + 1]}`;
			let biHash = 0;
			for (let j = 0; j < bigram.length; j++) {
				biHash = (biHash * 37 + bigram.charCodeAt(j)) >>> 0;
			}
			vector[biHash % dim] += 1.5;
		}
	}

	const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
	return vector.map((v) => Number((v / norm).toFixed(6)));
}

/**
 * Computes cosine similarity between two float vectors.
 * @param {number[]} left
 * @param {number[]} right
 * @returns {number} Value between -1.0 and 1.0
 */
function cosineSimilarity(left, right) {
	if (!left || !right || left.length !== right.length) return 0;
	let dot = 0;
	let leftNorm = 0;
	let rightNorm = 0;

	for (let i = 0; i < left.length; i++) {
		dot += left[i] * right[i];
		leftNorm += left[i] * left[i];
		rightNorm += right[i] * right[i];
	}

	const magnitude = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
	if (!magnitude) return 0;
	return dot / magnitude;
}

/**
 * Indexes documents into SQLite (or in-memory fallback) after chunking and embedding.
 * @param {Array<Object>} documents
 * @returns {Promise<Array<Object>>}
 */
async function indexDocuments(documents = [], ownership = {}) {
	const sessionId = ownership.sessionId || null;
	const userId = ownership.userId || null;
	const allChunks = [];

	for (const doc of documents) {
		const chunks = chunkDocument(doc);
		for (const chunk of chunks) {
			const embedding = await generateEmbedding(chunk.content);
			allChunks.push({
				...chunk,
				sessionId,
				userId,
				embedding,
			});
		}
	}

	const db = getDb();
	if (db) {
		const insertDoc = db.prepare(`
			INSERT OR REPLACE INTO rag_documents (id, content, metadata_json, embedding_json, created_at, session_id, user_id)
			VALUES (@id, @content, @metadataJson, @embeddingJson, @createdAt, @sessionId, @userId)
		`);

		const tx = db.transaction(() => {
			for (const item of allChunks) {
				insertDoc.run({
					id: item.id,
					content: item.content,
					metadataJson: JSON.stringify(item.metadata || {}),
					embeddingJson: JSON.stringify(item.embedding),
					createdAt: new Date().toISOString(),
					sessionId: item.sessionId,
					userId: item.userId,
				});
			}
		});

		tx();
		return allChunks.map((doc) => ({
			id: doc.id,
			parentDocId: doc.metadata?.parentDocId || doc.id,
			score: 1,
			metadata: doc.metadata,
		}));
	}

	memoryDocuments.push(...allChunks);
	return allChunks.map((doc) => ({
		id: doc.id,
		parentDocId: doc.metadata?.parentDocId || doc.id,
		score: 1,
		metadata: doc.metadata,
	}));
}

function matchesOwnership(rowSessionId, rowUserId, ownership = {}) {
	const { sessionId, userId } = ownership;
	if (!sessionId && !userId) return true;
	if (rowUserId) {
		return Boolean(userId && rowUserId === userId);
	}
	if (sessionId && rowSessionId === sessionId) return true;
	return false;
}

const RAG_STOPWORDS = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"by",
	"current",
	"does",
	"for",
	"from",
	"how",
	"in",
	"is",
	"it",
	"me",
	"my",
	"of",
	"on",
	"or",
	"our",
	"please",
	"summarize",
	"tell",
	"that",
	"the",
	"this",
	"to",
	"uploaded",
	"what",
	"when",
	"where",
	"which",
	"who",
	"with",
]);

function normalizeStem(token) {
	if (/^[a-z]{4,}s$/.test(token) && !token.endsWith("ss")) {
		return token.slice(0, -1);
	}
	return token;
}

function extractLexicalTerms(text) {
	return Array.from(
		new Set(
			String(text || "")
				.toLowerCase()
				.replace(/[^a-z0-9\s]/g, " ")
				.split(/\s+/)
				.filter((t) => t.length >= 2 && !RAG_STOPWORDS.has(t))
				.map(normalizeStem),
		),
	);
}

/**
 * Queries the knowledge base using vector cosine similarity with strict tenant isolation
 * and relevance gating so unrelated documents are excluded.
 * @param {string} query
 * @param {number} [limit=5]
 * @param {Object} [ownership]
 * @param {Object} [options]
 * @returns {Promise<Array<Object>>}
 */
async function queryDocuments(query, limit = 5, ownership = {}, options = {}) {
	const normalizedQuery = String(query || "").trim();
	if (!normalizedQuery) {
		return [];
	}

	const queryEmbedding = await generateEmbedding(normalizedQuery);
	const queryTerms = extractLexicalTerms(normalizedQuery);
	const minScore = typeof options.minScore === "number" ? options.minScore : 0.18;
	const db = getDb();
	const { sessionId = null, userId = null } = ownership || {};

	let candidates;
	if (db) {
		let rows;
		if (sessionId && userId) {
			rows = db
				.prepare(
					"SELECT id, content, metadata_json, embedding_json, session_id, user_id FROM rag_documents WHERE user_id = ? OR (user_id IS NULL AND session_id = ?)",
				)
				.all(userId, sessionId);
		} else if (userId) {
			rows = db
				.prepare(
					"SELECT id, content, metadata_json, embedding_json, session_id, user_id FROM rag_documents WHERE user_id = ?",
				)
				.all(userId);
		} else if (sessionId) {
			rows = db
				.prepare(
					"SELECT id, content, metadata_json, embedding_json, session_id, user_id FROM rag_documents WHERE user_id IS NULL AND session_id = ?",
				)
				.all(sessionId);
		} else {
			rows = db
				.prepare(
					"SELECT id, content, metadata_json, embedding_json, session_id, user_id FROM rag_documents",
				)
				.all();
		}

		candidates = rows.map((row) => ({
			id: row.id,
			content: row.content,
			metadata: JSON.parse(row.metadata_json || "{}"),
			embedding: JSON.parse(row.embedding_json),
			sessionId: row.session_id || null,
			userId: row.user_id || null,
		}));
	} else {
		candidates = memoryDocuments.filter((item) =>
			matchesOwnership(item.sessionId, item.userId, ownership),
		);
	}

	return candidates
		.map((item) => {
			const score = Number(cosineSimilarity(queryEmbedding, item.embedding).toFixed(4));
			const haystackTokens = new Set(
				`${item.metadata?.title || ""} ${item.metadata?.filename || ""} ${item.content || ""}`
					.toLowerCase()
					.replace(/[^a-z0-9\s]/g, " ")
					.split(/\s+/)
					.filter(Boolean)
					.map(normalizeStem),
			);
			const overlapCount = queryTerms.filter((term) => haystackTokens.has(term)).length;
			return {
				id: item.id,
				parentDocId: item.metadata?.parentDocId || item.id,
				content: item.content,
				metadata: item.metadata,
				score,
				overlapCount,
			};
		})
		.filter((item) => {
			if (minScore <= 0) return true;
			if (item.overlapCount > 0) {
				return item.score >= Math.min(minScore, 0.12);
			}
			return item.score >= Math.max(minScore, 0.42);
		})
		.map(({ overlapCount: _overlapCount, ...rest }) => rest)
		.sort((left, right) => right.score - left.score)
		.slice(0, limit);
}

function listDocuments(ownership = {}) {
	const { sessionId = null, userId = null } = ownership || {};
	const db = getDb();
	let rows;

	if (db) {
		if (sessionId && userId) {
			rows = db
				.prepare(
					"SELECT id, content, metadata_json, created_at, session_id, user_id FROM rag_documents WHERE user_id = ? OR (user_id IS NULL AND session_id = ?) ORDER BY created_at DESC",
				)
				.all(userId, sessionId);
		} else if (userId) {
			rows = db
				.prepare(
					"SELECT id, content, metadata_json, created_at, session_id, user_id FROM rag_documents WHERE user_id = ? ORDER BY created_at DESC",
				)
				.all(userId);
		} else if (sessionId) {
			rows = db
				.prepare(
					"SELECT id, content, metadata_json, created_at, session_id, user_id FROM rag_documents WHERE user_id IS NULL AND session_id = ? ORDER BY created_at DESC",
				)
				.all(sessionId);
		} else {
			rows = db
				.prepare(
					"SELECT id, content, metadata_json, created_at, session_id, user_id FROM rag_documents ORDER BY created_at DESC",
				)
				.all();
		}
		rows = rows.map((r) => ({
			id: r.id,
			content: r.content,
			metadata: JSON.parse(r.metadata_json || "{}"),
			createdAt: r.created_at,
		}));
	} else {
		rows = memoryDocuments
			.filter((item) => matchesOwnership(item.sessionId, item.userId, ownership))
			.map((item) => ({
				id: item.id,
				content: item.content,
				metadata: item.metadata || {},
				createdAt: item.createdAt || new Date().toISOString(),
			}));
	}

	const grouped = new Map();
	for (const r of rows) {
		const parentId = r.metadata?.parentDocId || r.id.split("#chunk-")[0];
		if (!grouped.has(parentId)) {
			grouped.set(parentId, {
				id: parentId,
				title: r.metadata?.title || r.metadata?.filename || "Untitled Note",
				tags: r.metadata?.tags || "",
				fileType: r.metadata?.fileType || "text",
				chunkCount: Number(r.metadata?.totalChunks || 1),
				preview: String(r.content || "").slice(0, 180),
				createdAt: r.createdAt,
			});
		}
	}
	return Array.from(grouped.values());
}

function deleteDocument(docId, ownership = {}) {
	const { sessionId = null, userId = null } = ownership || {};
	const db = getDb();

	if (db) {
		const existingRows = db
			.prepare(
				"SELECT id, session_id, user_id FROM rag_documents WHERE id = ? OR id LIKE ?",
			)
			.all(docId, `${docId}#chunk-%`);

		if (!existingRows.length) {
			throw Object.assign(new Error("Document not found."), { statusCode: 404 });
		}

		const authorized = existingRows.every((r) =>
			matchesOwnership(r.session_id, r.user_id, { sessionId, userId }),
		);
		if (!authorized) {
			throw Object.assign(new Error("Access denied to document."), { statusCode: 403 });
		}

		const info = db
			.prepare("DELETE FROM rag_documents WHERE id = ? OR id LIKE ?")
			.run(docId, `${docId}#chunk-%`);
		return info.changes > 0;
	}

	const matching = memoryDocuments.filter(
		(d) => (d.metadata?.parentDocId || d.id.split("#chunk-")[0]) === docId,
	);
	if (!matching.length) {
		throw Object.assign(new Error("Document not found."), { statusCode: 404 });
	}
	if (!matching.every((d) => matchesOwnership(d.sessionId, d.userId, ownership))) {
		throw Object.assign(new Error("Access denied to document."), { statusCode: 403 });
	}
	for (let i = memoryDocuments.length - 1; i >= 0; i--) {
		const pid =
			memoryDocuments[i].metadata?.parentDocId || memoryDocuments[i].id.split("#chunk-")[0];
		if (pid === docId) memoryDocuments.splice(i, 1);
	}
	return true;
}

function formatDocumentCitations(results = []) {
	return (results || []).map((r, idx) => ({
		index: idx + 1,
		docId: r.parentDocId || r.id,
		title: r.metadata?.title || r.metadata?.filename || "Knowledge Document",
		chunkIndex: r.metadata?.chunkIndex ?? 0,
		score: r.score,
		excerpt: String(r.content || "").slice(0, 280),
	}));
}

function clearDocuments() {
	const db = getDb();
	if (db) {
		db.prepare("DELETE FROM rag_documents").run();
	}
	memoryDocuments.length = 0;
}

module.exports = {
	chunkDocument,
	chunkText,
	clearDocuments,
	cosineSimilarity,
	deleteDocument,
	formatDocumentCitations,
	generateEmbedding,
	indexDocuments,
	listDocuments,
	memoryDocuments,
	queryDocuments,
};
