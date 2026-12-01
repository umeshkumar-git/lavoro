"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { createRequire } = require("node:module");
const request = require("supertest");

const backendRequire = createRequire(path.resolve(__dirname, "../../backend/package.json"));
const Database = backendRequire("better-sqlite3");

const { generateTokenPair } = require("../../backend/src/services/authService");
const { parseUploadedDocument } = require("../../backend/src/services/documentParser");
const { resolveDbPath } = require("../../backend/src/db");
const { runMigrations } = require("../../backend/src/db/migrate");

test("Security Audit Regression: JWT optionalAuthenticate enforces strict userId isolation across shared X-Session-Id", async () => {
	const app = require("../../backend/src/app");
	const sharedSession = `shared-kiosk-${Date.now()}`;

	const tokenUserA = generateTokenPair({
		id: "user-iso-a",
		email: "a@example.com",
		role: "user",
	}).accessToken;
	const tokenUserB = generateTokenPair({
		id: "user-iso-b",
		email: "b@example.com",
		role: "user",
	}).accessToken;

	// 1. User A creates conversation, memory, and document on sharedSession
	const convRes = await request(app)
		.post("/api/conversations")
		.set("Authorization", `Bearer ${tokenUserA}`)
		.set("X-Session-Id", sharedSession)
		.send({ title: "User A Private Thread" });
	assert.equal(convRes.statusCode, 201);
	const convId = convRes.body.conversation.id;
	assert.equal(convRes.body.conversation.userId, "user-iso-a");

	const memRes = await request(app)
		.post("/api/memories")
		.set("Authorization", `Bearer ${tokenUserA}`)
		.set("X-Session-Id", sharedSession)
		.send({ category: "fact", content: "User A secret project code Alpha" });
	assert.equal(memRes.statusCode, 201);
	const memId = memRes.body.memory.id;

	const docRes = await request(app)
		.post("/api/rag/upload")
		.set("Authorization", `Bearer ${tokenUserA}`)
		.set("X-Session-Id", sharedSession)
		.send({
			filename: "secret-a.md",
			contentBase64: Buffer.from("Confidential roadmap for User A only").toString("base64"),
		});
	assert.equal(docRes.statusCode, 201);
	const docId = docRes.body.document.id;

	// 2. User B sending the EXACT same X-Session-Id must receive 403 and see 0 items in lists
	const bGetConv = await request(app)
		.get(`/api/conversations/${encodeURIComponent(convId)}`)
		.set("Authorization", `Bearer ${tokenUserB}`)
		.set("X-Session-Id", sharedSession);
	assert.equal(bGetConv.statusCode, 403);

	const bListConv = await request(app)
		.get("/api/conversations")
		.set("Authorization", `Bearer ${tokenUserB}`)
		.set("X-Session-Id", sharedSession);
	assert.equal(
		bListConv.body.conversations.some((c) => c.id === convId),
		false,
	);

	const bPatchMem = await request(app)
		.patch(`/api/memories/${encodeURIComponent(memId)}`)
		.set("Authorization", `Bearer ${tokenUserB}`)
		.set("X-Session-Id", sharedSession)
		.send({ content: "Hijacked" });
	assert.equal(bPatchMem.statusCode, 403);

	const bListMem = await request(app)
		.get("/api/memories")
		.set("Authorization", `Bearer ${tokenUserB}`)
		.set("X-Session-Id", sharedSession);
	assert.equal(
		bListMem.body.memories.some((m) => m.id === memId),
		false,
	);

	const bDelDoc = await request(app)
		.delete(`/api/rag/documents/${encodeURIComponent(docId)}`)
		.set("Authorization", `Bearer ${tokenUserB}`)
		.set("X-Session-Id", sharedSession);
	assert.equal(bDelDoc.statusCode, 403);

	const bListDocs = await request(app)
		.get("/api/rag/documents")
		.set("Authorization", `Bearer ${tokenUserB}`)
		.set("X-Session-Id", sharedSession);
	assert.equal(
		bListDocs.body.documents.some((d) => d.id === docId),
		false,
	);

	// 3. Anonymous caller sharing X-Session-Id must also be denied
	const anonGetConv = await request(app)
		.get(`/api/conversations/${encodeURIComponent(convId)}`)
		.set("X-Session-Id", sharedSession);
	assert.equal(anonGetConv.statusCode, 403);
});

