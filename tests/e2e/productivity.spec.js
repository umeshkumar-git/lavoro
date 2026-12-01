const { test, expect } = require("@playwright/test");
const AxeBuilder = require("@axe-core/playwright");

test.describe("Phase 7 (Module G): Productivity Persistence & Eisenhower Intelligence", () => {
	test.beforeEach(async ({ page }) => {
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");
	});

	test("creates, completes, persists across reload, deletes task, shows Eisenhower/Briefing pulse, and passes axe-core", async ({
		page,
	}) => {
		// 1. Navigate to Tasks view
		await page.locator('button.nav-item[data-view="tasks"]').click();
		await expect(page.locator("#viewTasks")).toBeVisible();
		await expect(page.locator("#eisenhowerSummaryBar")).toContainText("Do First:");

		// 2. Create a high-priority task
		const taskTitle = `Ship Phase 7 Milestone ${Date.now()}`;
		await page.locator("#taskTitleInput").fill(taskTitle);
		await page.locator("#taskPriorityInput").selectOption("high");
		await page.locator('#inlineTaskForm button[type="submit"]').click();

		const tasksList = page.locator("#tasksListContainer");
		await expect(tasksList).toContainText(taskTitle, { timeout: 8000 });

		// 3. Mark the task complete via UI button -> persists to backend
		const taskCard = tasksList.locator(".task-item-card", { hasText: taskTitle }).first();
		await taskCard.locator(".task-checkbox-btn").click();
		await expect(taskCard).toHaveClass(/completed/, { timeout: 5000 });

		// 4. Reload page and verify completion persisted in SQLite
		await page.reload();
		await page.locator('button.nav-item[data-view="tasks"]').click();
		const reloadedCard = page
			.locator("#tasksListContainer .task-item-card", { hasText: taskTitle })
			.first();
		await expect(reloadedCard).toBeVisible({ timeout: 8000 });
		await expect(reloadedCard).toHaveClass(/completed/);

		// 5. Run axe-core on Tasks view with Eisenhower strip visible
		const tasksResults = await new AxeBuilder({ page }).analyze();
		const seriousTasks = tasksResults.violations.filter(
			(v) => v.impact === "critical" || v.impact === "serious",
		);
		expect(seriousTasks).toEqual([]);

		// 6. Check Daily Briefing pulse summary and axe-core
		await page.locator('button.nav-item[data-view="briefing"]').click();
		await expect(page.locator("#viewBriefing")).toBeVisible();
		await expect(page.locator("#briefingPulseContent")).toContainText("Completion:");

		const briefingResults = await new AxeBuilder({ page }).analyze();
		const seriousBriefing = briefingResults.violations.filter(
			(v) => v.impact === "critical" || v.impact === "serious",
		);
		expect(seriousBriefing).toEqual([]);

		// 7. Clean up created task
		await page.locator('button.nav-item[data-view="tasks"]').click();
		await page
			.locator("#tasksListContainer .task-item-card", { hasText: taskTitle })
			.first()
			.locator('button[aria-label="Delete task"]')
			.click();
		await expect(page.locator("#tasksListContainer")).not.toContainText(taskTitle);
	});
});
