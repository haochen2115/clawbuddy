/**
 * db.ts — SQLite database for clawbuddy
 */

import Database from "better-sqlite3";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const DB_PATH = path.join(os.homedir(), ".clawbuddy", "data", "clawbuddy.db");
let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    initSchema(db);
  }
  return db;
}

export function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}

function initSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_types (
      label TEXT PRIMARY KEY,
      phase TEXT DEFAULT 'collecting',
      task_count INTEGER DEFAULT 0,
      validated_count INTEGER DEFAULT 0,
      failed_count INTEGER DEFAULT 0,
      user_override TEXT DEFAULT NULL,
      mockable BOOLEAN DEFAULT NULL,
      skills_applied TEXT DEFAULT '[]',
      last_evidence_at TEXT,
      first_seen_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      task_label TEXT,
      session_id TEXT,
      requests TEXT,
      model TEXT,
      created_at TEXT
    );

    CREATE TABLE IF NOT EXISTS validations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT,
      task_label TEXT,
      cheap_model TEXT,
      result TEXT,
      reason TEXT,
      skills_used TEXT DEFAULT '[]',
      mock_run_path TEXT,
      timestamp TEXT
    );

    CREATE TABLE IF NOT EXISTS request_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      request_body TEXT,
      response_body TEXT,
      route_target TEXT,
      route_reason TEXT,
      model TEXT,
      timestamp TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_label ON tasks(task_label);
    CREATE INDEX IF NOT EXISTS idx_tasks_session ON tasks(session_id);
    CREATE INDEX IF NOT EXISTS idx_request_log_session ON request_log(session_id);
    CREATE INDEX IF NOT EXISTS idx_validations_label ON validations(task_label);
  `);
}