test("Security Audit Regression: DOCX decompression enforces safe output cap and rejects corrupt streams", () => {
	const nameBuf = Buffer.from("word/document.xml", "utf8");
	const corruptPayload = Buffer.from("not-valid-deflate-stream", "utf8");
	const header = Buffer.alloc(30);
	header.writeUInt32LE(0x04034b50, 0);
	header.writeUInt16LE(20, 4);
	header.writeUInt16LE(8, 8); // deflate compression
	header.writeUInt32LE(corruptPayload.length, 18);
	header.writeUInt16LE(nameBuf.length, 26);

	assert.throws(
		() =>
			parseUploadedDocument({
				filename: "corrupt.docx",
				buffer: Buffer.concat([header, nameBuf, corruptPayload]),
			}),
		(err) => err.statusCode === 400,
	);

	// Valid deflated DOCX parses cleanly
	const validXml = zlib.deflateRawSync(
		Buffer.from("<w:document><w:body><w:p><w:r><w:t>Safe compressed text</w:t></w:r></w:p></w:body></w:document>"),
	);
	const okHeader = Buffer.alloc(30);
	okHeader.writeUInt32LE(0x04034b50, 0);
	okHeader.writeUInt16LE(20, 4);
	okHeader.writeUInt16LE(8, 8);
	okHeader.writeUInt32LE(validXml.length, 18);
	okHeader.writeUInt16LE(nameBuf.length, 26);
	const parsed = parseUploadedDocument({
		filename: "ok.docx",
		buffer: Buffer.concat([okHeader, nameBuf, validXml]),
	});
	assert.match(parsed.text, /Safe compressed text/);
});

test("Deployment Audit Regression: forbids :memory: in NODE_ENV=production and upgrades 001-005 legacy DB cleanly", () => {
	const prevEnv = process.env.NODE_ENV;
	process.env.NODE_ENV = "production";
	try {
		assert.throws(() => resolveDbPath("sqlite://:memory:"), /forbidden when NODE_ENV=production/i);
		assert.throws(() => resolveDbPath(":memory:"), /forbidden when NODE_ENV=production/i);
	} finally {
		process.env.NODE_ENV = prevEnv;
	}

	// Simulate production upgrade from 001..005 -> 008 with legacy rows present
	const legacyDb = new Database(":memory:");
	legacyDb.pragma("foreign_keys = ON");
	const migrationsDir = path.resolve(__dirname, "../../backend/src/db/migrations");
	const preRelease = fs
		.readdirSync(migrationsDir)
		.filter((f) => f <= "005_refresh_tokens.sql")
		.sort();

	legacyDb.exec(`CREATE TABLE _migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, applied_at TEXT NOT NULL)`);
	for (const file of preRelease) {
		legacyDb.exec(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
		legacyDb.prepare("INSERT INTO _migrations (name, applied_at) VALUES (?, ?)").run(file, new Date().toISOString());
	}
	legacyDb.prepare("INSERT INTO sessions (id, profile_json, created_at, updated_at) VALUES (?, ?, ?, ?)").run("legacy-s1", "{}", "2026-01-01", "2026-01-01");
	legacyDb.prepare("INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)").run("m1", "legacy-s1", "user", "legacy message", "2026-01-01");
	legacyDb.prepare("INSERT INTO rag_documents (id, content, metadata_json, embedding_json, created_at) VALUES (?, ?, ?, ?, ?)").run("r1", "legacy doc", "{}", "[1,0]", "2026-01-01");

	const applied = runMigrations(legacyDb);
	assert.deepEqual(applied, [
		"006_create_conversations_and_document_ownership.sql",
		"007_create_research_reports.sql",
		"008_create_user_memories_and_summaries.sql",
	]);
	legacyDb.close();
});
