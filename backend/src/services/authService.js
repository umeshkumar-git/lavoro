const crypto = require("node:crypto");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const config = require("../config");
const { getDb } = require("../db");
const { findByEmail, findById } = require("../repositories/userRepository");

function hashToken(token) {
	return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function getRequiredDb() {
	const db = getDb();
	if (!db) {
		throw Object.assign(
			new Error(
				"Database connection is not available for refresh token operations.",
			),
			{ statusCode: 500 },
		);
	}
	return db;
}

function generateTokenPair(user) {
	const payload = {
		sub: user.id,
		email: user.email,
		role: user.role,
	};

	const accessToken = jwt.sign(payload, config.jwt.secret, {
		expiresIn: config.jwt.accessTtl,
	});
	const refreshToken = jwt.sign(
		{ ...payload, type: "refresh", jti: crypto.randomUUID() },
		config.jwt.secret,
		{ expiresIn: config.jwt.refreshTtl },
	);

	return { accessToken, refreshToken };
}

function verifyToken(token) {
	if (!token) {
		throw Object.assign(new Error("Authentication token is required."), {
			statusCode: 401,
		});
	}

	try {
		return jwt.verify(token, config.jwt.secret);
	} catch {
		throw Object.assign(new Error("Invalid or expired token."), {
			statusCode: 401,
		});
	}
}

async function loginUser({ email, password }) {
	const user = findByEmail(email);
	if (!user) {
		throw Object.assign(new Error("Invalid email or password."), {
			statusCode: 401,
		});
	}

	const passwordMatches = await bcrypt.compare(password, user.password);
	if (!passwordMatches) {
		throw Object.assign(new Error("Invalid email or password."), {
			statusCode: 401,
		});
	}

	const tokens = generateTokenPair(user);
	const db = getRequiredDb();

	const familyId = crypto.randomUUID();
	const tokenId = crypto.randomUUID();
	const tokenHash = hashToken(tokens.refreshToken);
	const decoded = jwt.decode(tokens.refreshToken);
	const expiresAt =
		decoded && decoded.exp
			? new Date(decoded.exp * 1000).toISOString()
			: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
	const createdAt = new Date().toISOString();

	db.prepare(
		`
		INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at, revoked_at, created_at)
		VALUES (?, ?, ?, ?, ?, NULL, ?)
	`,
	).run(tokenId, user.id, tokenHash, familyId, expiresAt, createdAt);

	return {
		user: {
			id: user.id,
			email: user.email,
			name: user.name,
			role: user.role,
		},
		tokens,
	};
}

function rotateRefreshToken(refreshToken) {
	const payload = verifyToken(refreshToken);
	if (payload.type !== "refresh") {
		throw Object.assign(new Error("Invalid refresh token type."), {
			statusCode: 401,
		});
	}

	const db = getRequiredDb();
	const tokenHash = hashToken(refreshToken);

	const row = db
		.prepare("SELECT * FROM refresh_tokens WHERE token_hash = ?")
		.get(tokenHash);

	if (!row) {
		throw Object.assign(new Error("Refresh token is not recognized."), {
			statusCode: 401,
		});
	}

	if (row.revoked_at !== null) {
		db.prepare(
			`
			UPDATE refresh_tokens
			SET revoked_at = ?
			WHERE family_id = ? AND revoked_at IS NULL
		`,
		).run(new Date().toISOString(), row.family_id);

		throw Object.assign(
			new Error(
				"Refresh token reuse detected. All sessions in this family have been revoked.",
			),
			{ statusCode: 401 },
		);
	}

	if (new Date(row.expires_at).getTime() <= Date.now()) {
		throw Object.assign(new Error("Refresh token has expired."), {
			statusCode: 401,
		});
	}

	const user = findById(row.user_id);
	if (!user) {
		throw Object.assign(new Error("User no longer exists."), {
			statusCode: 401,
		});
	}

	const nextPair = generateTokenPair(user);
	const nextDecoded = jwt.decode(nextPair.refreshToken);
	const nextExpiresAt =
		nextDecoded && nextDecoded.exp
			? new Date(nextDecoded.exp * 1000).toISOString()
			: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
	const nextTokenHash = hashToken(nextPair.refreshToken);
	const now = new Date().toISOString();

	const rotateTx = db.transaction(() => {
		db.prepare(
			`
			UPDATE refresh_tokens
			SET revoked_at = ?
			WHERE id = ?
		`,
		).run(now, row.id);

		db.prepare(
			`
			INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at, revoked_at, created_at)
			VALUES (?, ?, ?, ?, ?, NULL, ?)
		`,
		).run(
			crypto.randomUUID(),
			user.id,
			nextTokenHash,
			row.family_id,
			nextExpiresAt,
			now,
		);
	});
	rotateTx();

	return nextPair;
}

function revokeRefreshTokenFamily(refreshToken) {
	if (!refreshToken) return false;
	try {
		const db = getRequiredDb();
		const tokenHash = hashToken(refreshToken);
		const row = db
			.prepare("SELECT * FROM refresh_tokens WHERE token_hash = ?")
			.get(tokenHash);

		if (!row) {
			return false;
		}

		db.prepare(
			`
			UPDATE refresh_tokens
			SET revoked_at = ?
			WHERE family_id = ? AND revoked_at IS NULL
		`,
		).run(new Date().toISOString(), row.family_id);

		return true;
	} catch {
		return false;
	}
}

function cleanupExpiredTokens() {
	const db = getDb();
	if (!db) return 0;
	try {
		const now = new Date().toISOString();
		const info = db
			.prepare("DELETE FROM refresh_tokens WHERE expires_at <= ?")
			.run(now);
		return info.changes;
	} catch {
		return 0;
	}
}

try {
	cleanupExpiredTokens();
} catch {
	/* startup cleanup ignored if db uninitialized */
}

const cleanupInterval = setInterval(
	() => {
		try {
			cleanupExpiredTokens();
		} catch {
			/* periodic cleanup error ignored */
		}
	},
	60 * 60 * 1000,
);

if (cleanupInterval.unref) {
	cleanupInterval.unref();
}

function getUserFromToken(token) {
	const payload = verifyToken(token);
	return findById(payload.sub);
}

function clearRefreshTokens() {
	const db = getDb();
	if (db) {
		db.prepare("DELETE FROM refresh_tokens").run();
	}
}

module.exports = {
	cleanupExpiredTokens,
	clearRefreshTokens,
	generateTokenPair,
	getUserFromToken,
	hashToken,
	loginUser,
	revokeRefreshTokenFamily,
	rotateRefreshToken,
	verifyToken,
};
