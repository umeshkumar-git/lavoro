# Manual Test Checklist — Phase 3 Frontend Verification

This checklist verifies the frontend ES module migration (`api.js`, `auth.js`, `chat.js`, `tasks.js`, `main.js`), safe DOM rendering (XSS prevention), and JWT token lifecycle.

---

### Prerequisites

1. Start the backend server:
    ```bash
    PORT=10000 JWT_SECRET="dev-jwt-secret-at-least-32-chars-long" node backend/server.js
    ```
2. Open `http://localhost:10000` in Google Chrome or modern Chromium/Firefox browser.
3. Open Developer Tools (Console and Network tabs).

---

### Step 1: Log in

- [ ] Open the **Settings & Profile** modal (click Settings gear in top bar or user avatar).
- [ ] In the _Account & Demo Access_ section, click **Demo Admin Sign-in**.
- [ ] **Expected Result**:
    - Toast displays: `"Authenticated as System Admin."`
    - Modal closes automatically.
    - Active session code reflects `admin@example.com (admin)`.
    - In DevTools Application $\to$ Local Storage:
        - `lavoro-auth-token` holds the active JWT access token.
        - `lavoro-refresh-token` holds the SQLite-backed refresh token UUID.
    - Network tab shows `POST /api/auth/login` returning HTTP 200 with `{ success: true, token, refreshToken, user }`.

---

### Step 2: Send a Chat Message

- [ ] In the Assistant Concierge view, type `Hello, outline 3 tips for software internships.` into the composer and press Enter (or click Send).
- [ ] **Expected Result**:
    - User message bubble renders immediately with text content safely sanitized (no `innerHTML` evaluation).
    - Lavoro thinking indicator pulses while streaming connection (`POST /api/ai/stream`) is established.
    - AI stream chunks append smoothly.
    - If markdown formatting or code blocks are generated:
        - Lists (`<ul>`/`<ol>`), bold (`<strong>`), code (`` `code` ``) render properly.
        - Code blocks render syntax headers and a functional **Copy** button.
    - Chat automatically scrolls to bottom.

---

### Step 3: Create a Task

- [ ] Switch to the **Tasks** view using the left sidebar navigation.
- [ ] In the inline task creation form:
    - Enter Title: `Complete Phase 3 frontend review`
    - Select Priority: `High`
    - Enter Due Date: `Today`
    - Click **Add Task**.
- [ ] **Expected Result**:
    - Toast displays: `"Task added."`
    - Input field clears.
    - New task card appears in the list with `High` priority pill and `· Due Today`.
    - Click the checkbox: task strikes through and marks complete (toast: `"Task marked complete."`).
    - Click the **Priority** button: cycles to Medium, Low, High.
    - Switch filter tabs (_All_, _High_, _Medium_, _Completed_): list filters accurately.
    - Click **✕**: task is removed from list.

---

### Step 4: Refresh While Logged In (Session Persistence & Silent Rotation)

- [ ] In the browser, reload the page (`Cmd + R` or `F5`).
- [ ] Open the Settings modal.
- [ ] **Expected Result**:
    - Session remains active: active session code displays `admin@example.com (admin)`.
    - Network tab reveals `GET /api/auth/me` was executed on bootstrap and returned HTTP 200.
    - If the access token has expired (or was simulated expired), `POST /api/auth/refresh` transparently rotated the token without logging the user out.

---

### Step 5: Log Out

- [ ] Open the **Settings & Profile** modal.
- [ ] Click **Reset Session** (or trigger logout).
- [ ] **Expected Result**:
    - Network tab confirms `POST /api/auth/logout` was dispatched with the refresh token.
    - Backend SQLite database marks the token family as revoked (`revoked_at IS NOT NULL`).
    - Local storage items `lavoro-auth-token` and `lavoro-refresh-token` are removed.
    - Page reloads cleanly in guest state (`lavoro-guest`).
