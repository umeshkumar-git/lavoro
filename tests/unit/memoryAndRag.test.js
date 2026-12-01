"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const request = require("supertest");

const {
	parseUploadedDocument,
	MAX_UPLOAD_BYTES,
} = require("../../backend/src/services/documentParser");
const memoryService = require("../../backend/src/services/memoryService");

function createSyntheticDocxBuffer(xmlText) {
	const nameBuf = Buffer.from("word/document.xml", "utf8");
	const contentBuf = Buffer.from(
		`<?xml version="1.0" encoding="UTF-8"?><w:document><w:body><w:p><w:r><w:t>${xmlText}</w:t></w:r></w:p></w:body></w:document>`,
		"utf8",
	);
	const header = Buffer.alloc(30);
	header.writeUInt32LE(0x04034b50, 0); // local file header sig
	header.writeUInt16LE(20, 4); // version
	header.writeUInt16LE(0, 6); // flags
	header.writeUInt16LE(0, 8); // compression: store
	header.writeUInt32LE(contentBuf.length, 18); // compressed size
	header.writeUInt32LE(contentBuf.length, 22); // uncompressed size
	header.writeUInt16LE(nameBuf.length, 26); // filename len
	header.writeUInt16LE(0, 28); // extra len
	return Buffer.concat([header, nameBuf, contentBuf]);
}

function createSyntheticPdfBuffer(text) {
	const compressed = zlib.deflateSync(Buffer.from(`BT (${text}) Tj ET`, "utf8"));
	const head = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Length 100 /Filter /FlateDecode >>\nstream\n", "latin1");
	const tail = Buffer.from("\nendstream\nendobj\n%%EOF", "latin1");
	return Buffer.concat([head, compressed, tail]);
}

test("DocumentParser: parses TXT, MD, PDF, and DOCX while rejecting bad types and oversized payloads", () => {
	const md = parseUploadedDocument({
		filename: "../evil/architecture.md",
		buffer: Buffer.from("# System Spec\nMicrokernel design", "utf8"),
	});
	assert.equal(md.filename, "architecture.md");
	assert.equal(md.fileType, "md");
	assert.match(md.text, /Microkernel design/);

	const pdf = parseUploadedDocument({
		filename: "spec.pdf",
		buffer: createSyntheticPdfBuffer("Lavoro PDF Architecture Overview"),
	});
	assert.equal(pdf.fileType, "pdf");
	assert.match(pdf.text, /Lavoro PDF Architecture Overview/);

	const docx = parseUploadedDocument({
		filename: "notes.docx",
		buffer: createSyntheticDocxBuffer("DOCX Project Requirements Summary"),
	});
	assert.equal(docx.fileType, "docx");
	assert.match(docx.text, /DOCX Project Requirements Summary/);

	assert.throws(
		() => parseUploadedDocument({ filename: "malware.exe", buffer: Buffer.from("MZ") }),
		(err) => err.statusCode === 400,
	);
	assert.throws(
		() =>
			parseUploadedDocument({
				filename: "huge.txt",
				buffer: Buffer.alloc(MAX_UPLOAD_BYTES + 10, "a"),
			}),
		(err) => err.statusCode === 413,
	);
});

test("MemoryService: enforces token budget, summarizes older turns, and isolates memories", () => {
	const s1 = `mem-sess-1-${Date.now()}`;
	const s2 = `mem-sess-2-${Date.now()}`;

	const mem = memoryService.createMemory({
		sessionId: s1,
		category: "preference",
		content: "Always include architecture trade-offs",
		approved: true,
	});
	assert.equal(mem.approved, true);

	assert.throws(
		() => memoryService.deleteMemory(mem.id, { sessionId: s2 }),
		(err) => err.statusCode === 403,
	);

	memoryService.updateMemory(mem.id, { sessionId: s1, approved: false });
	assert.equal(
		memoryService.listMemories({ sessionId: s1, onlyApproved: true }).length,
		0,
	);

	const longHistory = Array.from({ length: 12 }, (_, idx) => ({
		role: idx % 2 === 0 ? "user" : "assistant",
		content: `Turn ${idx}: `.padEnd(300, "x"),
	}));
	const summary = memoryService.buildConversationSummary(longHistory);
	assert.match(summary, /Earlier in this conversation/);

	const selected = memoryService.selectTokenAwareContext({
		history: longHistory,
		summary,
		memories: [mem],
		maxTokenBudget: 400,
	});
	assert.ok(selected.estimatedTokens <= 500);
	assert.ok(selected.history.length < longHistory.length);
});

test("Document Intelligence & Multi-Tenant Isolation API: upload, query, citations, and 403 boundary", async () => {
	const app = require("../../backend/src/app");
	const sessionA = `rag-tenant-a-${Date.now()}`;
	const sessionB = `rag-tenant-b-${Date.now()}`;

	// Tenant A uploads a Markdown spec
	const uploadRes = await request(app)
		.post("/api/rag/upload")
		.set("X-Session-Id", sessionA)
		.send({
			filename: "project-spec.md",
			contentBase64: Buffer.from(
				"# Omega Architecture\nUses edge caching and isolated tenant embeddings.",
				"utf8",
			).toString("base64"),
		});
	assert.equal(uploadRes.statusCode, 201);
	const docId = uploadRes.body.document.id;
	assert.ok(docId);

	// Tenant A sees and queries its own doc
	const listA = await request(app).get("/api/rag/documents").set("X-Session-Id", sessionA);
	assert.equal(listA.statusCode, 200);
	assert.ok(listA.body.documents.some((d) => d.id === docId));

	const queryA = await request(app)
		.post("/api/rag/query")
		.set("X-Session-Id", sessionA)
		.send({ query: "Omega Architecture edge caching" });
	assert.equal(queryA.statusCode, 200);
	assert.ok(queryA.body.results.length >= 1);
	assert.ok(queryA.body.citations[0].title.includes("project-spec.md"));

	// Tenant A asks chat in knowledge mode and gets documentCitations
	const chatDoc = await request(app)
		.post("/api/chat")
		.set("X-Session-Id", sessionA)
		.send({
			message: "Summarize the architecture from my uploaded spec",
			mode: "knowledge",
		});
	assert.equal(chatDoc.statusCode, 200);
	assert.ok(Array.isArray(chatDoc.body.documentCitations));
	assert.ok(chatDoc.body.documentCitations.length >= 1);

	// Tenant B cannot list, query, or delete Tenant A's document
	const listB = await request(app).get("/api/rag/documents").set("X-Session-Id", sessionB);
	assert.equal(listB.body.documents.some((d) => d.id === docId), false);

	const queryB = await request(app)
		.post("/api/rag/query")
		.set("X-Session-Id", sessionB)
		.send({ query: "Omega Architecture edge caching" });
	assert.equal(queryB.body.results.length, 0);

	const deleteB = await request(app)
		.delete(`/api/rag/documents/${docId}`)
		.set("X-Session-Id", sessionB);
	assert.equal(deleteB.statusCode, 403);

	// Tenant A deletes its own document cleanly
	const deleteA = await request(app)
		.delete(`/api/rag/documents/${docId}`)
		.set("X-Session-Id", sessionA);
	assert.equal(deleteA.statusCode, 200);
});
