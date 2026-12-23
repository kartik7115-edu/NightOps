# NightOps M1-B report (2026-12-22)

## 1. Implemented
- **Local SonarQube adapter (read-only):**
  - GET only, paginated, refuses truncated (>10 000) result sets.
  - Typed errors: unavailable, auth, forbidden, not_found, rate_limited (bounded retries with Retry-After), http, malformed, too_many, no_analysis.
  - The token is non-enumerable and redacted from errors, logs and evidence.
  - Verification requires an analysis whose `projectVersion` equals the tested working-tree hash. Retrieving issues never counts as verification.
- **Omega workflow** (`src/workflow/`): investigate → plan → develop (Tirion) → test (frozen hardened launcher) → reanalysis → verify → dry-run PR proposal → `needs_review`.
  - Each stage is a non-idempotent Omega tool step with the mandatory journal (fail-closed).
  - Every state change goes through `RunService` with evidence.
- **Five distinct trust rungs** (`verificationLadder`):
  - AI-generated: the observed working-copy diff, not the model's claim.
  - Container-executed: hardened per `docker inspect`.
  - Tests passed.
  - SonarQube-confirmed.
  - Human-approved.
- **Recovery** (D5 pattern):
  - `resolve` refuses while a host, Tirion process or container is live.
  - Reconciles from `result.json`, the launcher audit, container labels and done markers.
  - Settles unknown outcomes as failed.
  - Single-use human `retry` / `resume` / `unblock` decisions.
  - Never uses `latest` or `prune`, and never re-runs a thread.
- **Scope guard:** the developer may change only the planned file. Edits to test files or other files fail the run before testing.
- **API:** `GET /api/source`, `GET|POST /api/runs/:id/workflow`, and `verificationLadder` in the run detail. Fixture mode is preserved.

## 2. Files
**Added:**
- `src/workflow/{context,stages,host}.js`
- `src/config/secrets.js`
- `src/util/treehash.js`
- `scripts/{secret.ps1,sonar-local.mjs}`
- `fixtures/repos/sample-service/**` (labelled synthetic sample)
- `test/workflow.test.js`
- `evidence/m1b/*`
- `M1B_REPORT.md`

**Modified:**
- `src/domain/{states,models}.js`
- `src/services/{runs,app}.js`
- `src/adapters/{sonarqube,ports}.js`
- `src/adapters/fixtures/index.js`
- `src/persistence/db.js` (exposes the file path)
- `src/api/server.js`
- `src/main.js`
- `fixtures/{sample-repository.json,demo.js}`
- `test/{states,runs,adapters,api}.test.js`
- `README.md`

No frontend directory, M0 file or Workshop360 path was touched.

## 3. M0 interfaces reused (unchanged)
- `m0d/d25/lib25.mjs`: `runTirion`, `preflight`, `MODEL` pinning, allow-list `tirionEnv`, `mcpClient`.
- `m0d/d25/launcher/nsdocker-mcp.mjs` (with `m0c/docker.mjs`), for both Tirion's tool and the test stage.
- The D5 guarded-recovery sequence, ported 1:1 because `d5-supervisor.mjs` runs on import:
  - `requireToolJournal`
  - `FileWorkflowRunStore` with sync durability
  - `resumeWorkflow` + `continueWorkflowRunRecord`
  - journal resolution through `FileOmegaDurableTaskJournalStore`
- One addition: when a host was killed there is no `failed` checkpoint. The host then lets Omega refuse the operator-failed node, which produces that checkpoint.
  - The host verifies that no step executed during this pass and stops otherwise.
  - The retry then continues from the failed checkpoint, as in D5's timeout scenario.

## 4. SonarQube
- **Version:** Community Build 26.12.0.136340, pinned by digest.
- **Exposure:** published on 127.0.0.1:9000 only.
  - Capabilities dropped, no-new-privileges, telemetry and update centre off.
  - The scanner runs on an `--internal` network with a read-only root, no capabilities, and the token passed via the environment.
- **Access:** forced authentication, private projects. NightOps reads with a reader-user token; the scanner uses a separate analysis token. Both are stored with DPAPI and never printed.
- **Status:** UP and connected. Baseline `nightops-sample-service` (version = source tree hash) has 5 real issues.
- **Re-analysis is operator-coordinated:** NightOps writes the scan command and waits.
  - Letting NightOps run the scanner would create a second Docker execution path that holds a credential. I did not build that.

## 5. Tests (exact results)
- `npm test`: **53 tests, 52 pass, 0 fail, 1 skipped**. The skipped test is the Docker IT, which is opt-in. The suite includes:
  - 10 workflow tests running the real Omega host in child processes;
  - Sonar pagination and failure modes, redaction, fixture/live separation;
  - single-use decisions, kill → resolve → retry/resume, reanalysis timeout, dry-run PR.
- `npm run test:docker`: **1/1 pass** (real hardened container; container removed).
- M0 regression `node m0d/d25/d4-mcp-direct.mjs m1b-regress`: **30 passed, 0 failed**. The tag is new, so no earlier evidence was overwritten.
- **Live end-to-end** run `run_5074fa601dac4a458a55` on real SonarQube issue S6679 (`src/money.js:5`):
  - Tirion on gemini-3.5-flash-lite: 4 requests; the fix was `percent !== percent` → `Number.isNaN(percent)`.
  - Hardened test container: 7/7 passed.
  - Operator re-analysis `6c738c14…`: issue resolved, 0 new issues.
  - Result: `sonar_verified`, `needs_review`, dry-run PR proposed.
  - Evidence integrity: OK. Secret scan of the evidence: clean.
  - Evidence files: `evidence/m1b/live-run-*`.

## 6. Frozen M0 integrity
`sha256sum -c` on the 56-file baseline: **all unchanged**, checked before and after all runs. No leftover `nightshift.m0d` containers.

## 7. Security limitations / blockers
- **SonarQube re-analysis needs an operator.** Automating it requires approving a NightOps-run scanner container that holds the analysis token.
- **Live Tirion processes are detected by command line** (session id), not by a recorded PID, because `lib25.runTirion` does not expose the PID.
- **Containers may survive a killed host** (D5 finding). `resolve` waits for them and never kills them.
- **Recorded `resume` decisions survive a refusal.** When `resume` is refused (unknown outcome), the decision stays recorded and a new `retry` decision is needed. Exactly-once execution is not claimed.
- **Retried tests need a human decision.** A docker test attempt interrupted mid-run is always held as failed and needs a `retry`.
- **The live repository is the labelled synthetic sample** (`codeProvenance: fixture-sample`). Its issues are real SonarQube results. Workshop360 has not been accessed.

## 8. Next smallest milestone
**M1-C: one unattended overnight batch on the sample.** A scheduler queues 2–3 issues sequentially through `host.js`, plus a user-approved decision on automating the scanner, then a morning report. Still dry-run PRs only.
