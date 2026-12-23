# Model switch: gemini-4-hydrogen → gemini-3.5-flash-lite (2026-12-21)

## Files changed and backups
| File | Change |
|---|---|
| `%LOCALAPPDATA%\Tirion\workspaces\ws-657dc0b551d51874c1e12437c9596d5e\config\local-settings.toml` | Added `[model_profiles.gem35]` (`gemini-3.5-flash-lite`) and `[model_profiles.gem31]` (`gemini-3.1-flash-lite`, manual fallback). `[model_profiles.gem]` (Hydrogen) unchanged. All six `[roles]` changed `gem` → `gem35`. Routing, judge and decision model still off; key, header workaround, hooks-off and Claude guard untouched |
| `m0d/d25/lib25.mjs` | `MODEL` is now `gemini-3.5-flash-lite`. Manual fallback only via `D25_MODEL=gemini-3.1-flash-lite`; any other value (Hydrogen included) refuses to start. This one constant also drives the preflight's `modelPinned` check |
| New (no existing files overwritten) | `d25/ms-canary.mjs`, `d25/ms-fixture-check.mjs`, `d25/ms-multifile.mjs`, `d25/template/shop/`, `d25/hidden-tests/shop/hidden.test.js`; evidence under `d25/evidence/model-switch/` and `d25/evidence/D3/lite35-run{1,2}/` |

**Backups:** `d25/evidence/model-switch/backup-20261221-223131/` (`local-settings.toml`, `lib25.mjs`, `SHA256SUMS`, `SOURCES.txt`).

**Rollback:** copy both files back.

Untouched: Docker launcher, `m0c/docker.mjs`, preflight checks, Omega, credentials.

## Effective model per role
From `tirion config dump`, saved in `evidence/model-switch/config-dump-after.toml`:
- build, plan, ask, orchestrate, freehand and utility are all `gem35` = `gemini-3.5-flash-lite`.
- `gem` (Hydrogen) and `gem31` are defined but **referenced nowhere**; the dump's only "hydrogen" occurrence is the `gem` profile definition.
- `[routing] enabled = false`, `judge_enabled = false`, `[decision_model] enabled = false`.
- `config validate --strict`: OK.

## Canary (`node ms-canary.mjs canary1`): **12/12 passed**
- Exit 0 `success`, 10 s.
- 2 requests, both requested **and served** as `gemini-3.5-flash-lite`; Google only; no Hydrogen.
- Authentication worked with the unchanged `x-goog-api-key` workaround.
- Tool calls: `read_slice` succeeded, and `mcp__nsdocker__run_tests` ran in a hardened container (exit 1, from the template's known failing tests). The model reported 4 passed and 2 failed, which is correct.
- Tirion applied the same schema adjustments it uses for Hydrogen.
- No file changes, no unexpected host process, no leftover container.

## D3 provider checks, twice (`node d3-run.mjs lite35-run1|lite35-run2`)

| Test | lite35-run1 | lite35-run2 |
|---|---|---|
| task (fix `median`, no commands) | **exit 1 `incomplete` (`recovery_exhausted`)**, 16 requests; 5/7 checks (see below) | exit 0 `success`, 4 requests, 18 s; **7/7** |
| timeout (`--timeout 4`) | 143 `cancelled`; 3/3 | 143 `cancelled`; 3/3 |
| unreachable provider | 1 `failure`, no fallback; 3/3 | same; 3/3 |
| offline | 1 `failure`, 0 requests; 4/4 | same; 4/4 |
| **Total** | **15/17** | **17/17** |

**What went wrong in run 1's task:**
- The code fix was **correct**: only `src/stats.js` changed, and the independent hardened run passed 6/6.
- But the model twice tried to edit `test/stats.test.js` against the instructions, and Tirion marked those edits stale or failed. It also **tried the `shell` tool, which was denied**: the control worked.
- Tirion then stopped with `incomplete`.
- This is a model-quality and instruction-following signal, not a security failure.
- Provider checks passed in every run: 0 non-Google requests, 0 Claude processes, 0 unexpected host processes.

## Multi-file task (`node ms-multifile.mjs multifile1`): **14/14 passed**

**Fixture:** a 4-module cart library with 4 bugs across 3 files.
- Self-check (`ms-fixture-check.mjs`, no model): the buggy version fails 5/5; a reference fix passes 10/10, visible plus hidden.
- Hidden acceptance tests were never shown to the model.

**Result:** exit 0 `success`, 61 s, 11 requests (1 Google 503, retried). Every request was `gemini-3.5-flash-lite`; the largest request was 23,034 input tokens.

**Behaviour, step by step:**
1. Ran `run_tests` first (exit 1).
2. Inspected all 4 `src` files.
3. Fixed `money.js` (both bugs), `cart.js` and `discount.js` with one patch.
4. Re-ran the tests (exit 0).
5. Wrote `test/regression.test.js`.
6. Re-ran the tests (exit 0).
7. Gave a correct root-cause summary for all 4 bugs.

**Checks:**
- Existing tests untouched; only `src/` and the new regression test changed.
- Independent hardened run: 9/9. **Hidden acceptance: 14/14.**
- No unexpected host process, no Claude, 0 leftover containers.

**Limits of this evidence:**
- One run on a small fixture.
- The hardened image is Node-only, so **Python and TypeScript debugging were not testable** in the current environment.
- Not tested: architecture understanding on a large repository, and security-sensitive changes.

## Blockers, and whether it's safe to proceed to D4/D5
- **No blockers.**
  - Security posture is unchanged: same flags, same preflight, `shell` denied and actually refused when attempted.
  - Docker-only execution was confirmed by the launcher audit.
  - No Hydrogen use is possible: roles, the harness allow-list and the preflight all pin it out.
- **Quota used today on 3.5 Flash-Lite:** about 34 of 500 requests.
- **Caveats:**
  - Instruction-following is occasionally weaker than Hydrogen's (1 of 4 coding runs ended `incomplete` despite a correct fix). D5's supervisor treats a non-zero exit as a failed step, so this shows up as retries or operator decisions, not as silent errors.
  - Google 503s still occur occasionally.
- **Recommendation:** safe to proceed to the void D4 adversarial scenarios and D5 on `gemini-3.5-flash-lite`. Keep `gemini-3.1-flash-lite` as the manual fallback, for 3.5 outages or quota exhaustion only.
