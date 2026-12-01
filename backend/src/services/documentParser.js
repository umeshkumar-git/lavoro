const path = require("node:path");
const zlib = require("node:zlib");

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_DECOMPRESSED_BYTES = 10 * 1024 * 1024; // 10 MB anti-zip-bomb limit
const ALLOWED_EXTENSIONS = new Set([".txt", ".md", ".markdown", ".pdf", ".docx"]);

function sanitizeFilename(rawName = "document.txt") {
	const base = path.basename(String(rawName || "document.txt")).replace(/[^a-zA-Z0-9._-]/g, "_");
	return base.slice(0, 140) || "document.txt";
}

function decodeXmlEntities(xml = "") {
	return xml
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&");
}

/**
 * Extracts text from a DOCX ZIP archive (word/document.xml) using built-in node:zlib.
 */
function extractTextFromDocxBuffer(buffer) {
	if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) {
		throw Object.assign(new Error("Invalid DOCX archive header."), { statusCode: 400 });
	}

	let offset = 0;
	while (offset + 30 <= buffer.length) {
		const sig = buffer.readUInt32LE(offset);
		if (sig !== 0x04034b50) break;

		const compression = buffer.readUInt16LE(offset + 8);
		const compressedSize = buffer.readUInt32LE(offset + 18);
		const fileNameLen = buffer.readUInt16LE(offset + 26);
		const extraLen = buffer.readUInt16LE(offset + 28);
		const nameStart = offset + 30;
		const dataStart = nameStart + fileNameLen + extraLen;
		const entryName = buffer.slice(nameStart, nameStart + fileNameLen).toString("utf8");

		if (dataStart + compressedSize > buffer.length) break;
		const payload = buffer.slice(dataStart, dataStart + compressedSize);

		if (entryName === "word/document.xml") {
			let xmlStr;
			if (compression === 0) {
				xmlStr = payload.toString("utf8");
			} else if (compression === 8) {
				try {
					xmlStr = zlib
						.inflateRawSync(payload, { maxOutputLength: MAX_DECOMPRESSED_BYTES })
						.toString("utf8");
				} catch {
					throw Object.assign(
						new Error("DOCX document stream is corrupted or exceeds safe decompression limit."),
						{ statusCode: 400 },
					);
				}
			} else {
				throw Object.assign(new Error("Unsupported DOCX compression method."), { statusCode: 400 });
			}

			const paragraphs = xmlStr
				.replace(/<\/w:p>/g, "\n")
				.replace(/<[^>]+>/g, " ");
			return decodeXmlEntities(paragraphs).replace(/[ \t]+/g, " ").replace(/\n+/g, "\n").trim();
		}

		offset = dataStart + compressedSize;
	}

	throw Object.assign(new Error("DOCX file does not contain word/document.xml."), { statusCode: 400 });
}

/**
 * Extracts readable text from a PDF buffer using built-in zlib decompression
 * and PDF literal text operators.
 */
function extractTextFromPdfBuffer(buffer) {
	if (!Buffer.isBuffer(buffer) || !buffer.slice(0, 5).toString("ascii").startsWith("%PDF-")) {
		throw Object.assign(new Error("Invalid PDF header signature."), { statusCode: 400 });
	}

	const rawLatin = buffer.toString("latin1");
	const chunks = [];

	// Extract FlateDecode streams if present
	const streamRegex = /stream[\r\n]+([\s\S]*?)[\r\n]*endstream/g;
	let match;
	while ((match = streamRegex.exec(rawLatin)) !== null) {
		const streamBytes = Buffer.from(match[1], "latin1");
		let textCandidate;
		try {
			textCandidate = zlib
				.inflateSync(streamBytes, { maxOutputLength: MAX_DECOMPRESSED_BYTES })
				.toString("utf8");
		} catch {
			textCandidate = match[1];
		}
		const literalRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj|\[([\s\S]*?)\]\s*TJ/g;
		let lit;
		while ((lit = literalRegex.exec(textCandidate)) !== null) {
			if (lit[1]) {
				chunks.push(lit[1].replace(/\\([()\\])/g, "$1"));
			} else if (lit[2]) {
				const inner = lit[2].match(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g) || [];
				chunks.push(inner.map((s) => s.slice(1, -1).replace(/\\([()\\])/g, "$1")).join(""));
			}
		}
	}

	// Fallback: direct literal PDF text outside compressed streams
	if (chunks.length === 0) {
		const directLiterals = rawLatin.match(/\(([^()\\]{3,}(?:\\.[^()\\]*)*)\)\s*Tj/g) || [];
		for (const item of directLiterals) {
			const cleaned = item.replace(/\)\s*Tj$/, "").slice(1).replace(/\\([()\\])/g, "$1");
			chunks.push(cleaned);
		}
	}

	const extracted = chunks.join(" ").replace(/\s+/g, " ").trim();
	if (!extracted) {
		throw Object.assign(
			new Error("Unable to extract readable text from PDF document (may be scanned images without embedded text)."),
			{ statusCode: 422 },
		);
	}
	return extracted;
}

function parseUploadedDocument({ filename, buffer }) {
	const safeName = sanitizeFilename(filename);
	const ext = path.extname(safeName).toLowerCase();

	if (!ALLOWED_EXTENSIONS.has(ext)) {
		throw Object.assign(
			new Error(`Unsupported file format "${ext}". Allowed: PDF, DOCX, TXT, MD.`),
			{ statusCode: 400 },
		);
	}

	if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
		throw Object.assign(new Error("Uploaded file cannot be empty."), { statusCode: 400 });
	}

	if (buffer.length > MAX_UPLOAD_BYTES) {
		throw Object.assign(new Error("Uploaded file exceeds the 5 MB size limit."), { statusCode: 413 });
	}

	let text = "";
	if (ext === ".txt" || ext === ".md" || ext === ".markdown") {
		text = buffer.toString("utf8").trim();
	} else if (ext === ".pdf") {
		text = extractTextFromPdfBuffer(buffer);
	} else if (ext === ".docx") {
		text = extractTextFromDocxBuffer(buffer);
	}

	if (!text) {
		throw Object.assign(new Error("Extracted document text is empty."), { statusCode: 400 });
	}

	return {
		filename: safeName,
		fileType: ext.slice(1),
		sizeBytes: buffer.length,
		text,
	};
}

module.exports = {
	MAX_UPLOAD_BYTES,
	ALLOWED_EXTENSIONS,
	sanitizeFilename,
	parseUploadedDocument,
	extractTextFromDocxBuffer,
	extractTextFromPdfBuffer,
};
