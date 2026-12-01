const { test, expect } = require("@playwright/test");
const AxeBuilder = require("@axe-core/playwright");

test.describe("Phase 2 (Module A): Modern Conversational Interface & Multi-Conversation Lifecycle", () => {
	test.beforeEach(async ({ page }) => {
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");
	});

	test("shows chat-first welcome & open sidebar on desktop, creates/searches/renames/pins/deletes conversations, and passes axe-core", async ({
		page,
	}) => {
		test.setTimeout(60000);
		// 1. Desktop starts in chat view with neutral welcome & conversation drawer open
		await expect(page.locator("#greetingHeading")).toHaveText("What can I help you with?");
		const drawer = page.locator("#chatHistoryDrawer");
		await expect(drawer).toBeVisible();

		// Toggle drawer closed and open cleanly
		const toggleBtn = page.locator("#toggleChatSidebarBtn");
		await toggleBtn.click();
		await expect(drawer).not.toBeVisible();
		await toggleBtn.click();
		await expect(drawer).toBeVisible();

		// 2. Send first prompt in initial conversation
		const userInput = page.locator("#userInput");
		const sendBtn = page.locator("#sendBtn");
		await userInput.fill("Plan a focused afternoon study session");
		await sendBtn.click();

		const assistantMsg = page.locator("article.message.assistant").last();
		await expect(assistantMsg).toBeVisible({ timeout: 10000 });
		await expect(assistantMsg).not.toHaveClass(/streaming/, { timeout: 25000 });

		// Verify message action controls & follow-up chips
		await expect(assistantMsg.locator('button[aria-label="Copy response"]')).toBeVisible();
		await expect(assistantMsg.locator('button[aria-label="Regenerate response"]')).toBeVisible();
		await expect(page.locator("#followUpBar .followup-chip").first()).toBeVisible();

		// Verify first conversation appears in sidebar
		await expect(page.locator("#sidebarConversationsList .conv-item")).toHaveCount(1, {
			timeout: 10000,
		});

		// 3. Start a second conversation via "+ New Chat"
		await page.locator("#sidebarNewChatBtn").click();
		await expect(page.locator("#assistantHero")).toBeVisible();
		await expect(page.locator("#sidebarConversationsList .conv-item")).toHaveCount(2, {
			timeout: 10000,
		});

		await userInput.fill("Give me 3 SQLite indexing tips");
		await sendBtn.click();
		const secondReply = page.locator("article.message.assistant").last();
		await expect(secondReply).toBeVisible({ timeout: 10000 });
		await expect(secondReply).not.toHaveClass(/streaming/, { timeout: 25000 });
		await expect(page.locator("#sidebarConversationsList")).toContainText("SQLite", {
			timeout: 10000,
		});

		// 4. Filter conversations via search input
		const searchInput = page.locator("#conversationSearchInput");
		await searchInput.fill("SQLite");
		await expect(page.locator("#sidebarConversationsList .conv-item")).toHaveCount(1);
		await searchInput.fill("");
		await expect(page.locator("#sidebarConversationsList .conv-item")).toHaveCount(2);

		// 5. Rename the active conversation via modal
		const activeConvItem = page.locator("#sidebarConversationsList .conv-item.active");
		await activeConvItem.locator('button[aria-label^="Rename "]').click();
		const renameModal = page.locator("#renameConvModal");
		await expect(renameModal).toBeVisible();
		await page.locator("#renameConvInput").fill("Database Performance Notes");
		await renameModal.locator('button[type="submit"]').click();
		await expect(renameModal).not.toBeVisible();
		await expect(page.locator("#sidebarConversationsList")).toContainText(
			"Database Performance Notes",
		);

		// 6. Pin the conversation and reload page to verify SQLite persistence
		await page
			.locator('#sidebarConversationsList .conv-item.active button[aria-label^="Pin "]')
			.click();
		await expect(page.locator("#sidebarConversationsList .drawer-group-label")).toContainText([
			"Pinned",
		]);

		await page.reload();
		await page.waitForLoadState("domcontentloaded");

		// Active conversation messages should reload automatically
		await expect(page.locator("article.message.user").last()).toContainText(
			"Give me 3 SQLite indexing tips",
			{ timeout: 10000 },
		);

		// Confirm renamed & pinned conversation persisted in open desktop sidebar
		await expect(page.locator("#sidebarConversationsList")).toContainText(
			"Database Performance Notes",
		);

		// 7. Delete the conversation with confirmation modal
		await page
			.locator('#sidebarConversationsList .conv-item.active button[aria-label^="Delete "]')
			.click();
		const deleteModal = page.locator("#deleteConvModal");
		await expect(deleteModal).toBeVisible();
		await page.locator("#confirmDeleteConvBtn").click();
		await expect(deleteModal).not.toBeVisible();
		await expect(page.locator("#sidebarConversationsList .conv-item")).toHaveCount(1);

		// 8. Verify theme toggle works cleanly and allow CSS transitions to settle
		await page.locator("#themeToggleBtn").click();
		await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
		await page.waitForTimeout(300);

		// 9. Run axe-core WCAG check with drawer open
		const results = await new AxeBuilder({ page }).analyze();
		const serious = results.violations.filter(
			(v) => v.impact === "critical" || v.impact === "serious",
		);
		expect(serious).toEqual([]);
	});

	test("mobile layout renders responsive drawer and chat controls cleanly", async ({ page }) => {
		await page.setViewportSize({ width: 375, height: 812 });
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");
		await expect(page.locator("#mobileNav")).toBeVisible();
		await expect(page.locator("#chatHistoryDrawer")).not.toBeVisible();

		await page.locator("#toggleChatSidebarBtn").click();
		await expect(page.locator("#chatHistoryDrawer")).toBeVisible();
		await page.locator("#closeChatSidebarBtn").click();
		await expect(page.locator("#chatHistoryDrawer")).not.toBeVisible();
	});
});
