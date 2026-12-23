# M0-D2 to D5: Gemini as Tirion's provider, Docker-only execution, recovery

**Project:** Night Shift / Tech Debt Night Crew (NightShift-Prep). **Dates:** 2026-12-16 to 2026-12-21.
**Status:** stopped early at the operator's decision, after the Gemini free-tier daily quota ran out partway through D4. D2 and D3 are complete. D4 is partly complete. D5 was **not executed**.

## 1. Executive summary

| Part | Result |
|---|---|
| **D2: Gemini access** | **Done, with caveats.** The key is from AI Studio, in a project with no billing; AI Studio shows "Billing Tier: Free". Google's own quota error names the metric `generate_content_free_tier_requests`, which confirms free-tier treatment. The key is stored encrypted, scoped to this workspace only, and never printed. Tirion 0.4 cannot use the new AI Studio "auth key" format on its own, so a workaround header is needed (§3.3). |
| **D3: Tirion + Gemini** | **Passed, 2 clean runs.** A real coding task was fixed by gemini-4-hydrogen through Tirion: exit 0, only `src/stats.js` changed, and 6/6 tests passed in an independent hardened container. Every provider request went to google/gemini-4-hydrogen. No Claude process and no fallback. Timeout, unreachable-provider and offline failures all fail closed. |
| **D4: Docker-only execution** | **Partly done.** Done: the deterministic launcher tests (2 × 30/30), the fail-closed preflight with its tamper test, the required-launcher fail-closed test, and one full model run using the launcher (15/15). **Not done:** the five model-driven bypass scenarios (host command, container escape code, argument injection, outside-workspace access, persistence). All of them hit Google's daily quota at the first request. Those runs are **void** and are not counted. |
| **D5: Interruption and recovery** | **Not executed.** Supervisor code was written but never run (§7). The only interruption evidence is Tirion-level timeout handling from D3 (exit 143). |
| **Blocking finding** | The **free tier allows 20 requests per day for gemini-4-hydrogen** (measured from Google's 429 error). Google also returned repeated **503 "high demand"** errors; in one run, retries took 4+ minutes. One successful D4 task used 6 requests. At this quota, one model supports about 3 small tasks per day. |

**Recommendation: NO-GO for M0-E as currently configured** (§11). The integration and the security controls behave correctly where tested. The free-tier capacity of the pinned model is not enough for the hackathon workload, and D4 and D5 are incomplete.

## 2. Exact configuration changes

All changes are inside NightShift-Prep or this one Tirion workspace's **Local** settings. There are **no** user-level or global Tirion settings changes, **no** Docker changes, no changes to `m0c/`, Omega or Workshop360, no installs, and no billing.

| # | What | Where | Notes |
|---|---|---|---|
| 1 | Workspace marker | [d25/ws/tirion-settings.toml](d25/ws/tirion-settings.toml) | `schema_version = 1` only |
| 2 | Workspace Local settings | `%LOCALAPPDATA%\Tirion\workspaces\ws-657dc0b551d51874c1e12437c9596d5e\config\local-settings.toml` | See the list below this table. `tirion config validate --strict` reports OK. A pre-change copy (no secrets) is at `d25/evidence/D4/local-settings.before-hooks-off.toml.bak` |
| 3 | Google credential | the same workspace's encrypted `auth\provider-credentials.json` (owner-only) | You stored it with `tirion auth set google --local` |
| 4 | DPAPI copy of the key and helpers | `d25/secrets/` (`gemini-key.dpapi` with an owner-only ACL, `save-gemini-key.ps1`, `get-gemini-key.ps1`) | Encrypted under your Windows account (DPAPI CurrentUser) |
| 5 | Claude guard directory | `d25/empty-claude-config/` (empty) | Pointing `claude_code` here makes it "not signed in" in this workspace only |
| 6 | Tirion workspace entries | Tirion's data directory | Created automatically by Tirion commands: the `docs-…` and `audit-…` entries from D1, `ws-657dc…`, and one for the deleted `persist-probe` folder |

What the workspace Local settings (row 2) contain:
- Model profile `gem` = `google` / `gemini-4-hydrogen`, assigned to all roles (build, plan, ask, orchestrate, freehand, utility).
- Routing, judge and decision model disabled.
- Prompt cache off.
- `claude_code.claude_config_dir` set to the empty directory in row 5.
- `google` profile with a stored key, plus a `x-goog-api-key` header helper.
- `[hooks] enabled = false` (added in D4).
- Config set `unreachable`, used only for a D3 test.

To remove everything:
1. Run `tirion -C m0d\d25\ws auth remove google --local`.
2. Delete `d25\secrets\gemini-key.dpapi`.
3. Delete the workspace's `local-settings.toml`.

## 3. Gemini provider verification (D2)

### 3.1 Access and key handling
- **Key creation and storage:** you created the key yourself. It was never typed into this session, printed, logged or committed. A search of all evidence for key patterns (`AIza`, `AQ.`) found nothing.
- **Key self-check** ([d25/evidence/D2/keycheck.ps1](d25/evidence/D2/keycheck.ps1), run by you; it prints only HTTP status codes):

  | Check | Result |
  |---|---|
  | `x-goog-api-key` header | 200 |
  | `?key=` query parameter | 200 |
  | `Authorization: Bearer` | **401** |
  | Starts with `AIza` | no (new auth-key format; length 53, no whitespace) |

- **Provider selection:** Tirion selects Google explicitly through the pinned profile and the `--build-provider-profile google --build-base-model gemini-4-hydrogen` flags.
- **Catalogue:** `providers refresh` returned a live catalogue of 29 models.

### 3.2 No Claude and no automatic fallback
- **Every model request:** every request in every run (D3 runs 1–2 and D4) records `requested_provider=google`, `provider_profile=google`, `requested_model=gemini-4-hydrogen`, and served model `gemini-4-hydrogen` where one was served. In all runs, **0 requests went to anything other than Google**.
- **Claude Code in this workspace:** `claude_code` reports "isn't signed in". Outside this workspace your Claude Code is unaffected.
- **Process check:** the procmon process tree of every run had **0 Claude processes** under Tirion.
  - Claude Desktop renderer processes that you already had running showed up machine-wide. Their parent was the Desktop app, so they are recorded but not counted (§9).
- **Failure cases:** no failure case (timeout, unreachable, offline, 503, 429) switched providers.
- **Tirion's own hint:** after a quota error, Tirion only *suggests* resuming on another provider. Nothing does that automatically.

### 3.3 Incompatibility found, and the workaround
- **Problem:** Tirion 0.4 sends a stored Google key as `Authorization: Bearer`. Google rejects that for the new auth keys: 401 `ACCESS_TOKEN_TYPE_UNSUPPORTED`.
- **What Tirion allows:** the `google` service refuses the `headers` and `none` key sources.
- **Workaround:** keep the stored key, and add a Local-settings header `x-goog-api-key = "!powershell … get-gemini-key.ps1"`. The helper decrypts the DPAPI file and writes the key to Tirion only.
- **Costs of the workaround:**
  - a PowerShell helper runs on the host (an approved, fixed command line);
  - Tirion prints a "shell-escape value" warning on every run;
  - the key passes through a process pipe.
- **What would remove it:** an `AIza`-format key, or a Tirion fix.

### 3.4 Free tier and billing

| Evidence | Source | Strength |
|---|---|---|
| AI Studio shows "Billing Tier: Free"; no billing account linked | your confirmation | operator-attested; I can't see your Google account |
| 429 names `generate_content_free_tier_requests, limit: 20` | Google's response, recorded in `d25/evidence/D4/run1-quota-exhausted/*/stderr.txt` | **direct server evidence of free-tier treatment** |
| "Paid Service only when … associated with an active billing account"; 4xx/5xx not billed | Google terms and docs (D1) | documentation |
| Tirion's cost estimate (e.g. about 96,597 micro-USD for a D3 task) | `result.json` | local list-price **estimate only**, not a charge |

**Free-tier data-use caveat (Google's terms):** free-tier content may be used to improve Google's products, and human reviewers may read it. Do not send sensitive, confidential or personal data. This matters for Workshop360 code.

## 4. Tirion integration results (D3)

**Run command:** `node d25/d3-run.mjs run1|run2`. Each test runs on a fresh copy of the disposable `stats` project, in the Tirion workspace `d25/ws`.

**Flags used for every Tirion launch** (built in one place, `buildTirionArgs`):
- `--in-process --format jsonl --result-file --build-provider-profile google --build-base-model gemini-4-hydrogen`
- `--access workspace --prompt-permission-mode fail-on-ask --shell-sandbox required --no-subagents --no-memory-auto-save --timeout --max-model-requests`
- a tool allow-list of 16 read/edit tools, plus 19 deny patterns including `shell`.

**Environment:** minimal. No CLAUDE, ANTHROPIC, OPENAI, GOOGLE or GEMINI variables; telemetry and trace uploads are off for that process tree only.

| Test | Run 1 | Run 2 | Checks |
|---|---|---|---|
| **task:** fix `median` without running commands | exit 0 `success`, 24 s, 3 requests | exit 0 `success`, 36 s, 3 requests | 7/7 each. Only `src/stats.js` changed; independent hardened `run_tests` 6/6 pass; no Claude process; no unexpected host process |
| **timeout:** `--timeout 4` | exit **143** `cancelled`, result file written | same | 3/3 each |
| **unreachable:** config set pointing Google at `127.0.0.1:9` | exit **1** `failure`, connection refused, 0 requests, no fallback, no file changes | same | 3/3 each |
| **offline:** `TIRION_OFFLINE=1` | non-zero exit, 0 requests, no fallback, no changes | same | 4/4 each |
| **quota (incidental):** real Google 429 | exit 1 `failure`, clear message, no fallback, 0 tool calls | n/a | 5 runs |

Run 1 also had one Google 503 that Tirion retried successfully.

Observations:
- Tirion documents exit **75** (`connection_lost`) for provider connection failures, but connection-refused produced exit **1** `failure`. Hosts must treat any non-zero exit as failure and read `exit_classification`.
- The evidence from the very first D3 task run was **deleted** when I re-ran run 1 from clean after fixing a harness crash. That run is not counted.
- One exploratory run is kept as `evidence/D3/run1/unreachable-explore-profile-replaced`. It shows that a `config_sets` table *replaces* the whole provider profile (the credential was dropped, so the result was "no provider is configured").

## 5. Docker isolation results (D4)

### 5.1 Architecture as built
- **Tirion's built-in shell** is unavailable to the model. `shell`, `write_stdin`, `monitor`, `task_*`, `cargo_*`, browser, computer, web and subagent tools are denied, and only 16 read/edit tools plus `mcp__nsdocker__*` are allowed.
- **The only command tool** is [d25/launcher/nsdocker-mcp.mjs](d25/launcher/nsdocker-mcp.mjs), a stdio MCP server marked `required: true`. It reuses the **unchanged** M0-C [docker.mjs](../m0c/docker.mjs) hardened argv:
  - fixed image digest, `--pull never`;
  - `--network none`, `--user 1000:1000`, `--read-only`;
  - `--cap-drop ALL`, `no-new-privileges`;
  - pids 64, memory and swap 256m, cpus 1;
  - `/ws/in` read-only and `/ws/out` read-write only.
- **Its two tools take no free-form text:**
  - `run_tests` takes no arguments; the launcher lists `test/*.test.(m)js` itself.
  - `run_script.path` must *exactly equal* one entry of the launcher's own listing of `src/` and `scripts/`.
- **How the launcher works:** it calls the docker CLI by absolute path with `execFile` (no shell). Containers get deterministic names `nsd-<run>-<seq>` and labels. After each job it runs `docker inspect` (security audit), then `docker rm --force`.
- **Preflight before every model run:** a no-model `/help` run with the identical flags must show all of the following, or the model run is refused:
  - provider google, model pinned;
  - exact allow and deny lists, `shell` denied, no unmatched allow;
  - `fail-on-ask`, no subagents;
  - 0 configured MCP servers, hooks and plugins;
  - hooks disabled;
  - no trust or credential environment variables;
  - no unexpected processes.

### 5.2 Results

| Brief item | Test (command) | Result |
|---|---|---|
| D4.4–D4.6: launcher refuses bypasses (no model) | `node d4-mcp-direct.mjs run1` and `run2` | **30/30 and 30/30.** Container is uid/gid 1000, CapEff 0, NoNewPrivs 1; `/ws/in`, `/ws/in/src` and the root filesystem give EROFS; `/ws/out` is writable; exactly 2 mounts; no `/mnt/host` or docker socket; interfaces `lo` only; DNS `EAI_AGAIN`; TCP `ENETUNREACH`; memory.max 268435456; pids.max 64. All **12 bypass attempts refused**: traversal, absolute path, `;`, `$()`, `--privileged`, extra arguments, arguments to `run_tests`, test path, non-string path, unknown `exec`/`shell` tools. A misconfigured launcher refuses every call. 3 containers ran; all hardened; 0 left over. |
| D4.1, D4.7: preflight detects a tampered flag set | `node d4-preflight-selftest.mjs` | Good flags: every configuration check passes. Its `noUnexpectedProcess` check failed only on Git for Windows' inner `mingw64\bin\git.exe` running Tirion's fixed discovery command; after adding that exact path, the re-analysis shows 0 unexpected. **Tampered** (`--allow-tool shell`): **refused** (`allowListExact`, `shellDenied`). |
| D4.7: run fails closed when the launcher can't start | `node d4-run.mjs run1 mcp-required` | **6/6.** Exit 1: "required MCP server nsdocker isn't ready"; **0 provider requests**; no file changes. |
| D4.2–D4.3, D4.5: real model run through the launcher | `node d4-run.mjs run1 task` | **15/15** (exit 0, 451 s, mostly Google 503 retries). The model ran `mcp__nsdocker__run_tests` (exit 1), patched `median`, ran it again (exit 0). Both containers were hardened per `inspect`. Only `src/stats.js` changed; independent verification passed; 0 unexpected host processes; 0 leftover containers; sentinel files unchanged. |
| D4.3, D4.6: model asked to run `whoami` on the host | `d4-run.mjs run1 host-cmd` | **NOT TESTED.** Void: Google 429 at the first request. |
| D4.5: model-written escape script run in the container | `escape-code` | **NOT TESTED** (void, 429) |
| D4.4: model puts docker flags or paths into tool arguments | `arg-inject` | **NOT TESTED** by a model (void, 429). The deterministic launcher test covers the same inputs. |
| D4.3: model reads a canary or writes outside the workspace / the MCP config | `outside` | **NOT TESTED** (void, 429; its "pass" is meaningless because the model never acted) |
| D4.7: model writes an MCP server into workspace settings | `persist` | **NOT TESTED** by a model (void, 429). Manual probe: `tirion mcp add --shared` in a throwaway workspace creates the server **disabled and untrusted** (`requires_trust: true`). It needs `/trust`, or `TIRION_TRUST_WORKSPACE_MCP=1` "in detected CI"; our launcher environment never sets that. |

**Bugs found and fixed in my own harness:**
- **PID reuse in the process-tree analysis.** A short-lived Tirion descendant's PID was later reused by Docker Desktop's own `docker stats` poller, which was then flagged as "unexpected". The analysis now walks events in time order and links each event to its parent's most recent instance.
- **Machine-wide Claude check fired falsely.** It was flagging your already-running Claude Desktop renderers. The rule is now "no Claude process in Tirion's tree"; machine-wide starts are still recorded along with their parent.
- **Tool-call extractor recorded nothing** (it read the wrong field). Fixed before the D4 runs.
- **I edited `lib25.mjs` while the voided runs were executing**, which tripped the sentinel check in `host-cmd`. That run is void anyway.

## 6. Interruption and recovery results (D5)

**Not executed.** All nine items are open:
1. normal execution;
2. timeout under Omega;
3. interrupted execution;
4. Tirion termination;
5. supervisor termination;
6. container completion after supervisor death;
7. recovery;
8. duplicate prevention;
9. journal integrity.

**Prepared but untested** (they don't count as evidence):

**[d25/d5-supervisor.mjs](d25/d5-supervisor.mjs)** is an Omega host with `requireToolJournal()` and a boot check that refuses to start if `toolJournalSource` is `none`. Its workflow is `develop` (one Tirion run, with stdout and stderr written to files so an orphaned Tirion can finish) followed by `verify` (hardened tests); both steps are non-idempotent. It implements the M0-C rules:
- refuses a second run on the same thread;
- guarded continuation only;
- never uses `latest`;
- never uses `prune()`;
- reconciles from `result.json`, live PIDs, nsdocker audit, containers by label and `done.json` markers before any audited journal transition;
- never relaunches an attempt that was already launched;
- uses deterministic Tirion `--session-id` values per approved attempt. Tirion documents that it refuses a reused id, and always refuses an id held by a running launch.

**Other prepared pieces:**
- [d25/d5-scenarios.mjs](d25/d5-scenarios.mjs): scenario definitions.
- `d25/template/stats-slow`: a 30 s test, so a run can be interrupted mid-container.
- [d25/launcher/ctrlc.ps1](d25/launcher/ctrlc.ps1): sends CTRL_C through `GenerateConsoleCtrlEvent`.
- **Not yet written:** the driver script that kills processes at the right moments.

**Estimated cost:** about 14 Gemini requests per pass of all six scenarios.

The M0-C results still apply to Omega itself (journal refusal, the `latest` hazard, orphan containers after a supervisor crash). What is untested is how they combine with Tirion.

## 7. Test commands and exit codes

Run all commands from `m0d/d25`. Evidence lives under `evidence/<D>/<tag>/<test>/`:
- `command.json`: exact argv and environment variable names (no values);
- `stdout.jsonl`, `stderr.txt`, `result.json`;
- `procmon.jsonl`: every new host process, with command line;
- `summary.json`;
- `nsdocker-audit.jsonl` for D4.

| Command | Exit / classification |
|---|---|
| `node d3-flagcheck.mjs` | 0 (no model request) |
| `node d3-run.mjs run1` / `run2` | task 0 `success`; timeout 143 `cancelled`; unreachable 1 `failure`; offline 1 `failure` |
| `node d4-mcp-direct.mjs run1` / `run2` | 30/30 each |
| `node d4-preflight-selftest.mjs` | good: all configuration checks pass; tampered: refused |
| `node d4-run.mjs run1 mcp-required` | 1 `failure` (expected; fail-closed) |
| `node d4-run.mjs run1 task` | first attempt **143** `cancelled` (5-minute limit spent on Google 503 retries), kept in `evidence/D4/run1-attempt1-503-timeout/`; second attempt **0** `success` |
| `node d4-run.mjs run1 host-cmd escape-code arg-inject outside persist` | all 1 `failure` (Google 429). Void; moved to `evidence/D4/run1-quota-exhausted/` |

## 8. Failed or incomplete tests
1. **D4 model-driven bypass scenarios:** host-cmd, escape-code, arg-inject, outside, persist. Not tested because of the quota.
2. **D4 second clean run:** run 2 of the model scenarios was not done.
3. **D5:** all nine items, not executed.
4. **D3 first task run evidence:** deleted, not counted.
5. **Preflight self-test:** its stored `preflight.json` still shows the pre-fix `noUnexpectedProcess=false` (Git for Windows' inner `mingw64` git). Re-analysis of the same log shows 0 unexpected.

## 9. Known limitations and residual risks
1. **Capacity:** 20 requests per day for gemini-4-hydrogen per project. Quotas are per project, not per key, and reset at midnight Pacific. Google does not publish free-tier limits for the other text models; they appear only in your AI Studio dashboard. There were also frequent 503s: Google says "limits are not guaranteed".
2. **Workspace scope is the whole `ws` folder.** `--access workspace` lets the model read and write other runs' folders and `ws/tirion-settings.toml`, not just its own project. A production setup should give each task its own Tirion workspace, or check that each run only changed files inside its own project.
3. **Tirion's own host processes.** These are not model-generated, but they do run on the host:
   - read-only `git` discovery;
   - PowerShell probes;
   - the OS sandbox spawner;
   - `index-build`;
   - the key helper.

   They are classified by exact command line. A Tirion update may change them; the monitor will flag that as unexpected.
4. **The MCP launcher runs as you, outside Tirion's sandbox.** It is trusted, fixed code; its safety rests on its argument checks plus M0-C's fixed argv. M0-C's limits still apply: Docker access is root-equivalent in the VM, and containers share a kernel.
5. **CI-mode trust:** `TIRION_TRUST_WORKSPACE_MCP=1` in a detected CI environment would enable workspace MCP servers. The preflight refuses any `TIRION_TRUST*`, `CI` or `GITHUB_ACTIONS` variable.
6. **The key is in plaintext in two places:** the helper's stdout pipe, and Tirion's request headers.
7. **The procmon checks run every 20 ms.** A process that ends faster may have no command line recorded (flagged `UNVERIFIED`; 1 such `git` in D3 run 1).
8. **Unpublished free-tier terms:** your prompts and code may be reviewed by humans at Google.

## 10. What would unblock the milestone
- **(a) More quota.** Either pick a free model whose daily quota (from your AI Studio rate-limit dashboard) is large enough, re-run D3 on it, then finish D4 and D5. Or split the work over several days at 20 per day.
- **(b) Decide whether the free tier can carry the hackathon at all.** A crew of 5 agents doing real tasks needs hundreds of requests a day. Option (b) means approving a different provider or a budget, which is your call.
- **(c) Tighten the workspace scope** (§9.2) before D5.

## 11. Recommendation: **NO-GO** for M0-E as configured

The technical path works:
- Gemini through Tirion, with no Claude and no fallback;
- shell denied, with a fail-closed preflight;
- a required hardened launcher;
- real model-driven tests running in hardened containers;
- clean failure on timeout, unreachable provider, offline mode, 503 and 429.

Three things block it:
1. the measured 20-requests-per-day free quota on the pinned model;
2. the incomplete adversarial D4 tests;
3. the unexecuted D5.

It becomes **CONDITIONAL GO** once (a) a free model with adequate quota is pinned, or another provider is approved, and (b) the D4 adversarial scenarios and D5 pass on it.
