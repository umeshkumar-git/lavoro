CREATE TABLE IF NOT EXISTS research_reports (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    user_id TEXT,
    conversation_id TEXT,
    objective TEXT NOT NULL,
    sub_questions_json TEXT NOT NULL,
    queries_json TEXT NOT NULL,
    sources_json TEXT NOT NULL,
    report_markdown TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'completed',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_research_reports_session_updated
    ON research_reports(session_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_research_reports_user_updated
    ON research_reports(user_id, updated_at DESC);
