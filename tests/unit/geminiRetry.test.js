const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
	callGemini,
	isTransientError,
	USER_FACING_ERROR_MESSAGE,
	FALLBACK_EMPTY_MESSAGE,
} = require("../../backend/src/services/geminiService");

test("Gemini Service: isTransientError correctly classifies error statuses", () => {
	assert.equal(isTransientError({ status: 400 }), false);
	assert.equal(isTransientError({ statusCode: 401 }), false);
	assert.equal(isTransientError({ status: 403 }), false);

	assert.equal(isTransientError({ status: 429 }), true);
	assert.equal(isTransientError({ status: 500 }), true);
	assert.equal(isTransientError({ statusCode: 503 }), true);
	assert.equal(isTransientError({ code: "ECONNRESET" }), true);
	assert.equal(isTransientError({ code: "ETIMEDOUT" }), true);
	assert.equal(isTransientError(new Error("fetch failed")), true);
});

test("Gemini Service: 1. Success case returns valid text and attempts = 1", async () => {
	let callCount = 0;
	const mockGemini = async () => {
		callCount++;
		return {
			response: {
				text: () => "Here is your customized morning briefing.",
			},
		};
	};

	const result = await callGemini(mockGemini, { baseDelay: 10 });
	assert.equal(result.success, true);
	assert.equal(result.text, "Here is your customized morning briefing.");
	assert.equal(result.isFallback, false);
	assert.equal(result.attempts, 1);
	assert.equal(callCount, 1);
});

test("Gemini Service: 2. Transient failure (503) succeeds on retry", async () => {
	let callCount = 0;
	const mockGemini = async () => {
		callCount++;
		if (callCount === 1) {
			const err = new Error("Service Unavailable");
			err.status = 503;
			throw err;
		}
		return {
			response: {
				text: () => "Generated after transient error recovery.",
			},
		};
	};

	const result = await callGemini(mockGemini, { baseDelay: 10 });
	assert.equal(result.success, true);
	assert.equal(result.text, "Generated after transient error recovery.");
	assert.equal(result.isFallback, false);
	assert.equal(result.attempts, 2);
	assert.equal(callCount, 2);
});

test("Gemini Service: 3. Permanent 400 Bad Request does not retry and returns safe user message", async () => {
	let callCount = 0;
	const mockGemini = async () => {
		callCount++;
		const err = new Error("Invalid request payload argument: secret_key_abc123");
		err.status = 400;
		throw err;
	};

	const result = await callGemini(mockGemini, { baseDelay: 10, maxRetries: 2 });
	assert.equal(result.success, false);
	assert.equal(result.text, USER_FACING_ERROR_MESSAGE);
	assert.equal(result.isFallback, true);
	// Must not retry 400 error!
	assert.equal(result.attempts, 1);
	assert.equal(callCount, 1);
	// Never expose API keys or raw error messages to caller
	assert.equal(result.text.includes("secret_key"), false);
});

test("Gemini Service: 4. Timeout triggers AbortController and returns fallback message", async () => {
	const mockGeminiHangs = async ({ signal }) => {
		return new Promise((resolve, reject) => {
			const onAbort = () => {
				const err = new Error("The operation was aborted");
				err.name = "AbortError";
				reject(err);
			};
			if (signal.aborted) return onAbort();
			signal.addEventListener("abort", onAbort);
		});
	};

	const result = await callGemini(mockGeminiHangs, {
		timeoutMs: 50,
		maxRetries: 1,
		baseDelay: 10,
	});

	assert.equal(result.success, false);
	assert.equal(result.text, USER_FACING_ERROR_MESSAGE);
	assert.equal(result.isFallback, true);
});

test("Gemini Service: 5. Empty or malformed response returns fallback message and logs", async () => {
	let callCount = 0;
	const mockGeminiEmpty = async () => {
		callCount++;
		return {
			response: {
				text: () => "   ",
			},
		};
	};

	const result = await callGemini(mockGeminiEmpty, { baseDelay: 10 });
	assert.equal(result.success, true);
	assert.equal(result.text, FALLBACK_EMPTY_MESSAGE);
	assert.equal(result.isFallback, true);
	assert.equal(callCount, 1);
});
