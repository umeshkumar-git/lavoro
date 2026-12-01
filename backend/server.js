const app = require("./src/app");
const config = require("./src/config");
const { closeDatabase } = require("./src/db");

const server = app.listen(config.port, "0.0.0.0", () => {
	console.log("-----------------------------------------");
	console.log(`Lavoro is running at http://localhost:${config.port}`);
	console.log(`Health check: http://localhost:${config.port}/api/health`);
	console.log("-----------------------------------------");
});

// Prevent slow-loris / hung requests while permitting SSE research & chat streams
server.requestTimeout = 60_000;
server.headersTimeout = 65_000;

let isShuttingDown = false;
function gracefulShutdown(signal) {
	if (isShuttingDown) return;
	isShuttingDown = true;
	console.log(`\nReceived ${signal}. Closing HTTP server and SQLite gracefully...`);

	const forceExitTimer = setTimeout(() => {
		console.warn("Force closing remaining connections after shutdown timeout.");
		closeDatabase();
		process.exit(1);
	}, 10_000);
	forceExitTimer.unref();

	server.close(() => {
		closeDatabase();
		clearTimeout(forceExitTimer);
		console.log("Graceful shutdown complete.");
		process.exit(0);
	});
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

module.exports = { server, gracefulShutdown };
