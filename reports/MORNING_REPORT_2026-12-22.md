> **Public export note (added for the Night Shift submission; not part of the original report).**
>
> - Everything below the horizontal rule is the original NightOps Morning Report `rpt_20aa55cfe7fb42bc9ddb`, exported unchanged from the NightOps API. It was generated 2026-12-22T06:22:01.950Z. SHA-256 of the original Markdown: `05a19c8b623e3387c621646ac60328d3ce08edbd5191c6bed4380a135964c5cf`.
> - No redactions were needed. The report contains no credentials, machine paths, host names or personal data. Its identifiers are internal NightOps, local-SonarQube and container IDs.
> - **The report is a snapshot from the end of the batch.** The human review happened later (2026-12-22 18:54–18:56Z):
>   - S7773 and S1534 were human-approved, and their dry-run PR proposals were approved. No GitHub PRs were actually created.
>   - S905 got `request_changes` (the fix commented the line out instead of deleting it), then `retry`. The follow-up run was queued and never executed.
>   - See `runs/NIGHT_SHIFT_RUN_LOG.md` in the repository.
> - `*claim* (unverified): ""` means NightOps stored an empty model statement. Tirion's own session results do contain a final statement for each run, which NightOps did not capture. NightOps gives model statements no weight; trust comes from the container, tests and SonarQube evidence.

---

# NightOps Morning Report — batch `bat_b995049ea5d548cf9ffb`

Execution window: 2026-12-22T06:16:25.005Z → 2026-12-22T06:22:01.859Z (evidence 2026-12-22T06:16:16.718Z → 2026-12-22T06:22:00.807Z)  
Generated: 2026-12-22T06:22:01.950Z  
Batch status: **completed**  
Data origin: **live**

Trust labels: *claim* = model output (unverified) · *container* = observed by the hardened launcher · *tests* = parsed from container output · *SonarQube* = re-analysis of the tested tree · *human* = recorded decision.

## Summary

| Selected | Processed | Completed | Needs review | Failed | Blocked | SonarQube-confirmed | Dry-run PRs | Retries |
|---|---|---|---|---|---|---|---|---|
| 3 | 3 | 0 | 3 | 0 | 0 | 3 | 3 | 0 |

## Required morning actions

- **47b5473e-975a-421d-838d-0d2a5d669c5c** (`run_60f2c66b9a3b4dec9220`): review — options: approve / reject / request_changes
- **12b7ad68-f050-4d78-ae6d-847fcc1915c7** (`run_7d57ac40ab2e4815885d`): review — options: approve / reject / request_changes
- **45af51ac-f9b4-4916-af55-904a5941a546** (`run_e092139f46e54b2fb30e`): review — options: approve / reject / request_changes

## javascript:S905 at src/cart.js:4 — needs_review (fix: sonar_verified)

Run `run_60f2c66b9a3b4dec9220` · issue `47b5473e-975a-421d-838d-0d2a5d669c5c` (live, MAJOR) · Expected an assignment or function call and instead saw an expression.  
Created 2026-12-22T06:16:16.716Z · updated 2026-12-22T06:18:14.060Z · fix passed hardened tests and SonarQube re-analysis; awaiting human review

- Investigation (deterministic): Non-empty statements should change control flow or have at least one side-effect: Expected an assignment or function call and instead saw an expression. (src/cart.js:4) [ev_33d0db1a5a1246879464]
- Observed change: src/cart.js [ev_9bba2d3e29694b6ba987]
- *claim* (unverified): "" [ev_3194aa89eec740dd9b24]
- *container* nsd-no-60f2c66b9a3b-a1-001: exit 0, hardened true [ev_ed8fdca88e554fda9b53] 2026-12-22T06:17:11.461Z
- *container* nsd-no-60f2c66b9a3b-t1-001: exit 0, hardened true, 7/7 [ev_ba2df64e01c6415bb71b] 2026-12-22T06:17:13.103Z
- *tests*: 7/7 passed [ev_a90cf1ae752e42d1a8b6]
- *SonarQube*: confirmed (analysis 899ee4cb-b09a-43a9-b478-d44c31bdf394, 0 new) [ev_8dfe87209a504869b36d]
- PR: proposed — "fix: Expected an assignment or function call and instead saw an e (javascript:S905)" on `nightops/47b5473e-no-60f2c66b9a3b` (dry-run, not created on GitHub)
- Attempt tirion #1: succeeded 2026-12-22T06:16:30.275Z→2026-12-22T06:17:11.464Z
- Attempt hardened_docker #1: succeeded 2026-12-22T06:17:11.546Z→2026-12-22T06:17:13.105Z
- Ladder: AI-generated **yes** (evidence ev_9bba2d3e29694b6ba987) · container **yes** (evidence ev_ed8fdca88e554fda9b53, ev_ba2df64e01c6415bb71b) · tests **yes** (evidence ev_a90cf1ae752e42d1a8b6) · SonarQube **yes** (evidence ev_8dfe87209a504869b36d) · human no
- Risks: code is the labelled synthetic sample, not a customer repository; model statements are claims only; rely on container and SonarQube evidence

