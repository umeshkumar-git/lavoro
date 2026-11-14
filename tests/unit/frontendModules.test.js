const test = require("node:test");
const assert = require("node:assert/strict");

test("frontend api.js token and session management", async () => {
	// Mock browser localStorage and window in global scope for unit test
	const storage = new Map();
	globalThis.localStorage = {
		getItem: (k) => storage.get(k) || null,
		setItem: (k, v) => storage.set(k, String(v)),
		removeItem: (k) => storage.delete(k),
		clear: () => storage.clear(),
	};
	globalThis.window = {
		location: {
			hostname: "localhost",
			protocol: "http:",
			port: "10000",
			origin: "http://localhost:10000",
		},
		dispatchEvent: () => {},
	};

	const api = await import("../../frontend/js/api.js");

	assert.equal(api.getApiUrl(), "http://localhost:10000");

	// Session ID is generated and stored
	const sessionId = api.getSessionId();
	assert.ok(sessionId.length > 5);
	assert.equal(api.getSessionId(), sessionId); // Persisted

	// Tokens storage
	assert.equal(api.getAccessToken(), null);
	assert.equal(api.getRefreshToken(), null);

	api.setTokens("mock-access-token", "mock-refresh-token");
	assert.equal(api.getAccessToken(), "mock-access-token");
	assert.equal(api.getRefreshToken(), "mock-refresh-token");

	api.clearTokens();
	assert.equal(api.getAccessToken(), null);
	assert.equal(api.getRefreshToken(), null);
});

test("frontend tasks.js priority normalization and filter state", async () => {
	const tasks = await import("../../frontend/js/tasks.js");

	assert.equal(tasks.normalizePriority("High"), "high");
	assert.equal(tasks.normalizePriority("P1"), "high");
	assert.equal(tasks.normalizePriority("Medium"), "medium");
	assert.equal(tasks.normalizePriority("P2"), "medium");
	assert.equal(tasks.normalizePriority("Low"), "low");
	assert.equal(tasks.normalizePriority(""), "low");

	tasks.setTaskFilter("completed");
	assert.equal(tasks.getTaskFilter(), "completed");
	tasks.setTaskFilter("all");
	assert.equal(tasks.getTaskFilter(), "all");
});

test("frontend api.js transparent token refresh on 401 response", async () => {
	const storage = new Map();
	globalThis.localStorage = {
		getItem: (k) => storage.get(k) || null,
		setItem: (k, v) => storage.set(k, String(v)),
		removeItem: (k) => storage.delete(k),
		clear: () => storage.clear(),
	};

	let refreshCalled = false;
	let retryWithNewToken = false;

	// Mock fetch to simulate 401 then successful refresh
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (url, options = {}) => {
		const urlStr = String(url);
		if (urlStr.endsWith("/api/auth/refresh")) {
			refreshCalled = true;
			return {
				ok: true,
				status: 200,
				json: async () => ({
					token: "new-rotated-access-token",
					refreshToken: "new-rotated-refresh-token",
				}),
			};
		}
		if (urlStr.endsWith("/api/protected-resource")) {
			const authHeader = options.headers?.Authorization;
			if (authHeader === "Bearer initial-expired-token") {
				return { ok: false, status: 401, headers: new Headers() };
			}
			if (authHeader === "Bearer new-rotated-access-token") {
				retryWithNewToken = true;
				return {
					ok: true,
					status: 200,
					json: async () => ({ secretData: "allowed" }),
				};
			}
		}
		return { ok: false, status: 404 };
	};

	try {
		const api = await import("../../frontend/js/api.js");
		api.setTokens("initial-expired-token", "valid-refresh-token");

		const res = await api.apiFetch("/api/protected-resource");
		assert.equal(res.status, 200);
		assert.ok(refreshCalled, "Expected /api/auth/refresh to have been called");
		assert.ok(
			retryWithNewToken,
			"Expected request to be retried with the rotated access token",
		);
		assert.equal(api.getAccessToken(), "new-rotated-access-token");
		assert.equal(api.getRefreshToken(), "new-rotated-refresh-token");
	} finally {
		globalThis.fetch = originalFetch;
	}
});
