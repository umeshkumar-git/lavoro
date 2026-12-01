const express = require("express");
const {
	indexDocuments,
	queryDocuments,
	listDocuments,
	deleteDocument,
	formatDocumentCitations,
} = require("../services/ragService");
const { parseUploadedDocument } = require("../services/documentParser");
const { validateBody } = require("../middleware/validation");
const { ragUploadSchema } = require("../shared/schemas");

const router = express.Router();

function getOwnership(req) {
	const sessionId =
		req.headers["x-session-id"] || req.body?.sessionId || req.ip || "default-session";
	const userId = req.user?.id || null;
	return { sessionId, userId };
}

router.get("/documents", (req, res, next) => {
	try {
		const documents = listDocuments(getOwnership(req));
		res.json({ success: true, documents });
	} catch (error) {
		next(error);
	}
});

router.post("/index", async (req, res) => {
	try {
		const documents = Array.isArray(req.body?.documents) ? req.body.documents : [];
		const indexed = await indexDocuments(documents, getOwnership(req));
		return res.json({
			success: true,
			indexed: indexed.length,
			documents: indexed,
		});
	} catch (error) {
		return res.status(error.statusCode || 500).json({
			success: false,
			message: error.message || "Unable to index documents.",
		});
	}
});

router.post("/upload", validateBody(ragUploadSchema), async (req, res) => {
	try {
		const buffer = Buffer.from(req.body.contentBase64, "base64");
		const parsed = parseUploadedDocument({
			filename: req.body.filename,
			buffer,
		});

		const docId = `doc-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
		const indexed = await indexDocuments(
			[
				{
					id: docId,
					title: req.body.title || parsed.filename,
					tags: req.body.tags || parsed.fileType,
					fileType: parsed.fileType,
					filename: parsed.filename,
					content: parsed.text,
				},
			],
			getOwnership(req),
		);

		return res.status(201).json({
			success: true,
			document: {
				id: docId,
				title: req.body.title || parsed.filename,
				filename: parsed.filename,
				fileType: parsed.fileType,
				tags: req.body.tags || parsed.fileType,
				chunkCount: indexed.length,
				preview: parsed.text.slice(0, 180),
			},
		});
	} catch (error) {
		return res.status(error.statusCode || 500).json({
			success: false,
			error: error.message || "Unable to upload document.",
			message: error.message || "Unable to upload document.",
		});
	}
});

router.post("/query", async (req, res) => {
	try {
		const query = String(req.body?.query || "").trim();
		if (!query) {
			return res.status(400).json({
				success: false,
				message: "A query is required.",
			});
		}

		const results = await queryDocuments(
			query,
			Number(req.body?.limit || 5),
			getOwnership(req),
		);
		return res.json({
			success: true,
			results,
			citations: formatDocumentCitations(results),
		});
	} catch (error) {
		return res.status(500).json({
			success: false,
			message: error.message || "Unable to query documents.",
		});
	}
});

router.delete("/documents/:id", (req, res) => {
	try {
		deleteDocument(req.params.id, getOwnership(req));
		return res.json({ success: true, message: "Document deleted." });
	} catch (error) {
		return res.status(error.statusCode || 500).json({
			success: false,
			message: error.message || "Unable to delete document.",
		});
	}
});

module.exports = router;
