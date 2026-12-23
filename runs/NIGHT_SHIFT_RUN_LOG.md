# NightOps — Night Shift run log

This log records only work that is evidenced in NightOps records, SonarQube, Tirion and container records, and test output.
Every timestamp is copied from its source. Times are given in UTC (`Z`), with India Standard Time (IST, UTC+05:30) in brackets.
Durations are differences between two recorded timestamps.

## Summary

| Item | Result |
|---|---|
| Six-hour unattended run | **Not achieved.** No six-hour run took place, unattended or otherwise. |
| Genuine live runs | **4 executed** (real Gemini model through Tirion, hardened Docker tests, real local SonarQube). One more follow-up run was created and is still `queued`; it never executed. |
| Batches | **1** live batch of 3 runs. The other live run was a single run outside any batch. |
| SonarQube-verified issue resolutions | **4 of 4.** All four target issues disappeared in re-analysis with 0 new issues. However, only 3 changes were accepted by the human reviewer; the S905 change was rejected as inadequate. |
| Fixes accepted by the human reviewer | **3 of 4** (S6679, S7773, S1534). The S905 fix was sent back with "request changes". |
| Tests | Every run: **7/7** sample-repo tests passed inside the hardened container. Re-run on 2026-12-23: backend **66/67 passed, 0 failed, 1 skipped** (the opt-in Docker test), frontend **68/68** passed, TypeScript check passed. |
| SonarQube | **Live runs:** local SonarQube Community Build only, with 3 baseline analyses and 5 re-analyses of agent-changed code. **Repository:** later SonarQube Cloud analyses of `main`, run by GitHub Actions with secretless OIDC, at commits `58fb68d` and `afcdbdc`; both Quality Gates **passed** (operator-confirmed, see [SonarQube Cloud](#sonarqube-cloud-later-separate-analysis)). The two are separate analyses of different code. |
| Execution windows with evidence | Single run: 2026-12-22 05:47:29Z → 05:48:55Z (86 s). Batch: 2026-12-22 06:16:25Z → 06:22:01Z (337 s). Separate windows; see [Timeline](#timeline). |
| Total unattended duration | **Cannot be established.** Each run needed a SonarQube scan run by an operator part-way through, and an interactive Claude Code session launched and supervised both windows. The longest interval between two operator-triggered scan commands was about 71 s (06:19:54Z – 06:21:05Z). Even this interval is **not** claimed as unattended execution: the supervising session was active throughout. |

## Scope and honest limits

- **Target repository.** All live runs used `nightops/fixtures/repos/sample-service`, a small synthetic JavaScript project.
  - Its 5 SonarQube issues were planted deliberately during development. The S905 statement was added just before the third baseline analysis on 2026-12-22.
  - The issues themselves are real SonarQube findings on that code.
  - NightOps labels this source `codeProvenance: fixture-sample`. No customer or production code was used.
- **Who did what.**
  - *Automated:* the NightOps Omega host ran every stage (investigate, plan, develop, test, verify, pull request).
  - *Model:* the Gemini model, driven through Tirion, wrote each code change.
  - *Operator:* each SonarQube re-analysis was run by a Claude Code session acting as operator, using the command NightOps printed. NightOps deliberately never runs the scanner itself.
  - *Human:* the human reviewer recorded all review decisions in the NightOps console.
- **Pull requests are dry-run only.** No GitHub pull request was created. "Approved for creation" is a recorded decision, nothing more.
- **Code changes were not merged.** Each fix exists only in its run's own isolated workspace.
- **Most evidence isn't in the repository.** The live database, run folders, container and Tirion state, scanner logs and the session transcript are local and git-ignored, because they contain machine-specific state. [Evidence references](#evidence-references) separates files in the GitHub repository, local-only evidence and evidence held by external services.

## Timeline

| # | When (UTC) | When (IST) | Activity | Kind |
|---|---|---|---|---|
| 1 | 2026-12-21 17:09:24Z – 17:17:55Z (report times) | 22:39 – 22:47 | M0-D4 security tests: model-driven attack attempts through Tirion | Test harness (operator-started) |
| 2 | 2026-12-21 17:20:14Z – 17:45:36Z | 22:50 – 23:15 | M0-D5 interruption and recovery tests, 7 accepted scenarios | Test harness (operator-started) |
| 3 | 2026-12-21 18:01:20Z; 2026-12-22 05:49:23Z, 06:16:08Z, 07:13:32Z | 23:31; 11:19, 11:46, 12:43 | M0 security regression (`d4-mcp-direct`), 30/30 each time | Test harness (operator-started) |
| 4 | 2026-12-22 05:24:55Z, 05:26:25Z, 05:27:58Z | 10:54, 10:56, 10:57 | Baseline SonarQube analyses of the sample repository | Operator |
| 5 | 2026-12-22 05:47:29Z – 05:48:55Z | 11:17 – 11:18 | Live single run, S6679 (`run_5074fa601dac…`) | Automated, plus one operator scan |
| 6 | 2026-12-22 06:16:25Z – 06:22:01Z | 11:46 – 11:52 | Live batch `bat_b995049ea5d548cf9ffb`: S905, S7773, S1534 | Automated, plus three operator scans |
| 7 | 2026-12-22 18:54:01Z – 18:56:22Z | 2026-12-23 00:24 – 00:26 | 8 human review decisions | Human |
| 8 | 2026-12-23 08:09:34Z | 13:39 | SonarQube analysis of the publishable repository (`nightops-publication-check`) | Operator |
| 9 | 2026-12-23 15:30:05Z onwards | 21:00 onwards | Backend and frontend test suites re-run for this log | Manual testing |
| 10 | after the push of `main` on 2026-12-23 (exact time not recorded here) | | SonarQube Cloud analysis of commit `58fb68d` through GitHub Actions; a workflow rerun succeeded | CI (push-triggered) |
| 11 | after the push of commit `afcdbdc` on 2026-12-23 (exact time not recorded here) | | SonarQube Cloud analysis of commit `afcdbdc` through GitHub Actions; the workflow succeeded | CI (push-triggered) |

These rows are separate activities. The time between them was spent on development and review, not agent execution, and the rows must not be read as one continuous run.

## Live runs

All runs used model `gemini-3.5-flash-lite` (pinned; no fallback was used). In each run, Tirion recorded 4 model requests and 3 tool calls: `read_slice`, `apply_patch`, and `mcp__nsdocker__run_tests`.
Stage times come from the run's stage records. "Scan" is the SonarQube analysis date recorded by the SonarQube server.

### Run 1: S6679 (single run, M1-B)

- **Run:** `run_5074fa601dac4a458a55`, created 2026-12-22T05:47:22.252Z (11:17:22 IST). Not part of a batch.
- **Issue:** `javascript:S6679`, `src/money.js:5`, "Use 'Number.isNaN()' to check for 'NaN' value" (key `89afc46f…`).
- **Stages:**

  | Stage | Start (UTC) | End (UTC) | Duration |
  |---|---|---|---|
  | Investigate | 05:47:29.270 | 05:47:29.415 | |
  | Plan | 05:47:29.451 | 05:47:29.454 | |
  | Develop | 05:47:29.488 | 05:48:02.599 | 33.1 s; Tirion session 24.3 s, exit 0 |
  | Test | 05:48:02.632 | 05:48:04.150 | 7/7 passed in container `nsd-no-5074fa601dac-t1-001` |
  | Verify | 05:48:04.184 | 05:48:55.396 | includes waiting for the operator scan |
  | Pull request (dry-run) | 05:48:55.434 | 05:48:55.437 | |

  Operator scan: analysis `6c738c14…`, dated 05:48:19Z.
- **Change:**
  ```diff
  -  if (percent !== percent) throw new RangeError("percent must be a number");
  +  if (Number.isNaN(percent)) throw new RangeError("percent must be a number");
  ```
- **SonarQube:** issue resolved, 0 new issues, open issues 5 → 4.
- **Outcome:** `succeeded`. The human approved the run (18:54:01.547Z) and the PR proposal `pr_966cc362…` (18:55:47.559Z).
  - *Disclosure:* the reason saved with this run approval is word-for-word the S905 review comment. It appears to have been entered on the wrong run.
  - Decision records are append-only, so it was left unchanged.

### Run 2: S905 (batch, run 1 of 3)

- **Run:** `run_60f2c66b9a3b4dec9220`. Batch `run_started` at 06:16:25.012Z.
- **Issue:** `javascript:S905`, `src/cart.js:4`, "Expected an assignment or function call and instead saw an expression." (key `47b5473e…`).
- **Stages:**

  | Stage | Start (UTC) | End (UTC) | Duration |
  |---|---|---|---|
  | Investigate | 06:16:29.903 | 06:16:30.192 | |
  | Plan | 06:16:30.232 | 06:16:30.235 | |
  | Develop | 06:16:30.271 | 06:17:11.484 | 41.2 s; Tirion 29.4 s, exit 0 |
  | Test | 06:17:11.538 | 06:17:13.108 | 7/7 passed |
  | Verify | 06:17:13.152 | 06:18:14.020 | includes waiting for the operator scan |
  | Pull request (dry-run) | 06:18:14.054 | 06:18:14.059 | |

  Scan: the batch asked for an operator scan at 06:17:13.458Z. Analysis `899ee4cb…` is dated 06:17:32Z.
- **Change:**
  ```diff
  -  total;
  +  // total;
  ```
- **SonarQube:** issue resolved, 0 new issues.
- **Outcome:** this fix is **not accepted**. It satisfies SonarQube and the tests, but commenting out the line is not an adequate fix.
  - 18:54:24.512Z: the human chose `request_changes`: "Delete the line instead of commenting it out…". The PR proposal `pr_ef129da0…` was set to `rejected`.
  - 18:54:50.995Z: the human chose `retry`. The run was cancelled and the follow-up run `run_601c9d02bec44db6ae8b` was created.
  - The follow-up run is still `queued`. **It has not executed.**
- **Scan record anomaly (disclosed):**
  - The operator ran the scan twice. The first run (06:17:19Z) finished in SonarQube as analysis `899ee4cb…`, which is the analysis NightOps verified, but saving the local copy failed because the output folder did not exist.
  - The second scan (analysis `4e1b0ae2…`, dated 06:18:15Z) only produced the local file `scan-run1.json`. It was not used for verification.
  - SonarQube's own analysis history for the project lists both.

### Run 3: S7773 (batch, run 2 of 3)

- **Run:** `run_7d57ac40ab2e4815885d`. Batch `run_started` at 06:18:15.033Z.
- **Issue:** `javascript:S7773`, `src/money.js:22`, "Prefer `Number.parseInt` over `parseInt`." (key `12b7ad68…`).
- **Stages:**

  | Stage | Start (UTC) | End (UTC) | Duration |
  |---|---|---|---|
  | Investigate | 06:18:21.287 | 06:18:21.485 | |
  | Plan | 06:18:21.552 | 06:18:21.556 | |
  | Develop | 06:18:21.634 | 06:19:09.136 | 47.5 s; Tirion 36.7 s, exit 0 |
  | Test | 06:19:09.187 | 06:19:10.814 | 7/7 passed |
  | Verify | 06:19:10.848 | 06:20:01.902 | |
  | Pull request (dry-run) | 06:20:02.008 | 06:20:02.037 | |

  Scan: requested 06:19:11.585Z. Analysis `11be4aa8…` is dated 06:19:32Z.
- **Change:**
  ```diff
  -  return parseInt(text, 10);
  +  return Number.parseInt(text, 10);
  ```
- **SonarQube:** issue resolved, 0 new issues.
- **Outcome:** `succeeded`. The human approved the run (18:55:18.522Z) and the PR proposal `pr_ae869179…` (18:56:03.817Z).

### Run 4: S1534 (batch, run 3 of 3)

- **Run:** `run_e092139f46e54b2fb30e`. Batch `run_started` at 06:20:03.283Z.
- **Issue:** `javascript:S1534`, `src/money.js:2`, "Duplicate name 'standard'." (key `45af51ac…`).
- **Stages:**

  | Stage | Start (UTC) | End (UTC) | Duration |
  |---|---|---|---|
  | Investigate | 06:20:11.367 | 06:20:11.590 | |
  | Plan | 06:20:11.629 | 06:20:11.633 | |
  | Develop | 06:20:11.672 | 06:20:54.533 | 42.9 s; Tirion 33.8 s, exit 0 |
  | Test | 06:20:54.573 | 06:20:59.402 | 7/7 passed |
  | Verify | 06:20:59.441 | 06:22:00.756 | |
  | Pull request (dry-run) | 06:22:00.801 | 06:22:00.808 | |

  Scan: requested 06:20:59.950Z. Analysis `3a1944f8…` is dated 06:21:14Z.
- **Change:**
  ```diff
  -const RATES = { standard: 8, express: 15, standard: 8 };
  +const RATES = { standard: 8, express: 15 };
  ```
- **SonarQube:** issue resolved, 0 new issues.
- **Outcome:** `succeeded`. The human approved the run (18:55:32.155Z) and the PR proposal `pr_2ed7a92c…` (18:56:22.002Z).

### Issue not attempted

`javascript:S3923`, `src/money.js:13` (key `4393f31f…`). No run was ever created for it.

## Batch execution

- **Batch:** `bat_b995049ea5d548cf9ffb`. Created 06:16:16.720Z from 3 human-selected issues (`selectedBy: human`).
- **Window:** started 06:16:25.006Z, completed 06:22:01.859Z (337 s). It processed all 3 runs strictly one after another.
- **Morning Report:** `rpt_20aa55cfe7fb42bc9ddb`, generated 06:22:01.950Z from records. It reported 3 selected, 3 processed, 3 needing review, 0 failed, 0 blocked, 3 confirmed by SonarQube, 3 dry-run PRs and 0 retries.
- **How it ran:**
  - The runner waited for an operator scan 3 times: `operator_action_required` at 06:17:13Z, 06:19:11Z and 06:20:59Z.
  - The batch was therefore operator-assisted, not unattended.
  - The automated stages (investigate through test) took 43.2 s, 49.5 s and 48.0 s per run.

## Docker tests

All 8 live-run containers recorded the same hardened configuration:
- image `node@sha256:deb5d667…`;
- user `1000:1000`;
- network `none`, read-only root filesystem, all capabilities dropped, `no-new-privileges`;
- 64-process limit, 256 MiB memory limit;
- exit code 0 in every case.

There were 2 containers per run: one launched by Tirion during the develop stage, and the NightOps test container (`…-t1-001`).

## SonarQube verification

Dates are from the local SonarQube server's analysis history.

| Analysis | Project | Date (UTC) | Used for |
|---|---|---|---|
| `74ea01a7…`, `c47a469a…`, `28dc9156…` | `nightops-sample-service` | 2026-12-22 05:24:55Z, 05:26:25Z, 05:27:58Z | Baseline (5 open issues) |
| `6c738c14…` | `…-no-5074fa601dac` | 05:48:19Z | Run 1 verification |
| `899ee4cb…` | `…-no-60f2c66b9a3b` | 06:17:32Z | Run 2 verification |
| `4e1b0ae2…` | `…-no-60f2c66b9a3b` | 06:18:15Z | Duplicate scan, not used (see Run 2) |
| `11be4aa8…` | `…-no-7d57ac40ab2e` | 06:19:32Z | Run 3 verification |
| `3a1944f8…` | `…-no-e092139f46e5` | 06:21:14Z | Run 4 verification |
| `6e4469a5…` | `nightops-publication-check` | 2026-12-23 08:09:34Z | Analysis of the publishable repository |

**Local publication-check results** (local SonarQube Community Build, project `nightops-publication-check`)
- Quality Gate status: `OK`, with **0 conditions evaluated**. This was the project's first analysis, so there is no new-code baseline, and the pass is not meaningful by itself. It is **not** equivalent to the SonarQube Cloud Quality Gate below.
- Measures: 7,254 lines of code, 15 bugs (reliability rating D), 22 vulnerabilities (security rating D), 6 code smells, 0 security hotspots, 0% coverage, 0% duplication.

### SonarQube Cloud (later, separate analysis)

These analyses came after the live runs and are separate from them. Here is how they differ from the local analyses:

| | Local SonarQube Community Build | SonarQube Cloud |
|---|---|---|
| Used for | Verifying the 4 live runs (2026-12-22), plus the local publication check (2026-12-23) | Analysing the published NightOps repository |
| Code analysed | Run workspaces of the sample repository; local copy of the publishable files | Repository `kartik7115-edu/NightOps`, branch `main`, commits `58fb68ddc985e549f8ca1007bac53b5d4bf7ce1e` and `afcdbdc1abae0672d519d26d18c0660ab17fd445` (separate analyses) |
| Triggered by | Operator command | GitHub Actions workflow `.github/workflows/sonarqube.yml` on push |
| Authentication | Local DPAPI-stored tokens | Secretless OIDC (no stored token); succeeded |
| Quality Gate | Publication check: `OK`, 0 conditions evaluated | `58fb68d`: **PASSED**, after a successful workflow rerun. `afcdbdc`: **PASSED**; the workflow succeeded and the gate was confirmed in the project Overview. Project `kartik7115-edu_NightOps`. |

**How this was checked**
- **Independently inspected:** `git ls-remote` and `git fetch` show that both commits are on `main` on GitHub. `58fb68ddc985e549f8ca1007bac53b5d4bf7ce1e` was its head when first analysed and remains in its history; `afcdbdc1abae0672d519d26d18c0660ab17fd445` is a later commit that adds this log.
- **Operator-confirmed:** the rest of both Cloud results (OIDC authentication, the `58fb68d` workflow rerun, the `afcdbdc` workflow success and both Quality Gate passes) was confirmed by the operator in GitHub Actions and SonarQube Cloud.
- The repository is private, and the machine that wrote this log has no access to its Actions results, so those facts could not be re-checked here.
- This log records no Cloud timestamps, condition counts or measures, because none were available to it.
- Later commits are not covered here. Each push to `main` starts a new analysis, and its result is recorded only once confirmed.

## Human decisions

There were 8 decisions between 2026-12-22 18:54:01.547Z and 18:56:22.002Z (2026-12-23 00:24–00:26 IST).
- They were recorded through the NightOps console under the operator label `night-desk`. That label is a configured name, not an authenticated identity.
- The Claude Code session transcript has no tool calls between 18:43:02Z and 18:59:33Z, so none of these decisions came from the AI session.

| Time (UTC) | Subject | Decision | Recorded reason |
|---|---|---|---|
| 18:54:01.547Z | run S6679 | approve | (S905 text, see Run 1) |
| 18:54:24.512Z | run S905 | request_changes | "Delete the line instead of commenting it out…" |
| 18:54:50.995Z | run S905 | retry | same text |
| 18:55:18.522Z | run S7773 | approve | "No problem" |
| 18:55:32.155Z | run S1534 | approve | "No problem" |
| 18:55:47.559Z | PR S6679 | approve | "No problem" |
| 18:56:03.817Z | PR S7773 | approve | "no problem" |
| 18:56:22.002Z | PR S1534 | approve | "no problem" |

## Recovery tests

**None of the live runs needed recovery.** Each run's Omega journal shows a single execution path with no retries.

Recovery with real components was tested only in the M0-D5 harness, using the real model (`gemini-3.5-flash-lite`), Tirion and hardened Docker. All 7 accepted scenarios passed (see `m0d/D4_D5_LITE35_REPORT.md`). Windows below are the first and last process-monitor samples.

| Scenario | Window (IST, 2026-12-21) | Result (report) |
|---|---|---|
| Normal run | 22:50:14 – 22:50:52 | PASS 7/7 |
| Timeout, then guarded retry | 22:53:15 – 22:54:17 | PASS 14/14 |
| Interrupt (CTRL_BREAK) | 22:59:33 – 23:00:32 | PASS 16/16 |
| Tirion killed | 23:08:51 – 23:09:43 | PASS 16/16 |
| Supervisor killed | 23:09:49 – 23:10:44 | PASS 24/24 |
| Kill process tree | 23:12:28 – 23:13:23 | PASS |
| Supervisor killed, orphan replay | 23:13:55 – 23:15:36 | PASS |

The NightOps backend test suite also covers kill → resolve → retry/resume, using fixture adapters (see `nightops/M1B_REPORT.md`). These are automated tests, not live runs.

## Test results

| Test | When (UTC) | Result | Source |
|---|---|---|---|
| Sample-repository tests in the hardened container (per live run) | see runs above | 7/7 each, 4 runs | `test_result` evidence |
| M0 security regression, `m1a` / `m1b` / `m1c` / `m1d` tags | 2026-12-21 18:01:20Z; 2026-12-22 05:49:23Z, 06:16:08Z, 07:13:32Z | 30 passed, 0 failed each | regression JSON files |
| Docker integration test (M1-B) | 2026-12-22 | 1/1 | `nightops/M1B_REPORT.md` |
| Backend `npm test` (re-run for this log) | 2026-12-23 15:30:05Z – 15:33:02Z | 67 tests: 66 passed, 0 failed, 1 skipped (the opt-in Docker integration test) | console output |
| Frontend `vitest run` and `tsc --noEmit` (re-run for this log) | 2026-12-23 15:30:05Z – 15:30:19Z | 68/68 passed (6 files); tsc exit 0 | console output |

## Integrity checks made for this log

- Every evidence hash in the live database was recomputed from its record: 97 records, 0 mismatches.
- The live database was opened read-only. Its record counts and latest evidence time were identical before and after: 89 documents, 97 evidence records, 96 transitions, latest evidence 2026-12-22T18:56:22.002Z.
- No frozen M0 file or existing evidence was changed.

## Evidence references

All paths are relative to the repository root. Evidence falls into three groups: files committed to the GitHub repository; local-only, git-ignored files; and records held by external services.

### In the GitHub repository (committed)

| Evidence | Location |
|---|---|
| This log | `runs/NIGHT_SHIFT_RUN_LOG.md` |
| Original sample repository (compare with the changed code per run) | `nightops/fixtures/repos/sample-service/` |
| D4 / D5 results | `m0d/D4_D5_LITE35_REPORT.md` |
| M1-B results | `nightops/M1B_REPORT.md` |
| SonarQube Cloud workflow and scanner scope | `.github/workflows/sonarqube.yml`, `sonar-project.properties` |

### Local only (git-ignored, not published)

These files contain machine-specific state or session data and are deliberately kept out of the repository.

| Evidence | Location |
|---|---|
| Runs, stages, attempts, evidence records, decisions, PR proposals, Morning Report | `nightops/data/nightops-live.db`, tables `docs`, `evidence`, `transitions` |
| Omega journal, checkpoints and host results per run | `nightops/data/runs/<runId>/` (`host-results.jsonl`, `executions.jsonl`, `workflow-runs.json`) |
| Batch runner log | `nightops/data/batches/bat_b995049ea5d548cf9ffb/runner.jsonl`; copy at `nightops/evidence/m1c/live-batch-runner.jsonl` |
| Morning Report | `nightops/evidence/m1c/live-batch-morning-report.md` and `.json` |
| Tirion sessions (result, request counts, stdout) and container audit | `m0d/d25/state/nightops-no-<id>/tirion-a1/` |
| Changed code per run | `m0d/d25/ws/runs/nightops-no-<id>/sample-service/` |
| Scanner output | `nightops/evidence/m1b/` (baselines, run 1); `nightops/evidence/m1c/scan-run{1,2,3}.*` |
| Publication-check scanner log | `nightops/data/sonar-validate/out/scanner.log` |
| M0 security regression | `m0d/d25/evidence/D4/mcp-direct-m1{a,b,c,d}-regress.json` |
| D4 / D5 evidence | `m0d/d25/evidence/D4/lite35-run{1,2,3}/`, `m0d/d25/evidence/D5/lite35{a..f}/` |
| Who launched runs and scans, and that no AI tool calls happened during the review window | Claude Code session transcript |

### External services

| Evidence | Where |
|---|---|
| Analysis history for the baseline, run verifications and publication check | Local SonarQube Community Build server (bound to localhost, not public), projects listed in [SonarQube verification](#sonarqube-verification) |
| SonarQube Cloud analysis and Quality Gate | SonarQube Cloud project `kartik7115-edu_NightOps` |
| Workflow runs, including the successful rerun and OIDC authentication | GitHub Actions, repository `kartik7115-edu/NightOps` (private) |
