"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

test("Phase 8 OpenAPI specification includes Phase 1-7 endpoints cleanly", () => {
	const specPath = path.resolve(__dirname, "../../backend/src/docs/openapi.json");
	const spec = JSON.parse(fs.readFileSync(specPath, "utf8"));
	const expectedPaths = [
		"/api/health",
		"/api/conversations",
		"/api/conversations/{id}",
		"/api/search",
		"/api/research",
		"/api/research/{id}/tasks",
		"/api/memories",
		"/api/memories/{id}",
		"/api/rag/upload",
		"/api/rag/documents",
		"/api/rag/documents/{id}",
		"/api/tasks/{id}",
		"/api/reminders/{id}",
	];
	for (const p of expectedPaths) {
		assert.ok(spec.paths[p], `Missing OpenAPI path: ${p}`);
	}
});

test("Phase 8 graceful shutdown closes HTTP server and SQLite cleanly on SIGTERM", async () => {
	const serverPath = path.resolve(__dirname, "../../backend/server.js");
	const child = spawn(process.execPath, [serverPath], {
		env: { ...process.env, PORT: "0", NODE_ENV: "test", DATABASE_URL: ":memory:" },
		stdio: ["ignore", "pipe", "pipe"],
	});

	let stdout = "";
	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`Server failed to boot cleanly: ${stdout}`));
		}, 8000);

		child.stdout.on("data", (chunk) => {
			stdout += chunk.toString("utf8");
			if (stdout.includes("Health check:")) {
				clearTimeout(timer);
				resolve();
			}
		});
		child.on("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
	});

	const exitPromise = new Promise((resolve) => {
		child.on("exit", (code, signal) => resolve({ code, signal }));
	});
	child.kill("SIGTERM");

	const result = await exitPromise;
	assert.equal(result.code, 0);
	assert.ok(stdout.includes("Graceful shutdown complete."));
});
