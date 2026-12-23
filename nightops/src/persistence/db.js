// @ts-check
// Persistence: one local SQLite file via Node's built-in node:sqlite (no server, no dependency, no paid service).
// Domain records are validated documents; evidence and transitions are APPEND-ONLY (enforced by triggers, not by convention).
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { MODELS } from "../domain/models.js";

const MIGRATIONS = [
  `CREATE TABLE docs (type TEXT NOT NULL, id TEXT NOT NULL, run_id TEXT, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
     PRIMARY KEY (type, id));
   CREATE INDEX docs_run ON docs(type, run_id);
   CREATE TABLE evidence (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, run_id TEXT, subject_type TEXT NOT NULL, subject_id TEXT NOT NULL,
     kind TEXT NOT NULL, origin TEXT NOT NULL, sha256 TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE INDEX evidence_run ON evidence(run_id);
   CREATE INDEX evidence_subject ON evidence(subject_type, subject_id);
   CREATE TABLE transitions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, machine TEXT NOT NULL, subject_id TEXT NOT NULL, run_id TEXT,
     data TEXT NOT NULL, at TEXT NOT NULL);
   CREATE INDEX transitions_run ON transitions(run_id);
   CREATE TRIGGER evidence_no_update BEFORE UPDATE ON evidence BEGIN SELECT RAISE(ABORT, 'evidence is append-only'); END;
   CREATE TRIGGER evidence_no_delete BEFORE DELETE ON evidence BEGIN SELECT RAISE(ABORT, 'evidence is append-only'); END;
   CREATE TRIGGER transitions_no_update BEFORE UPDATE ON transitions BEGIN SELECT RAISE(ABORT, 'transitions are append-only'); END;
   CREATE TRIGGER transitions_no_delete BEFORE DELETE ON transitions BEGIN SELECT RAISE(ABORT, 'transitions are append-only'); END;`,
];

/** Canonical JSON (sorted keys) so evidence hashes are stable. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
export const sha256 = (v) => createHash("sha256").update(typeof v === "string" ? v : canonical(v)).digest("hex");
export const newId = (prefix) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
export const now = () => new Date().toISOString();

export class Store {
  /** @param {string} file path to the SQLite file, or ":memory:" */
  constructor(file) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.file = file;
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
    const row = /** @type {any} */ (this.db.prepare("SELECT MAX(version) AS v FROM schema_version").get());
    const current = row?.v ?? 0;
    for (let i = current; i < MIGRATIONS.length; i++) this.tx(() => { this.db.exec(MIGRATIONS[i]); this.db.prepare("INSERT INTO schema_version VALUES (?)").run(i + 1); });
  }
  close() { this.db.close(); }

  /** Run fn inside a transaction (nested calls join the outer one). */
  tx(fn) {
    if (this._inTx) return fn();
    this.db.exec("BEGIN IMMEDIATE"); this._inTx = true;
    try { const r = fn(); this.db.exec("COMMIT"); return r; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
    finally { this._inTx = false; }
  }

  // ---- documents ----
  /** Insert a new validated document; fails if it already exists. */
  insert(type, doc) {
    MODELS[type](doc);
    const t = now();
    this.db.prepare("INSERT INTO docs (type, id, run_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(type, docKey(type, doc), doc.runId ?? null, JSON.stringify(doc), t, t);
    return doc;
  }
  /** Insert or replace (only for externally sourced snapshots such as Sonar issues and repositories). */
  upsert(type, doc) {
    MODELS[type](doc);
    const t = now();
    this.db.prepare(`INSERT INTO docs (type, id, run_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(type, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`).run(type, docKey(type, doc), doc.runId ?? null, JSON.stringify(doc), t, t);
    return doc;
  }
  /** Replace an existing document (validated). Used by services after a validated transition. */
  update(type, doc) {
    MODELS[type](doc);
    const r = this.db.prepare("UPDATE docs SET data = ?, updated_at = ? WHERE type = ? AND id = ?").run(JSON.stringify(doc), now(), type, docKey(type, doc));
    if (r.changes !== 1) throw new Error(`${type} ${docKey(type, doc)} not found`);
    return doc;
  }
  get(type, id) {
    const r = /** @type {any} */ (this.db.prepare("SELECT data FROM docs WHERE type = ? AND id = ?").get(type, id));
    return r ? JSON.parse(r.data) : null;
  }
  list(type, { runId } = {}) {
    const rows = runId === undefined
      ? this.db.prepare("SELECT data FROM docs WHERE type = ? ORDER BY rowid").all(type)
      : this.db.prepare("SELECT data FROM docs WHERE type = ? AND run_id = ? ORDER BY rowid").all(type, runId);
    return rows.map((r) => JSON.parse(/** @type {any} */ (r).data));
  }

  // ---- append-only evidence ----
  /** @param {Omit<import("../domain/models.js").Evidence, "id"|"sha256"|"createdAt"> & {id?:string}} e */
  appendEvidence(e) {
    const ev = { ...e, id: e.id ?? newId("ev"), sha256: sha256(e.payload), createdAt: now() };
    MODELS.Evidence(ev);
    this.db.prepare("INSERT INTO evidence (id, run_id, subject_type, subject_id, kind, origin, sha256, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(ev.id, ev.runId ?? null, ev.subjectType, ev.subjectId, ev.kind, ev.origin, ev.sha256, JSON.stringify(ev), ev.createdAt);
    return ev;
  }
  getEvidence(id) { const r = /** @type {any} */ (this.db.prepare("SELECT data FROM evidence WHERE id = ?").get(id)); return r ? JSON.parse(r.data) : null; }
  evidenceFor({ runId, subjectType, subjectId } = {}) {
    const rows = runId
      ? this.db.prepare("SELECT data FROM evidence WHERE run_id = ? ORDER BY seq").all(runId)
      : this.db.prepare("SELECT data FROM evidence WHERE subject_type = ? AND subject_id = ? ORDER BY seq").all(subjectType, subjectId);
    return rows.map((r) => JSON.parse(/** @type {any} */ (r).data));
  }
  /** Re-hash every evidence payload; returns ids whose stored hash no longer matches (tamper check). */
  verifyEvidenceIntegrity() {
    return this.db.prepare("SELECT data FROM evidence ORDER BY seq").all().map((r) => JSON.parse(/** @type {any} */ (r).data))
      .filter((e) => sha256(e.payload) !== e.sha256).map((e) => e.id);
  }

  // ---- append-only transitions ----
  appendTransition(t) {
    MODELS.Transition(t);
    this.db.prepare("INSERT INTO transitions (id, machine, subject_id, run_id, data, at) VALUES (?, ?, ?, ?, ?, ?)").run(t.id, t.machine, t.subjectId, t.runId ?? null, JSON.stringify(t), t.at);
    return t;
  }
  transitionsFor(runId) { return this.db.prepare("SELECT data FROM transitions WHERE run_id = ? ORDER BY seq").all(runId).map((r) => JSON.parse(/** @type {any} */ (r).data)); }
}

const docKey = (type, doc) => type === "SonarIssue" ? doc.key : doc.id;
