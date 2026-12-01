const { test, expect } = require("@playwright/test");
const AxeBuilder = require("@axe-core/playwright");

test.describe("Phase 6 (Modules E & F): Document Intelligence & Persistent Memory", () => {
	test.beforeEach(async ({ page }) => {
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");
	});

	test("uploads a specification document, queries citations, manages persistent memory, deletes doc, and passes axe-core", async ({
		page,
	}) => {
		// 1. Open Knowledge Base view
		await page.locator('button.nav-item[data-view="knowledge"]').click();
		await expect(page.locator("#viewKnowledge")).toBeVisible();

		// 2. Upload a Markdown file
		await page.locator("#docUploadFileInput").setInputFiles({
			name: "architecture-notes.md",
			mimeType: "text/markdown",
			buffer: Buffer.from(
				"# Lavoro Spec\nSQLite WAL mode and modular agent routing enable fast reliable execution.",
			),
		});

		const docsList = page.locator("#knowledgeDocumentsList");
		await expect(docsList).toContainText("architecture-notes.md", { timeout: 8000 });

		// 3. Query indexed document and verify [Doc 1] citation card renders
		await page.locator("#knowledgeQueryInput").fill("SQLite WAL mode routing");
		await page.locator('#knowledgeSearchForm button[type="submit"]').click();
		await expect(page.locator("#knowledgeResultsList")).toContainText("[Doc 1]", {
			timeout: 8000,
		});

		// 4. Add and pause a persistent memory
		await page
			.locator("#memoryContentInput")
			.fill("Prefer concise SQLite examples");
		await page.locator("#saveMemoryBtn").click();
		const memList = page.locator("#memoriesListContainer");
		await expect(memList).toContainText("Prefer concise SQLite examples", {
			timeout: 8000,
		});

		await memList.locator('button[aria-label^="Active — pause memory"]').first().click();
		await expect(memList.locator('button[aria-label^="Paused — approve memory"]')).toBeVisible();

		// 5. Run axe-core WCAG check on Knowledge & Memory view
		const results = await new AxeBuilder({ page }).analyze();
		const serious = results.violations.filter(
			(v) => v.impact === "critical" || v.impact === "serious",
		);
		expect(serious).toEqual([]);

		// 6. Clean up uploaded document and memory
		await docsList.locator('button[aria-label^="Delete document"]').first().click();
		await expect(docsList).not.toContainText("architecture-notes.md");

		await memList.locator('button[aria-label^="Delete memory"]').first().click();
		await expect(memList).not.toContainText("Prefer concise SQLite examples");
	});
});
