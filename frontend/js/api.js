/**
 * Lavoro — API Client & Token Management
 * Handles API URL resolution, session identifiers, JWT token storage,
 * and transparent token refresh on HTTP 401 responses.
 */

const TOKEN_KEY = "lavoro-auth-token";
const REFRESH_KEY = "lavoro-refresh-token";
const SESSION_KEY = "lavoroSessionId";

export const API_URL = getApiUrl();
export const SESSION_ID = getSessionId();

let activeRefreshPromise = null;

export function getApiUrl() {
	if (typeof window === "undefined" || !window.location) {
		return "http://localhost:10000";
	}
	const { hostname, protocol, port } = window.location;
	if (protocol === "file:") return "http://localhost:10000";
	if (hostname === "localhost" || hostname === "127.0.0.1") {
		return port === "10000" ? window.location.origin : "http://localhost:10000";
	}
	if (hostname === "lavoro.umeshshah.in" || hostname === "www.umeshshah.in") {
		return "https://api.lavoro.umeshshah.in";
	}
	return `${protocol}//${hostname}${port ? `:${port}` : ""}`;
}

export function getSessionId() {
	if (typeof localStorage === "undefined") return "lavoro-test-session";
	const existing = localStorage.getItem(SESSION_KEY);
	if (existing) return existing;
	const generated =
		globalThis.crypto?.randomUUID?.() ||
		`lavoro-${Date.now()}-${Math.random().toString(16).slice(2)}`;
	localStorage.setItem(SESSION_KEY, generated);
	return generated;
}

export function getAccessToken() {
	if (typeof localStorage === "undefined") return null;
	return localStorage.getItem(TOKEN_KEY);
}

export function getRefreshToken() {
	if (typeof localStorage === "undefined") return null;
	return localStorage.getItem(REFRESH_KEY);
}

export function setTokens(accessToken, refreshToken) {
	if (typeof localStorage === "undefined") return;
	if (accessToken) {
		localStorage.setItem(TOKEN_KEY, accessToken);
	}
	if (refreshToken) {
		localStorage.setItem(REFRESH_KEY, refreshToken);
	}
}

export function clearTokens() {
	if (typeof localStorage === "undefined") return;
	localStorage.removeItem(TOKEN_KEY);
	localStorage.removeItem(REFRESH_KEY);
}

/**
 * Transparently exchanges the current refresh token for a new token pair.
 * Uses a single in-flight promise to prevent race conditions across parallel requests.
 */
export async function refreshAuthToken() {
	if (activeRefreshPromise) return activeRefreshPromise;

	const currentRefreshToken = getRefreshToken();
	if (!currentRefreshToken) {
		clearTokens();
		return null;
	}

	activeRefreshPromise = (async () => {
		try {
			const res = await fetch(`${API_URL}/api/auth/refresh`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Session-Id": SESSION_ID,
				},
				body: JSON.stringify({ refreshToken: currentRefreshToken }),
			});

			if (!res.ok) {
				clearTokens();
				window.dispatchEvent(new CustomEvent("auth:expired"));
				return null;
			}

			const data = await res.json();
			const accessToken = data?.token || data?.tokens?.accessToken;
			const refreshToken = data?.refreshToken || data?.tokens?.refreshToken;
			if (accessToken) {
				setTokens(accessToken, refreshToken);
				window.dispatchEvent(
					new CustomEvent("auth:refreshed", { detail: { token: accessToken } }),
				);
				return accessToken;
			}

			clearTokens();
			window.dispatchEvent(new CustomEvent("auth:expired"));
			return null;
		} catch {
			clearTokens();
			window.dispatchEvent(new CustomEvent("auth:expired"));
			return null;
		} finally {
			activeRefreshPromise = null;
		}
	})();

	return activeRefreshPromise;
}

export function isTokenExpiringSoon(token, bufferSeconds = 15) {
	if (!token || typeof token !== "string") return false;
	const parts = token.split(".");
	if (parts.length !== 3) return false;
	try {
		const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
		const decoded = JSON.parse(atob(normalized));
		if (typeof decoded?.exp !== "number") return false;
		return decoded.exp * 1000 <= Date.now() + bufferSeconds * 1000;
	} catch {
		return false;
	}
}

/**
 * Authenticated fetch wrapper that automatically attaches session and auth headers,
 * proactively refreshes expiring JWTs before streaming/POST calls,
 * and retries once on HTTP 401 without losing string request bodies.
 */
export async function apiFetch(path, options = {}) {
	const { _isRetry = false, headers: optionHeaders = {}, ...fetchOptions } = options;
	const headers = {
		"X-Session-Id": SESSION_ID,
		Accept: "application/json",
		...optionHeaders,
	};

	let token = getAccessToken();
	if (
		token &&
		!headers.Authorization &&
		!_isRetry &&
		!path.startsWith("/api/auth/") &&
		isTokenExpiringSoon(token) &&
		getRefreshToken()
	) {
		const refreshed = await refreshAuthToken();
		if (refreshed) token = refreshed;
	}

	if (token && !headers.Authorization) {
		headers.Authorization = `Bearer ${token}`;
	}

	let response = await fetch(`${API_URL}${path}`, {
		...fetchOptions,
		headers,
	});

	// If 401 Unauthorized and not already refreshing or executing an auth endpoint
	if (
		response.status === 401 &&
		getRefreshToken() &&
		!_isRetry &&
		!path.startsWith("/api/auth/")
	) {
		const newToken = await refreshAuthToken();
		if (newToken) {
			headers.Authorization = `Bearer ${newToken}`;
			response = await fetch(`${API_URL}${path}`, {
				...fetchOptions,
				headers,
			});
		}
	}

	return response;
}

export async function apiGet(path) {
	const res = await apiFetch(path);
	if (!res.ok) throw new Error(`Request failed with status ${res.status}`);
	return res.json();
}

export async function apiPost(path, body) {
	const res = await apiFetch(path, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
		},
		body: JSON.stringify(body),
	});
	if (!res.ok) throw new Error(`Request failed with status ${res.status}`);
	return res.json();
}

export async function apiDelete(path, body) {
	const options = {
		method: "DELETE",
	};
	if (body) {
		options.headers = { "Content-Type": "application/json" };
		options.body = JSON.stringify(body);
	}
	const res = await apiFetch(path, options);
	if (!res.ok) throw new Error(`Request failed with status ${res.status}`);
	return res.json();
}

export async function apiPatch(path, body) {
	const res = await apiFetch(path, {
		method: "PATCH",
		headers: {
			"Content-Type": "application/json",
		},
		body: JSON.stringify(body),
	});
	if (!res.ok) throw new Error(`Request failed with status ${res.status}`);
	return res.json();
}
