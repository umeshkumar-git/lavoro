const app = require("./src/app");
const config = require("./src/config");
const logger = require("./src/config/logger");
const telemetry = require("./src/config/telemetry");
const { closeDatabase } = require("./src/db");

const server = app.listen(config.port, "0.0.0.0", () => {
	const actualPort = server.address()?.port ?? config.port;
	console.log("-----------------------------------------");
	console.log(`Lavoro is running at http://localhost:${actualPort}`);
	console.log(`Health check: http://localhost:${actualPort}/api/health`);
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

	server.close(async () => {
		closeDatabase();
		try {
			await telemetry.shutdown();
		} catch (error) {
			logger.warn({ err: error }, "Telemetry shutdown encountered an error.");
		}
		clearTimeout(forceExitTimer);
		console.log("Graceful shutdown complete.");
		process.exit(0);
	});
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

module.exports = { server, gracefulShutdown };
