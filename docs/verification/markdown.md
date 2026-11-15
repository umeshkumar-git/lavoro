# Verification Report: Markdown Rendering and XSS Sanitization in a Real Browser

**Date of Verification**: 2026-11-15  
**Auditor**: Senior Software Engineer Verification Pass  
**Git Branch**: `verify/markdown-e2e`  
**Test Framework**: `@playwright/test` (v1.65.1)  
**Browser Engine**: Chromium Headless (147.0.7727.0, ms-playwright v1255)  
**Target URL**: `http://localhost:10000` (Docker container / local server)

---

## 1. Executive Summary & Verification Status

The previous engineering report claimed that Item 1 (Markdown Rendering) was verified using a Node one-liner with JSDOM. That claim was invalid: plain Node cannot load browser ES modules as written without DOM polyfills, and synthetic JSDOM does not verify layout rendering, table wrapping, or browser security boundaries.

This verification replaces the Node one-liner with an end-to-end suite running in a real Chromium browser (`tests/e2e/markdown.spec.js`).

| Test Case | Status | Verified Outcome |
| :--- | :--- | :--- |
| **Demo Login & GFM Table Rendering** | **PASS** | Demo admin login completed; schedule requested; assistant reply rendered genuine `<table>` wrapped in `.table-scroll-wrap` with zero raw `\|---\|` or `\| :--- \|` visible. |
| **Assistant XSS & `<script>` Sanitization** | **PASS** | Assistant stream with injected `<script>` tag and `<img onerror=...>` was sanitized by `DOMPurify`. `<script>` tags were stripped, `onerror` removed, and `window.__xss_executed` canary remained `undefined`. |
| **User Message Plain-Text Isolation** | **PASS** | User messages containing markdown headers (`##`), tables, and script tags were rendered via strict `textContent`. No `<h2>`, `<table>`, or `<script>` tags were created in the DOM. |

---

## 2. Command Execution & Output

Command executed:
```bash
npx playwright test tests/e2e/markdown.spec.js
```

**Real Command Output**:
```text
Running 3 tests using 1 worker

     1 … asks for a schedule, and asserts <table> renders with no raw |---| text
  ✓  1 …or a schedule, and asserts <table> renders with no raw |---| text (1.1s)
     2 …ript> tag and onerror handler injected in assistant reply do not execute
  ✓  2 …ag and onerror handler injected in assistant reply do not execute (1.0s)
     3 …r messages containing markdown or HTML syntax are rendered as plain text
  ✓  3 …es containing markdown or HTML syntax are rendered as plain text (428ms)

  3 passed (3.1s)
```

---

## 3. Test Specifications & Evidence

### Test 1: Schedule GFM Table in Assistant Reply
- **File**: `tests/e2e/markdown.spec.js` (lines 9–64)
- **User Action**: Clicks `#openSettingsBtn`, clicks `#demoLoginBtn`, verifies `#activeSessionCode` updates to `admin@example.com`, submits prompt `"Please provide my daily schedule for today"` to `#userInput`.
- **Assertions**:
  - `article.message.assistant` becomes visible and streaming flag clears (`:not(.streaming)`).
  - `.message-content table` is present and visible.
  - `.table-scroll-wrap` container encloses the table for responsive horizontal scrolling.
  - `th` headers count $\ge 2$ and `tbody tr` row count $\ge 1$.
  - `.message-content` text content is asserted to NOT contain `|---|`, `|:---|`, or `| :--- |`.

### Test 2: Injected `<script>` and `onerror` XSS Prevention
- **File**: `tests/e2e/markdown.spec.js` (lines 66–125)
- **Payload Injected via Server-Sent Events Route Interception**:
  ```html
  <script id="injected-evil-script">window.__xss_executed = true;</script>
  <img src="https://invalid.test/image.png" onerror="window.__xss_executed = true;" />
  | Phase | Status |
  | :--- | :--- |
  | Sanitization | Verified Clean |
  ```
- **Assertions**:
  - `script` locator count inside assistant message is strictly `0`.
  - Any `img` element has its `onerror` attribute stripped (`getAttribute('onerror') === null`).
  - `window.__xss_executed` evaluated inside browser context is strictly `undefined`.
  - Accompanied markdown table is still parsed and visible as a `<table>`.

### Test 3: User Messages as Plain Text
- **File**: `tests/e2e/markdown.spec.js` (lines 127–163)
- **User Input**:
  ```text
  ## Plain Text Header
  | RawCol1 | RawCol2 |
  |---|---|
  | UserVal1 | UserVal2 |
  <script id="user-script">window.__user_xss = true;</script>
  ```
- **Assertions**:
  - `h2` locator count inside user message is strictly `0`.
  - `table` locator count inside user message is strictly `0`.
  - `script` locator count inside user message is strictly `0`.
  - Literal characters `## Plain Text Header` and `|---|---|` are visible in textContent.
  - `window.__user_xss` remains `undefined`.

---

## 4. Updates to Audit Status

In [docs/AUDIT.md](../AUDIT.md), Item 1 is now upgraded from **Partial** to **Yes (Verified in Real Browser)** with zero remaining gaps.
