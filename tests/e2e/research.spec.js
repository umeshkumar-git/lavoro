const { test, expect } = require("@playwright/test");
const AxeBuilder = require("@axe-core/playwright");

test.describe("Phase 4 (Module C): Deep Research Agent Workspace", () => {
	test.beforeEach(async ({ page }) => {
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");
	});

	test("runs deep research, renders structured report table, curates sources, converts to tasks, and passes axe-core", async ({
		page,
	}) => {
		// 1. Navigate to Deep Research view
		await page.locator('button.nav-item[data-view="research"]').click();
		const researchView = page.locator("#viewResearch");
		await expect(researchView).toBeVisible();

		// 2. Submit research objective
		await page
			.locator("#researchObjectiveInput")
			.fill("Research the latest developments in agentic AI");
		await page.locator("#runResearchBtn").click();

		// 3. Report detail panel and structured markdown content appear
		const detailPanel = page.locator("#researchDetailPanel");
		await expect(detailPanel).toBeVisible({ timeout: 15000 });

		const viewer = page.locator("#researchReportViewer");
		await expect(viewer).toContainText("Executive Summary");
		await expect(viewer).toContainText("References");
		await expect(viewer.locator("table")).toBeVisible();

		// 4. Remove one consulted source cleanly
		const sourceRows = page.locator("#researchSourcesManageList .research-source-row");
		const beforeCount = await sourceRows.count();
		expect(beforeCount).toBeGreaterThanOrEqual(2);
		await sourceRows.first().locator("button").click();
		await expect(sourceRows).toHaveCount(beforeCount - 1, { timeout: 8000 });

		// 5. Convert findings into tasks and confirm Tasks view reflects them
		await page.locator("#convertResearchTasksBtn").click();
		await page.locator('button.nav-item[data-view="tasks"]').click();
		await expect(page.locator("#tasksListContainer")).toContainText("Review research findings", {
			timeout: 8000,
		});

		// 6. Switch back to Research view and verify axe-core accessibility
		await page.locator('button.nav-item[data-view="research"]').click();
		const results = await new AxeBuilder({ page }).analyze();
		const serious = results.violations.filter(
			(v) => v.impact === "critical" || v.impact === "serious",
		);
		expect(serious).toEqual([]);
	});
});
