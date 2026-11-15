const { test, expect } = require("@playwright/test");
const AxeBuilder = require("@axe-core/playwright");
const fs = require("fs");
const path = require("path");

function saveViewResults(viewName, results, criticalAndSerious) {
	const outDir = path.join(__dirname, "../../docs/verification");
	if (!fs.existsSync(outDir)) {
		fs.mkdirSync(outDir, { recursive: true });
	}
	const filePath = path.join(outDir, "axe-results.json");
	let current = {
		timestamp: new Date().toISOString(),
		browser: "Chromium (Headless)",
		views: {},
	};
	if (fs.existsSync(filePath)) {
		try {
			current = JSON.parse(fs.readFileSync(filePath, "utf8"));
		} catch {
			// fallback to initial
		}
	}
	current.views[viewName] = {
		violationsCount: results.violations.length,
		criticalSeriousCount: criticalAndSerious.length,
		violations: results.violations,
		passesCount: results.passes.length,
		passes: results.passes.map((p) => ({ id: p.id, help: p.help })),
		incompleteCount: results.incomplete.length,
		incomplete: results.incomplete.map((i) => ({ id: i.id, help: i.help })),
	};
	fs.writeFileSync(filePath, JSON.stringify(current, null, 2));
}

test.describe("Item 9 & Task 4: Real Browser Accessibility Pass with axe-core", () => {
	test("login and demo authentication modal accessibility", async ({ page }) => {
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");

		// Open Settings & Profile modal (Account & Demo Access)
		await page.locator("#openSettingsBtn").click();
		const settingsModal = page.locator("#settingsModal");
		await expect(settingsModal).toBeVisible();

		const results = await new AxeBuilder({ page }).analyze();

		const criticalAndSerious = results.violations.filter(
			(v) => v.impact === "critical" || v.impact === "serious",
		);

		saveViewResults("login_modal", results, criticalAndSerious);

		expect(criticalAndSerious).toEqual([]);
	});

	test("chat and assistant concierge view accessibility", async ({ page }) => {
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");

		// Ensure Assistant view is active
		await expect(page.locator("#viewAssistant")).toBeVisible();

		const results = await new AxeBuilder({ page }).analyze();

		const criticalAndSerious = results.violations.filter(
			(v) => v.impact === "critical" || v.impact === "serious",
		);

		saveViewResults("chat_assistant", results, criticalAndSerious);

		expect(criticalAndSerious).toEqual([]);
	});

	test("tasks and priorities view accessibility", async ({ page }) => {
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");

		// Switch to Tasks view
		await page.locator('button.nav-item[data-view="tasks"]').click();
		const tasksView = page.locator("#viewTasks");
		await expect(tasksView).toBeVisible();

		const results = await new AxeBuilder({ page }).analyze();

		const criticalAndSerious = results.violations.filter(
			(v) => v.impact === "critical" || v.impact === "serious",
		);

		saveViewResults("tasks_view", results, criticalAndSerious);

		expect(criticalAndSerious).toEqual([]);
	});
});
