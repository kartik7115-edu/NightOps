# NightOps backend

API server, run and batch services, Omega workflow host and adapters. For the overview, prerequisites, live-mode setup
and security model, see the [root README](../README.md).

- **Runtime:** Node.js ≥ 24, Windows 11. SQLite via the built-in `node:sqlite`, so this package has no npm dependencies
  of its own.
- **Omega:** the workflow host imports Omega (`@future-agi/omega-core` 1.4.0) from the **repository root**. Run
  `npm install` in the root folder first.
- **Frozen M0 boundary:** live adapters drive the frozen M0 harness in `../m0c` and `../m0d/d25` read-only (see
  `src/adapters/m0.js`).

Commands below are for Windows PowerShell, run from this folder.

```powershell
npm test                              # unit, API, workflow, batch and review tests (fixture adapters; no Docker, no model)
npm run test:docker                   # real hardened launcher + docker inspect (needs Docker + the pinned image; no model)
$env:NIGHTOPS_DEMO = "1"; npm start   # fixture mode on http://127.0.0.1:8787 with demo runs
```

Live mode (after the setup in the root README):

```powershell
$env:NIGHTOPS_MODE = "live"
$env:NIGHTOPS_SONAR_URL = "http://127.0.0.1:9000"
$env:NIGHTOPS_OPERATOR_LABEL = "night-desk (operator)"
npm start
```