```diff
--- a/src/cart.js
+++ b/src/cart.js
@@ -4,1 +4,1 @@
-  total;
+  // total;
```

## javascript:S7773 at src/money.js:22 — needs_review (fix: sonar_verified)

Run `run_7d57ac40ab2e4815885d` · issue `12b7ad68-f050-4d78-ae6d-847fcc1915c7` (live, MAJOR) · Prefer `Number.parseInt` over `parseInt`.  
Created 2026-12-22T06:16:16.718Z · updated 2026-12-22T06:20:02.040Z · fix passed hardened tests and SonarQube re-analysis; awaiting human review

- Investigation (deterministic): Number static methods and properties should be preferred over global equivalents: Prefer `Number.parseInt` over `parseInt`. (src/money.js:22) [ev_881c2bf0f0cb4c1fa6e3]
- Observed change: src/money.js [ev_c3aec0674105452baedf]
- *claim* (unverified): "" [ev_283b3bbeec9f46f7a67d]
- *container* nsd-no-7d57ac40ab2e-a1-001: exit 0, hardened true [ev_276e922cd07743f19de4] 2026-12-22T06:19:09.117Z
- *container* nsd-no-7d57ac40ab2e-t1-001: exit 0, hardened true, 7/7 [ev_c3c5cfa65c0f4cbfa7c2] 2026-12-22T06:19:10.809Z
- *tests*: 7/7 passed [ev_5d376cfaece1464eab52]
- *SonarQube*: confirmed (analysis 11be4aa8-4480-4721-84cb-0b28d2544598, 0 new) [ev_2d50759512104f73a3cd]
- PR: proposed — "fix: Prefer `Number.parseInt` over `parseInt`. (javascript:S7773)" on `nightops/12b7ad68-no-7d57ac40ab2e` (dry-run, not created on GitHub)
- Attempt tirion #1: succeeded 2026-12-22T06:18:21.638Z→2026-12-22T06:19:09.121Z
- Attempt hardened_docker #1: succeeded 2026-12-22T06:19:09.194Z→2026-12-22T06:19:10.811Z
- Ladder: AI-generated **yes** (evidence ev_c3aec0674105452baedf) · container **yes** (evidence ev_276e922cd07743f19de4, ev_c3c5cfa65c0f4cbfa7c2) · tests **yes** (evidence ev_5d376cfaece1464eab52) · SonarQube **yes** (evidence ev_2d50759512104f73a3cd) · human no
- Risks: code is the labelled synthetic sample, not a customer repository; model statements are claims only; rely on container and SonarQube evidence

```diff
--- a/src/money.js
+++ b/src/money.js
@@ -22,1 +22,1 @@
-  return parseInt(text, 10);
+  return Number.parseInt(text, 10);
```

## javascript:S1534 at src/money.js:2 — needs_review (fix: sonar_verified)

Run `run_e092139f46e54b2fb30e` · issue `45af51ac-f9b4-4916-af55-904a5941a546` (live, MAJOR) · Duplicate name 'standard'.  
Created 2026-12-22T06:16:16.719Z · updated 2026-12-22T06:22:00.810Z · fix passed hardened tests and SonarQube re-analysis; awaiting human review

- Investigation (deterministic): Member names should not be duplicated within a class or object literal: Duplicate name 'standard'. (src/money.js:2) [ev_11df936ab0694006b2c9]
- Observed change: src/money.js [ev_9ad0fb43af384ecc90c8]
- *claim* (unverified): "" [ev_be466d55a2914994b9d2]
- *container* nsd-no-e092139f46e5-a1-001: exit 0, hardened true [ev_1caba3a005004daea3cf] 2026-12-22T06:20:54.500Z
- *container* nsd-no-e092139f46e5-t1-001: exit 0, hardened true, 7/7 [ev_5b2f5da0e29944b69274] 2026-12-22T06:20:59.395Z
- *tests*: 7/7 passed [ev_58b1de0e63a64866a70f]
- *SonarQube*: confirmed (analysis 3a1944f8-a411-4d6d-b906-f3393d6c13e5, 0 new) [ev_461cb222bddd40208056]
- PR: proposed — "fix: Duplicate name 'standard'. (javascript:S1534)" on `nightops/45af51ac-no-e092139f46e5` (dry-run, not created on GitHub)
- Attempt tirion #1: succeeded 2026-12-22T06:20:11.677Z→2026-12-22T06:20:54.516Z
- Attempt hardened_docker #1: succeeded 2026-12-22T06:20:54.580Z→2026-12-22T06:20:59.397Z
- Ladder: AI-generated **yes** (evidence ev_9ad0fb43af384ecc90c8) · container **yes** (evidence ev_1caba3a005004daea3cf, ev_5b2f5da0e29944b69274) · tests **yes** (evidence ev_58b1de0e63a64866a70f) · SonarQube **yes** (evidence ev_461cb222bddd40208056) · human no
- Risks: code is the labelled synthetic sample, not a customer repository; model statements are claims only; rely on container and SonarQube evidence

```diff
--- a/src/money.js
+++ b/src/money.js
@@ -2,1 +2,1 @@
-const RATES = { standard: 8, express: 15, standard: 8 };
+const RATES = { standard: 8, express: 15 };
```
