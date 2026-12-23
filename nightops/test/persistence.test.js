import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store, sha256 } from "../src/persistence/db.js";
import { ValidationError } from "../src/domain/schema.js";

const repo = { id: "r1", name: "x", provider: "local", defaultBranch: "main", origin: "fixture", createdAt: "2026-12-21T00:00:00.000Z" };
const evDraft = { runId: "run1", subjectType: "run", subjectId: "run1", kind: "system_observation", origin: "fixture", source: "t", summary: "s", payload: { a: 1, b: [2] }, recordedBy: "t" };

test("documents are validated on insert/update; unknown fields and bad enums rejected", () => {
  const s = new Store(":memory:");
  s.insert("Repository", repo);
  assert.throws(() => s.insert("Repository", { ...repo, id: "r2", provider: "gitlab" }), ValidationError);
  assert.throws(() => s.insert("Repository", { ...repo, id: "r3", extra: 1 }), /unknown field/);
  assert.throws(() => s.insert("Repository", repo), /UNIQUE|constraint/i);
  assert.throws(() => s.update("Repository", { ...repo, createdAt: "yesterday" }), /ISO-8601/);
  assert.equal(s.get("Repository", "r1").name, "x");
});

test("evidence and transitions are append-only (UPDATE/DELETE blocked by triggers)", () => {
  const s = new Store(":memory:");
  const e = s.appendEvidence(evDraft);
  assert.equal(e.sha256, sha256({ b: [2], a: 1 }), "hash is over canonical payload");
  assert.throws(() => s.db.prepare("UPDATE evidence SET data = '{}' WHERE id = ?").run(e.id), /append-only/);
  assert.throws(() => s.db.prepare("DELETE FROM evidence").run(), /append-only/);
  s.appendTransition({ id: "t1", machine: "run", subjectId: "run1", runId: "run1", from: "queued", to: "running", evidenceIds: [e.id], actor: "t", at: e.createdAt });
  assert.throws(() => s.db.prepare("DELETE FROM transitions").run(), /append-only/);
  assert.throws(() => s.db.prepare("UPDATE transitions SET at = 'x'").run(), /append-only/);
});

test("evidence tampering is detected by re-hashing", () => {
  const s = new Store(":memory:");
  const e = s.appendEvidence(evDraft);
  assert.deepEqual(s.verifyEvidenceIntegrity(), []);
  s.db.exec("DROP TRIGGER evidence_no_update"); // simulate an attacker with raw DB access
  s.db.prepare("UPDATE evidence SET data = ? WHERE id = ?").run(JSON.stringify({ ...e, payload: { a: 999 } }), e.id);
  assert.deepEqual(s.verifyEvidenceIntegrity(), [e.id]);
});

test("file database persists across reopen; transactions roll back on error", () => {
  const dir = mkdtempSync(join(tmpdir(), "nightops-db-"));
  try {
    const f = join(dir, "n.db");
    let s = new Store(f);
    s.insert("Repository", repo);
    assert.throws(() => s.tx(() => { s.insert("Repository", { ...repo, id: "r9" }); throw new Error("boom"); }), /boom/);
    s.close();
    s = new Store(f);
    assert.equal(s.list("Repository").length, 1, "committed row kept, rolled-back row absent");
    assert.equal(s.db.prepare("SELECT MAX(version) v FROM schema_version").get().v, 1);
    s.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
