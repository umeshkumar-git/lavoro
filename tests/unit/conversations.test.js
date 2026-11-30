const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const request = require("supertest");

const { initDatabase, closeDatabase } = require("../../backend/src/db");
const conversationService = require("../../backend/src/services/conversationService");
const conversationRepository = require("../../backend/src/repositories/conversationRepository");

const TEST_DB_PATH = path.resolve(__dirname, "test-conversations.db");

function cleanupTestDb() {
	closeDatabase();
	for (const ext of ["", "-wal", "-shm", "-journal"]) {
		const p = `${TEST_DB_PATH}${ext}`;
		if (fs.existsSync(p)) {
			try {
				fs.unlinkSync(p);
			} catch {
				/* ignore */
			}
		}
	}
}

describe("Conversation Management & Data Foundation (Phase 1)", () => {
	before(() => {
		cleanupTestDb();
		initDatabase({ url: `sqlite://${TEST_DB_PATH}`, force: true });
	});

	after(() => {
		cleanupTestDb();
	});

	beforeEach(() => {
		conversationRepository.clear();
	});

	test("creates conversation with default and custom titles", async () => {
		const c1 = await conversationService.createConversation({
			sessionId: "session-1",
			userId: "user-1",
		});
		assert.ok(c1.id.startsWith("conv-"));
		assert.equal(c1.title, "New Conversation");
		assert.equal(c1.isPinned, 0);

		const c2 = await conversationService.createConversation({
			sessionId: "session-1",
			userId: "user-1",
			title: "AI Research on Quantum Computing",
		});
		assert.equal(c2.title, "AI Research on Quantum Computing");
	});

	test("lists conversations ordered by isPinned DESC and updatedAt DESC", async () => {
		const c1 = await conversationService.createConversation({
			sessionId: "session-1",
			title: "First Chat",
		});
		const c2 = await conversationService.createConversation({
			sessionId: "session-1",
			title: "Second Chat",
		});

		// Pin c1
		await conversationService.updateConversation(c1.id, {
			sessionId: "session-1",
			isPinned: true,
		});

		const list = await conversationService.listConversations({ sessionId: "session-1" });
		assert.equal(list.length, 2);
		assert.equal(list[0].id, c1.id, "Pinned conversation should appear first");
		assert.equal(list[0].isPinned, 1);
		assert.equal(list[1].id, c2.id);
	});

	test("renames a conversation", async () => {
		const conv = await conversationService.createConversation({
			sessionId: "session-1",
			title: "Initial Title",
		});

		const updated = await conversationService.updateConversation(conv.id, {
			sessionId: "session-1",
			title: "Updated Project Brainstorm",
		});

		assert.equal(updated.title, "Updated Project Brainstorm");
		const fetched = await conversationService.getConversation(conv.id, { sessionId: "session-1" });
		assert.equal(fetched.title, "Updated Project Brainstorm");
	});

	test("enforces ownership isolation between different sessions/users", async () => {
		const convA = await conversationService.createConversation({
			sessionId: "user-a-session",
			userId: "user-a",
			title: "User A Private Chat",
		});

		// User B attempts to get User A's conversation
		await assert.rejects(
			async () => {
				await conversationService.getConversation(convA.id, {
					sessionId: "user-b-session",
					userId: "user-b",
				});
			},
			(err) => {
				assert.equal(err.statusCode, 403);
				return true;
			},
		);

		// User B attempts to delete User A's conversation
		await assert.rejects(
			async () => {
				await conversationService.deleteConversation(convA.id, {
					sessionId: "user-b-session",
					userId: "user-b",
				});
			},
			(err) => {
				assert.equal(err.statusCode, 403);
				return true;
			},
		);
	});

	test("deletes conversation and cascades message deletion", async () => {
		const conv = await conversationService.createConversation({
			sessionId: "session-1",
			title: "To be deleted",
		});

		await conversationService.appendMessage(conv.id, {
			sessionId: "session-1",
			role: "user",
			content: "Hello assistant",
		});
		await conversationService.appendMessage(conv.id, {
			sessionId: "session-1",
			role: "assistant",
			content: "Hello! How can I help?",
		});

		const msgsBefore = await conversationService.getMessages(conv.id, { sessionId: "session-1" });
		assert.equal(msgsBefore.length, 2);

		await conversationService.deleteConversation(conv.id, { sessionId: "session-1" });

		await assert.rejects(
			async () => {
				await conversationService.getConversation(conv.id, { sessionId: "session-1" });
			},
			(err) => {
				assert.equal(err.statusCode, 404);
				return true;
			},
		);

		const remainingMsgs = conversationRepository.getMessages(conv.id);
		assert.equal(remainingMsgs.length, 0);
	});

	test("auto-titles conversation based on first user prompt", async () => {
		const conv = await conversationService.createConversation({
			sessionId: "session-1",
			title: "New Conversation",
		});

		await conversationService.autoTitleConversation(
			conv.id,
			"What are the most recent advancements in agentic generative AI and multi-modal reasoning?",
		);

		const updated = await conversationService.getConversation(conv.id, { sessionId: "session-1" });
		assert.ok(updated.title.startsWith("What are the most recent advancements"));
		assert.ok(updated.title.length <= 52);
	});

	test("getOrCreateActiveConversation returns existing or creates general assistant", async () => {
		const active1 = await conversationService.getOrCreateActiveConversation({
			sessionId: "session-new",
		});
		assert.ok(active1.id);
		assert.equal(active1.title, "General Assistant");

		const active2 = await conversationService.getOrCreateActiveConversation({
			sessionId: "session-new",
		});
		assert.equal(active2.id, active1.id, "Should reuse existing conversation");
	});

	test("REST API: full CRUD over /api/conversations", async () => {
		const app = require("../../backend/src/app");

		// 1. List initially empty or default
		const resListEmpty = await request(app)
			.get("/api/conversations")
			.set("X-Session-Id", "api-test-session")
			.expect(200);

		assert.ok(Array.isArray(resListEmpty.body.conversations));
		assert.ok(Array.isArray(resListEmpty.body.messages)); // backward compatibility

		// 2. Create conversation
		const resCreate = await request(app)
			.post("/api/conversations")
			.set("X-Session-Id", "api-test-session")
			.send({ title: "API Created Conversation" })
			.expect(201);

		assert.equal(resCreate.body.success, true);
		const convId = resCreate.body.conversation.id;
		assert.equal(resCreate.body.conversation.title, "API Created Conversation");

		// 3. Get single conversation
		const resGet = await request(app)
			.get(`/api/conversations/${convId}`)
			.set("X-Session-Id", "api-test-session")
			.expect(200);

		assert.equal(resGet.body.conversation.id, convId);

		// 4. Update title and pin
		const resPatch = await request(app)
			.patch(`/api/conversations/${convId}`)
			.set("X-Session-Id", "api-test-session")
			.send({ title: "Renamed Title", isPinned: true })
			.expect(200);

		assert.equal(resPatch.body.conversation.title, "Renamed Title");
		assert.equal(resPatch.body.conversation.isPinned, 1);

		// 5. Delete conversation
		const resDelete = await request(app)
			.delete(`/api/conversations/${convId}`)
			.set("X-Session-Id", "api-test-session")
			.expect(200);

		assert.equal(resDelete.body.success, true);

		// 6. Verify 404 after delete
		await request(app)
			.get(`/api/conversations/${convId}`)
			.set("X-Session-Id", "api-test-session")
			.expect(404);
	});

	test("chat endpoints auto-bind to conversation and return conversationId", async () => {
		const app = require("../../backend/src/app");

		const resChat = await request(app)
			.post("/api/chat")
			.set("X-Session-Id", "chat-conv-test")
			.send({ message: "Plan my schedule for tomorrow morning" })
			.expect(200);

		assert.ok(resChat.body.conversationId, "Response must include conversationId");
		const convId = resChat.body.conversationId;

		const conv = await conversationService.getConversation(convId, {
			sessionId: "chat-conv-test",
		});
		assert.ok(conv);
	});
});