Environment variables are listed in the [configuration reference](../README.md#configuration-reference). Runtime data
(databases, run journals, host logs, batch files) is written to `data/`, which git ignores.

## API (JSON; lists are `{ items, count }`; errors are `{ error: { code, message } }`)

POSTs must be `application/json`, and browser origins must be on the allow-list. The server binds to 127.0.0.1 only.
**Actor:** every write is recorded under the server-side `NIGHTOPS_OPERATOR_LABEL`. Any `actor` field sent by a client is
ignored (decision responses report `clientActorIgnored`). This is a label, not authentication.

| Method | Path | Notes |
|---|---|---|
| GET | /api/health | mode, adapters, evidence integrity |
| GET | /api/source | mode, repositories (`origin`, `codeProvenance`), SonarQube reachability, GitHub dry-run flag |
| GET | /api/repositories, /api/repositories/:id | |
| POST | /api/repositories/:id/sync-issues | read-only pull from SonarQube |
| GET | /api/issues?repositoryId&severity&type&status, /api/issues/:key | |
| GET/POST | /api/runs | POST `{repositoryId, issueKey, rationale?, model?}` creates a **queued** run (does not execute) |
| GET | /api/runs/:id | run, stages, attempts, evidence (with `trust`), transitions, decisions, `verificationLadder` |
| GET | /api/runs/:id/workflow | host phases and outcomes, pending retry/resume/unblock decisions, re-analysis request |
| POST | /api/runs/:id/workflow | `{phase: run\|resolve\|guarded}` starts the Omega host for that phase; the host enforces every guard |
| POST | /api/runs/:id/decisions | `{decision, reason, expectedStatus?, subjectType?, subjectId?}`, see [Human review](#human-review) |
| POST | /api/pull-requests/:id/create | requires a recorded human approval; the GitHub adapter is dry-run (creates nothing) |
| GET/POST | /api/batches, GET /api/batches/:id, POST /api/batches/:id/start | see [Overnight batch](#overnight-batch) |
| GET/POST | /api/batches/:id/report[?format=markdown] | Morning Report for a batch |
| GET | /api/review-queue | runs awaiting a human decision |
| GET/POST | /api/reports, GET /api/reports/:id[?format=markdown] | |

SonarQube failures return `503 sonar_unavailable|sonar_rate_limited` (with `Retry-After`), `502 sonar_auth|sonar_forbidden|sonar_malformed|…`,
or `409 sonar_no_analysis|sonar_stale_analysis`. Messages are fixed and never include tokens, URLs or upstream text.

## Local SonarQube (Community Build, localhost only)

```powershell
node scripts/sonar-local.mjs up        # pinned image, 127.0.0.1:9000 only, internal scanner network
node scripts/sonar-local.mjs init      # random admin password, private projects, forced auth, read-only reader token
node scripts/sonar-local.mjs analyze fixtures/repos/sample-service nightops-sample-service   # baseline
node scripts/sonar-local.mjs status
node scripts/sonar-local.mjs down
```

Secrets are stored with Windows DPAPI under `%LOCALAPPDATA%\NightOps\secrets` (`scripts/secret.ps1 set|get|has <name>`),
never in repository files.

## Workflow host (Omega)

```powershell
node src/workflow/host.js run --run <runId> --mode live
node src/workflow/host.js inspect --run <runId> --mode live      # also: resolve | guarded | journal
```

The host reads `NIGHTOPS_MODE`, `NIGHTOPS_DB` and `NIGHTOPS_SONAR_URL` from the environment (or `--mode` / `--db`).
Normally the API starts it (`POST /api/runs/:id/workflow`).

- **Stages:** investigate → plan → develop (Tirion) → test (hardened launcher) → reanalysis → verify → pull_request
  (dry-run proposal) → needs_review. At reanalysis the host waits for an operator scan of the tested tree; the command
  is in `data/runs/<runId>/reanalysis-request.json`.
- **Recovery:** `resolve` refuses while a host, Tirion or container is still live. After it, a human records `retry`
  (a new attempt from a pristine copy) or `resume` (only when the interrupted step was proven complete; Omega replays
  its journaled result). Never `latest`, never `prune`.
- **Exit codes:** 2 usage, 3 no journal, 4 refused (e.g. run not queued or held), 5 guard refusal, 6 no checkpoint,
  7 still live, 8 refusal check failed.

## Overnight batch

A batch has 2–3 issues, processed strictly one after another. Each run goes through the unchanged Omega host (`host.js run`).

```
POST /api/batches {repositoryId, issueKeys:[2..3], rationale}   # creates the runs (queued)
POST /api/batches/:id/start                                     # start, or continue a paused batch
node src/workflow/batch.js start|continue --batch <batchId> --mode live
GET  /api/batches/:id        # runs, current run, operatorActions (sonar_scan command, reconcile, decide, review)
GET  /api/batches/:id/report[?format=markdown]  ·  POST /api/batches/:id/report   # Morning Report from persisted records
```

- **When the next run starts:** only after the previous one is settled (succeeded, failed, cancelled, needs_review or
  blocked) and nothing of it is live. Otherwise the batch **pauses** (exit 10). It also pauses on a held run. To recover:
  `host.js inspect` → `resolve` → record a fresh `retry` → `host.js guarded` → `batch.js continue`.
- **One at a time:** only one batch runner and no other workflow host may run at once (refused, exit 4). This is why
  tests run their files serially.
- **SonarQube scans stay operator-triggered.** The runner prints `OPERATOR_ACTION_REQUIRED` with the exact
  `sonar-local.mjs analyze` command (also written to `data/batches/<id>/operator-action.json`). Verification needs an
  analysis whose version is the tested tree hash and which is also the project's latest analysis.

## Human review

`POST /api/runs/:id/decisions {decision, reason, expectedStatus?}`. Every decision is evidence-backed and applied
atomically by `RunService.applyRunDecision`.

| decision | applies to | effect |
|---|---|---|
| approve | needs_review | → succeeded; fix → human_approved if SonarQube-confirmed |
| reject | needs_review, blocked | → failed; fix → rejected; open PR proposal → rejected |
| request_changes | needs_review | → blocked (changes requested); PR proposal rejected; evidence and attempts kept; **nothing executes** |
| retry | blocked, indeterminate | after request_changes: run closed (cancelled, superseded) and a new **queued** follow-up run created; otherwise made available to `host.js guarded` |
| resume | indeterminate, or a held run | releases a hold; for indeterminate runs, made available to `host.js guarded` (replay only) |
| hold | queued, blocked, indeterminate, needs_review | no transition; host `run`/`guarded` and the batch refuse until resume or retry |
| unblock / cancel | blocked / queued, blocked, needs_review, indeterminate | |

- **Stale and superseded decisions:** any new run decision voids older unused retry, resume or unblock decisions.
  `expectedStatus` rejects a stale decision (409).
- **PR decisions:** `{subjectType: "pr", subjectId, decision: approve|reject}`. Creation stays dry-run.
- **Report history:** batch reports are always new records linked by `previousReportId`. Earlier reports are never rewritten.
