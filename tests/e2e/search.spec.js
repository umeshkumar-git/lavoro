const { test, expect } = require("@playwright/test");
const AxeBuilder = require("@axe-core/playwright");

test.describe("Phase 3 (Module B): Real-Time Web Search, Progress Events & Source Citations", () => {
	test.beforeEach(async ({ page }) => {
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");
	});

	test("executes web search, displays query progress, clickable citations, expandable source cards, and persists across reload", async ({
		page,
	}) => {
		test.setTimeout(45000);
		// 1. Enable Web Search toggle in composer
		const webSearchToggle = page.locator("#webSearchToggle");
		await webSearchToggle.check();
		await expect(webSearchToggle).toBeChecked();

		// 2. Ask a real-time question requiring web sources
		const userInput = page.locator("#userInput");
		await userInput.fill("What are the latest developments in artificial intelligence?");
		await page.locator("#sendBtn").click();

		const assistantMsg = page.locator("article.message.assistant").last();
		await expect(assistantMsg).toBeVisible({ timeout: 10000 });
		await expect(assistantMsg).not.toHaveClass(/streaming/, { timeout: 25000 });

		// 3. Search progress indicator and queries should be visible
		const progressBox = assistantMsg.locator(".search-progress-box");
		await expect(progressBox).toBeVisible();
		await expect(progressBox).toContainText(/Consulted \d+(?:\s+web)?\s+source/i);

		// 4. Inline citation pill [1] should link safely to external https source
		const inlinePill = assistantMsg.locator(".inline-citation-pill").first();
		await expect(inlinePill).toBeVisible();
		const pillHref = await inlinePill.getAttribute("href");
		expect(pillHref).toMatch(/^https?:\/\//);
		expect(await inlinePill.getAttribute("rel")).toBe("noopener noreferrer");

		// 5. Expandable Sources drawer opens and shows clickable source cards
		const sourcesPanel = assistantMsg.locator("details.sources-panel");
		await expect(sourcesPanel).toBeVisible();
		await sourcesPanel.locator("summary").click();
		await expect(sourcesPanel).toHaveAttribute("open", "");

		const firstSourceLink = sourcesPanel.locator(".source-link").first();
		await expect(firstSourceLink).toBeVisible();
		const cardHref = await firstSourceLink.getAttribute("href");
		expect(cardHref).toMatch(/^https?:\/\//);
		expect(await firstSourceLink.getAttribute("target")).toBe("_blank");

		// 6. Reload page and confirm citations remain attached to persisted message
		await page.reload();
		await page.waitForLoadState("domcontentloaded");
		const reloadedAssistant = page.locator("article.message.assistant").last();
		await expect(reloadedAssistant).toBeVisible({ timeout: 10000 });
		await expect(reloadedAssistant.locator("details.sources-panel")).toBeVisible();

		// 7. Accessibility check with expanded sources drawer
		await reloadedAssistant.locator("details.sources-panel summary").click();
		const results = await new AxeBuilder({ page }).analyze();
		const serious = results.violations.filter(
			(v) => v.impact === "critical" || v.impact === "serious",
		);
		expect(serious).toEqual([]);
	});
});
