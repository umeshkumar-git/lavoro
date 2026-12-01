const { test, expect } = require("@playwright/test");
const AxeBuilder = require("@axe-core/playwright");

test.describe("Tools Workspace & Conversational Tasks/Reminders (No Auto-Seeding)", () => {
	test.beforeEach(async ({ page }) => {
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");
	});

	test("removes preset briefing/dashboard views, starts Tools empty, and persists user-created tasks with axe-core pass", async ({
		page,
	}) => {
		// 1. Confirm briefing/planner/dashboard nav & panes are removed
		await expect(page.locator("#viewBriefing")).toHaveCount(0);
		await expect(page.locator("#viewDashboard")).toHaveCount(0);
		await expect(page.locator("#viewPlanner")).toHaveCount(0);
		await expect(page.locator("#eisenhowerSummaryBar")).toHaveCount(0);

		// 2. Navigate to Tools (Tasks & Reminders) and verify empty initial state (no fake tasks)
		await page.locator('button.nav-item[data-view="tasks"]').click();
		await expect(page.locator("#viewTasks")).toBeVisible();
		await expect(page.locator("#tasksListContainer")).toContainText("No tasks yet");

		// 3. Create a high-priority task manually
		const taskTitle = `User Explicit Task ${Date.now()}`;
		await page.locator("#taskTitleInput").fill(taskTitle);
		await page.locator("#taskPriorityInput").selectOption("high");
		await page.locator('#inlineTaskForm button[type="submit"]').click();

		const tasksList = page.locator("#tasksListContainer");
		await expect(tasksList).toContainText(taskTitle, { timeout: 8000 });

		// 4. Mark the task complete via UI button -> persists to backend
		const taskCard = tasksList.locator(".task-item-card", { hasText: taskTitle }).first();
		await taskCard.locator(".task-checkbox-btn").click();
		await expect(taskCard).toHaveClass(/completed/, { timeout: 5000 });

		// 5. Reload page and verify completion persisted in SQLite
		await page.reload();
		await page.locator('button.nav-item[data-view="tasks"]').click();
		const reloadedCard = page
			.locator("#tasksListContainer .task-item-card", { hasText: taskTitle })
			.first();
		await expect(reloadedCard).toBeVisible({ timeout: 8000 });
		await expect(reloadedCard).toHaveClass(/completed/);

		// 6. Run axe-core on Tools view
		const tasksResults = await new AxeBuilder({ page }).analyze();
		const seriousTasks = tasksResults.violations.filter(
			(v) => v.impact === "critical" || v.impact === "serious",
		);
		expect(seriousTasks).toEqual([]);

		// 7. Clean up created task
		await page
			.locator("#tasksListContainer .task-item-card", { hasText: taskTitle })
			.first()
			.locator('button[aria-label="Delete task"]')
			.click();
		await expect(page.locator("#tasksListContainer")).not.toContainText(taskTitle);
	});
});
