const { test, expect } = require("@playwright/test");

test.describe("Item 1 & Task 3: Real Browser Markdown Rendering & Sanitization", () => {
	test.beforeEach(async ({ page }) => {
		await page.goto("/");
		await page.waitForLoadState("domcontentloaded");
	});

	test("logs in with demo account, asks for a markdown comparison table, and asserts <table> renders with no raw |---| text", async ({
		page,
	}) => {
		test.setTimeout(45000);
		// 1. Log in with demo account
		const openSettingsBtn = page.locator("#openSettingsBtn");
		await openSettingsBtn.click();

		const settingsModal = page.locator("#settingsModal");
		await expect(settingsModal).toBeVisible();

		const demoLoginBtn = page.locator("#demoLoginBtn");
		await demoLoginBtn.click();

		// Modal should close and session should update to admin
		await expect(settingsModal).not.toBeVisible();
		const sessionCode = page.locator("#activeSessionCode");
		await expect(sessionCode).toContainText("admin@example.com");

		// 2. Ask assistant for a structured markdown table
		const userInput = page.locator("#userInput");
		const sendBtn = page.locator("#sendBtn");

		await userInput.fill("Compare REST vs GraphQL in a markdown table");
		await sendBtn.click();

		// 3. Wait for the assistant response to finish streaming
		const assistantMsg = page.locator("article.message.assistant").last();
		await expect(assistantMsg).toBeVisible({ timeout: 10000 });
		await expect(assistantMsg).not.toHaveClass(/streaming/, { timeout: 25000 });

		// 4. Assert that a <table> element appears inside .message-content
		const messageContent = assistantMsg.locator(".message-content");
		const table = messageContent.locator("table");
		await expect(table).toBeVisible();

		// Assert table is wrapped in responsive .table-scroll-wrap
		const scrollWrap = messageContent.locator(".table-scroll-wrap");
		await expect(scrollWrap).toBeVisible();
		await expect(scrollWrap.locator("table")).toBeVisible();

		// Assert table structure: headers (th) and data rows (td)
		const headers = table.locator("th");
		const headerCount = await headers.count();
		expect(headerCount).toBeGreaterThanOrEqual(2);

		const rows = table.locator("tbody tr");
		const rowCount = await rows.count();
		expect(rowCount).toBeGreaterThanOrEqual(1);

		// 5. Assert that no raw markdown table pipe/separator syntax is visible
		const textContent = await messageContent.textContent();
		expect(textContent).not.toContain("|---|");
		expect(textContent).not.toContain("|:---|");
		expect(textContent).not.toContain("| :--- |");
		expect(textContent).not.toContain("| :---: |");
	});

	test("asserts that a <script> tag and onerror handler injected in assistant reply do not execute", async ({
		page,
	}) => {
		// Intercept the chat stream route to inject malicious script and event handler payloads
		await page.route("**/api/chat/stream", async (route) => {
			const maliciousPayload = [
				'event: token\ndata: {"type":"token","text":"Here is your requested daily plan:\\n\\n<script id=\\"injected-evil-script\\">window.__xss_executed = true;</script><img src=\\"https://invalid.test/image.png\\" onerror=\\"window.__xss_executed = true;\\" />\\n\\n| Phase | Status |\\n| :--- | :--- |\\n| Sanitization | Verified Clean |"}\n\n',
				'event: done\ndata: {"type":"done"}\n\n',
			].join("");

			await route.fulfill({
				status: 200,
				contentType: "text/event-stream; charset=utf-8",
				headers: {
					"Cache-Control": "no-cache",
					Connection: "keep-alive",
				},
				body: maliciousPayload,
			});
		});

		// Ensure canary global variable is clean before interaction
		await page.evaluate(() => {
			window.__xss_executed = undefined;
		});

		const userInput = page.locator("#userInput");
		const sendBtn = page.locator("#sendBtn");

		await userInput.fill("Run schedule check with injected markup");
		await sendBtn.click();

		const assistantMsg = page.locator("article.message.assistant").last();
		await expect(assistantMsg).toBeVisible({ timeout: 10000 });
		await expect(assistantMsg).not.toHaveClass(/streaming/, { timeout: 15000 });

		const messageContent = assistantMsg.locator(".message-content");

		// Assert <script> tag was completely stripped by DOMPurify
		const scriptTags = messageContent.locator("script");
		expect(await scriptTags.count()).toBe(0);

		// Assert onerror attribute was stripped from any img tag
		const imgTags = messageContent.locator("img");
		const imgCount = await imgTags.count();
		for (let i = 0; i < imgCount; i++) {
			const onerrorAttr = await imgTags.nth(i).getAttribute("onerror");
			expect(onerrorAttr).toBeNull();
		}

		// Wait 500ms to allow any potential event handlers or microtasks to run
		await page.waitForTimeout(500);

		// Assert window.__xss_executed remained undefined
		const xssExecuted = await page.evaluate(() => window.__xss_executed);
		expect(xssExecuted).toBeUndefined();

		// Assert valid markdown table in the same payload still rendered correctly
		await expect(messageContent.locator("table")).toBeVisible();
	});

	test("asserts that user messages containing markdown or HTML syntax are rendered as plain text", async ({
		page,
	}) => {
		const rawUserPayload =
			'## Plain Text Header\n| RawCol1 | RawCol2 |\n|---|---|\n| UserVal1 | UserVal2 |\n<script id="user-script">window.__user_xss = true;</script>';

		const userInput = page.locator("#userInput");
		const sendBtn = page.locator("#sendBtn");

		await userInput.fill(rawUserPayload);
		await sendBtn.click();

		const userMsg = page.locator("article.message.user").last();
		await expect(userMsg).toBeVisible();

		const userContent = userMsg.locator(".message-content");

		// User messages must NEVER parse ## headings into <h2>
		expect(await userContent.locator("h2").count()).toBe(0);

		// User messages must NEVER parse markdown tables into <table>
		expect(await userContent.locator("table").count()).toBe(0);

		// User messages must NEVER insert <script> elements
		expect(await userContent.locator("script").count()).toBe(0);

		// User messages must retain literal markdown characters as textContent
		const text = await userContent.textContent();
		expect(text).toContain("## Plain Text Header");
		expect(text).toContain("|---|---|");
		expect(text).toContain('<script id="user-script">');

		// Canary variable remains undefined
		const userXss = await page.evaluate(() => window.__user_xss);
		expect(userXss).toBeUndefined();
	});
});
