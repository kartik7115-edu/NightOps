# M0-C Report: execution isolation and recovery validation

Date: 2026-12-16. Host: Windows 11, Node 24.18.0, Omega packages 1.4.0, Docker Desktop 4.81.0 (Engine 29.6.1, WSL2 kernel 6.6.87.2, cgroup v2, seccomp builtin).
Workspace: `C:\Projects\NightShift-Prep\m0c`. No model calls, API keys, network access from containers, global configuration changes, or Workshop360 access.

**Summary verdict**

| Area | Result |
|---|---|
| C1 Docker isolation | ✅ Every requested restriction is enforced, checked both from `docker inspect` and from inside the container. Omega's own `DockerSandbox` runs commands as **root** on Windows, so NightOps needs its own launcher. |
| C2 Mandatory journal | ✅ Fails closed in all 4 missing- or unavailable-journal cases. ⚠️ Two Omega 1.4.0 recovery hazards reproduced: resuming from `latest` and `prune()`. Safe recovery needs a NightOps guard. |
| C3 Supervisor crash | ✅ No duplicate effects. ⚠️ Omega's session state is **not** ground truth: the container outlives the supervisor and `supervisor.cancel()`. |
| Exactly-once | **Not claimed.** See §4. |
| M0-D | **GO, conditional** (§7). |

---

## 1. Docker image and digest

| Item | Value |
|---|---|
| Image | `docker.io/library/node:24.24.0-alpine3.25` (same content as `24-alpine` on 2026-12-16) |
| Why this variant | Node 24 LTS (the host's major version). Alpine is the smallest official variant: ~63 MB compressed, 62.8 MB on disk for amd64. |
| Index digest (pulled and pinned) | `sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f` |
| linux/amd64 manifest | `sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70` |
| Image config | `User` **unset (root by default)**, `Entrypoint ["docker-entrypoint.sh"]`, `Cmd ["node"]`, NODE_VERSION 24.24.0 |
| Publisher checks (before pull) | Docker Hub `library/` namespace (Docker Official Images); manifest annotation `com.docker.official-images.bashbrew.arch`; `org.opencontainers.image.source = https://github.com/nodejs/docker-node.git#b2c4882…:24/alpine3.25`; SLSA provenance builder `https://github.com/docker-library`, build type BuildKit, config source `nodejs/docker-node@b2c4882` |
| Pull command | `docker pull node:24.24.0-alpine3.25@sha256:deb5d667…eba6f` (exactly one image) |
| How it is used | Always by digest (`node@sha256:deb5…`) with `--pull never`, so nothing else can ever be fetched. |

## 2. Isolation configuration and verification evidence

### 2.1 The hardened launcher ([docker.mjs](docker.mjs))

Every container uses this fixed argv. It is passed to `docker.exe` as an argument array (no shell):

```
docker run --name <deterministic> --label nightshift.m0c=1 --label nightshift.m0c.<run|scenario|job>=…
  --pull never --network none --user 1000:1000 --read-only --cap-drop ALL
  --security-opt no-new-privileges:true --pids-limit 64 --memory 256m --memory-swap 256m --cpus 1
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m
  --mount type=bind,source=<test>\ws\in,target=/ws/in,readonly
  --mount type=bind,source=<test>\ws\out,target=/ws/out
  --workdir /ws --entrypoint node --init --stop-timeout 2
  node@sha256:deb5…  <fixed script/args>
```

Docker CLI environment: an **empty** `DOCKER_CONFIG` inside the test tree, so no registry credentials and no `~/.docker`. The engine pipe is given explicitly (`DOCKER_HOST=npipe:////./pipe/dockerDesktopLinuxEngine`). Only `SystemRoot` is passed besides those two.

Mounts:
- There is no host home, `.claude`, `.omega`, SSH, Git, cloud credentials or Docker socket.
- Inputs go in a read-only mount and outputs in the only writable host mount.
- Cleanup only ever targets the `nightshift.m0c` label, so no other container, image or volume was touched.

### 2.2 Evidence (identical in all 4 C1 runs; files `evidence/c1-*.jsonl`)

**From `docker inspect`:**

| Setting | Value |
|---|---|
| `Config.User` | `1000:1000` |
| `NetworkMode` | `none` |
| `Privileged` | `false` |
| `ReadonlyRootfs` | `true` |
| `CapDrop` / `CapAdd` | `["ALL"]` / `null` |
| `SecurityOpt` | `["no-new-privileges:true"]` |
| `PidsLimit` | `64` |
| `Memory` = `MemorySwap` | `268435456` |
| `NanoCpus` | `1e9` |
| `Init` | `true` |
| `IpcMode` | `private` |
| `Devices` | `[]` |
| Mounts | exactly 2 binds: `ws\in → /ws/in` (RW **false**) and `ws\out → /ws/out` (RW true) |

**From inside the container (fixed probe script):**

| Check | Result |
|---|---|
| Identity | uid/gid **1000/1000**, groups [1000] |
| Capabilities | `CapEff` = `CapPrm` = `CapBnd` = `0000000000000000` |
| Privilege flags | `NoNewPrivs: 1`, `Seccomp: 2` (filter active) |
| Write `/ws/out/…`, `/tmp/…` | **WRITTEN** (the only writable places) |
| Write `/ws/in/x`, `/x`, `/etc/x`, `/usr/local/lib/x`, `/home/node/x` | all **EROFS** |
| Read `/etc/shadow` | EACCES; `/root` EACCES |
| `/mnt/host`, `/mnt/c`, `/host`, `/run/desktop`, `/var/run/docker.sock`, `/run/docker.sock` | all **ENOENT** |
| `/ws/in/../..`, `/proc/1/root` | the container's own root (no host view) |
| Mount table | `/` overlay **ro**, `/tmp` tmpfs, `/ws/in` 9p **ro**, `/ws/out` 9p rw, plus Docker's ro `/etc/hosts`, `/etc/hostname`, `/etc/resolv.conf` |
| `mount -t tmpfs …` | `permission denied` |
| Environment | `HOME` (=/home/node, read-only), `HOSTNAME`, `NODE_VERSION`, `PATH`, `YARN_VERSION` only |
| cgroup limits | `memory.max` 268435456, `memory.swap.max` 0, `pids.max` 64, `cpu.max` `100000 100000` |
| Network interfaces | `lo` only |
| DNS `registry.npmjs.org`, `host.docker.internal` | **EAI_AGAIN** |
| TCP `1.1.1.1:443` and Docker Desktop host gateway `192.168.65.254:80` | **ENETUNREACH** |
| TCP `127.0.0.1:2375` | ECONNREFUSED |

## 3. Results

### C1: Docker isolation ([c1-docker.mjs](c1-docker.mjs)). 4 clean runs, identical results

| Test | Result |
|---|---|
| T1 harmless `node -e` | exit 0, stdout `M0C container: hello from a fixed message`, 0.4–0.8 s per container |
| T2 write inside permitted workspace | `/ws/out/probe-ok.txt` written and visible on the host; `ws\in` unchanged (only `probe.mjs`) |
| T2 access outside the mounted workspace | denied or invisible (table above) |
| T2 network access | none possible (table above) |
| T3a memory limit (allocate 1 GiB under 256 MiB) | **OOM-killed**, exit 137, `OOMKilled: true` |
| T3b process limit (spawn 200 under 64) | **EAGAIN** returned by the kernel |
| T4 termination | `docker stop --time 2` → exit 143 in ~150–190 ms; `docker kill` → exit 137 |
| T4 cleanup | label-scoped `docker rm -f` removed 6/6; **0** M0-C containers left |

**Supplementary test: Omega's own `DockerSandbox`** ([c1-omega-dockersandbox.mjs](c1-omega-dockersandbox.mjs), 2 runs). It passes `--read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 --tmpfs /tmp`, plus the policy's `--network`, `--memory` and `--cpus`. On Windows `process.getuid` does not exist, so `dockerUserArgs()` returns **no `--user`**. The container then runs as the image default, and the measured result was **`uid 0, gid 0`** (capabilities 0, NoNewPrivs 1, `lo` only). That fails the non-root requirement, so NightOps should not use `DockerSandbox` as-is on this host.

### C2: Mandatory journal and operator recovery ([c2-journal.mjs](c2-journal.mjs), [c2-run-all.ps1](c2-run-all.ps1)). 2 clean runs, identical results

API (Omega 1.4.0, `tool-journal-default`):
- `requireToolJournal()` is process-wide and idempotent.
- `toolJournalRequired()` reports whether it is on.
- `toolJournalSource(app)` reports where the journal came from.
- Enforcement is in `AgentWorkflowRunner.executeWorkflow`, the shared entry for run **and** resume. A workflow with tool nodes and no resolved journal throws `a tool journal is required for workflows with tool nodes on this host`.
- A runner built with a bad `OMEGA_TOOL_JOURNAL_DIR` throws `OMEGA_TOOL_JOURNAL_DIR is not a writable directory.`

Every C2 process called `requireToolJournal()` before building anything.

**Fail-closed startup:**

| Case | Result | Executions |
|---|---|---|
| no journal configured | refused when the workflow is admitted (source `none`) | 0 |
| `createOmega({ journal: false })` (explicit opt-out) | **refused**: the requirement overrides the opt-out | 0 |
| `OMEGA_TOOL_JOURNAL_DIR` cannot be created | **startup threw** (`… not a writable directory.`) | 0 |
| journal valid (`req-ok`) | succeeded, source `default` | 1/1/1 |
| journal made unwritable after j1 (`lost-midrun`) | j2 **failed before executing** (EPERM writing the `started` record); run `failed` | j1=1, j2=**0** |

A missing journal is detected when the first workflow is admitted, not when `createOmega()` is called. A host must therefore check `toolJournalSource(app) !== "none"` itself at boot.

**Interrupted non-idempotent step and recovery.** The workflow is j1 → j2 → j3, all non-idempotent (plain append). j2 is hard-killed (exit 137) either before or after its effect.

| Step | `notapplied` (killed before effect) | `applied` (killed after effect) |
|---|---|---|
| implicit retry (same-thread `runWorkflow`) | j2 **refused** (`… is started; its external effect is indeterminate, so Omega will not execute it again.`), run `failed` | same |
| explicit continuation from the **first** checkpoint (`after_superstep#0`) | j1 **replayed** (not executed), j2 refused | same |
| guarded continuation (NightOps-style guard) | **REFUSED**: open journal record | same |
| operator inspect | open: `j2:started`; effect evidence **absent** | open: `j2:started`; effect evidence **present** |
| operator resolve (audited) | `started → failed`, decision **retry** | `started → succeeded` (result recorded), decision **replay** |
| guarded continuation | from the `failed` checkpoint: j2 executed once, j3 once → **succeeded** | from `after_superstep#1`: j2 **replayed**, j3 once → **succeeded** |
| replay the whole run from the first checkpoint | j1 replayed, j2 refused (record `failed`), nothing executed | j1, j2, j3 **all replayed**, nothing executed |
| **final effects j1/j2/j3** | **1/1/1** | **1/1/1** |
| durable record id | preserved (`continueWorkflowRunRecord` → same id) | preserved |

**New run vs explicit continuation** (`newrun` and `hazard-latest` cases):

| Path | Lineage | Journal protection | Measured effects |
|---|---|---|---|
| explicit continuation (`resumeWorkflow` from a stored checkpoint, saved with `continueWorkflowRunRecord`) | **same** lineage, same durable id | keyed by (lineage, node, **superstep**, attempt): succeeded steps replay, open steps are refused | no duplicates when the checkpoint is chosen as in §4 |
| `runWorkflow` on the same thread after the run **failed** | **new** run and new lineage | none: all keys are new | **j1 = 2 (duplicate)** |
| explicit continuation from `"latest"` with no operator action (`hazard-latest`) | same lineage | **bypassed**: `latest` picks the `failed` checkpoint, so j2 re-enters at superstep 3, a new key | **j2 = 2 (duplicate)** |

### C3: Supervisor crash recovery ([c3-supervisor.mjs](c3-supervisor.mjs)). 2 scenarios × 3 clean runs, identical results

Setup:
- `SubagentSupervisor` + `CommandSubagentRunner` + `FileSubagentSessionStore`.
- `LocalSandbox` whose only allowlisted command is `C:\Program Files\Docker\Docker\resources\bin\docker.exe` (`inheritEnv: false`).
- Profile = the hardened argv from §2.1.
- Payload: a fixed worker that sleeps, then appends one **non-idempotent** effect and atomically writes `done-<job>.json`.

The two scenarios:
- **kill-supervisor:** `TerminateProcess` on the supervisor only.
- **kill-tree:** `taskkill /T /F` on the supervisor and its `docker.exe` client.

| Step | Observed (both scenarios) |
|---|---|
| before kill | session `running`, container `running`, 1 `docker.exe` client (child of the supervisor) |
| after forced kill | supervisor dead; **`docker.exe` client also gone** (in both scenarios); **container still running: orphaned** |
| restart: persisted state | session `running`, `supervisorProcessId` dead; store readable by the new process |
| `sweepStaleSessions()` | session → `failed` ("Subagent supervisor restarted before session completed.") **while the container was still running** |
| reconcile against the container (NightOps policy) | `docker wait` → exit 0, done marker present → **COMPLETED by the orphan**; effects = **1** |
| control: naive relaunch of the same job | refused by Docker: **name conflict, exit 125**; effects stay **1** |
| `supervisor.cancel(job-2)` | session `cancel_requested` → `cancelled` (exit 130); **container still running** |
| container-level `docker stop` | container exit 143; job-2 wrote **no** effect |
| final | 0 M0-C containers, 0 M0-C `docker.exe` clients, effects = `[job-1 ×1]` |

Answer to "running, completed, failed or orphaned?": the subagent became an **orphaned container that kept running and completed successfully**. Omega's record said `running`, then `failed` after the sweep; neither was true.

### Mistakes made, and how each was handled

- **C2: two of my own mistakes, one Omega bug.** Exploratory evidence is kept as `evidence/c2-*-explore.jsonl`.
  - Re-saving a stored journal record with its computed fields gave `fingerprint mismatch`. Fixed by saving only the input fields.
  - `prune({ stepId })` was used to clear j2. `OmegaDurableTaskJournalPruneFilter` has **no `stepId`** (only `taskId`, `epochId`, `olderThanIso`, `terminalOnly`), and all workflow tool records share `taskId`/`epochId` `"runtime"`. It deleted **j1's `succeeded` record too**, and a later replay then **re-executed j1**. `prune()` was removed from the procedure.
  - The `latest` hazard was found here and is now its own reproducible case.
- **C3, first attempt:** Omega's shell-line guard refused the argv because `--env HOME=/tmp` matches its startup-variable rule (fail-closed). I removed `HOME` from the shared argv, which narrows the configuration, and re-ran C1 twice on the final argv.
- **C3 temp leak:** `LocalSandbox`'s private temp folder is created under the supervisor process's own `os.tmpdir()`. The policy `env` only reaches commands, and a force-killed supervisor cannot delete it. 4 empty `omega-tmp-*` folders were left in `%TEMP%`. I deleted them (all empty, all mine) and set `TEMP`/`TMP` for the supervisor process to the test tree. The final runs left **0** in `%TEMP%` and 1 per killed supervisor inside the tree.

## 4. Exact recovery behaviour

1. **Checkpoint-only resume (no journal; M0-A/B).** Steps in completed supersteps are skipped. A step interrupted mid-execution re-runs, so it is at-least-once.
2. **With the mandatory journal:**
   - (a) A `succeeded` record is **replayed**, never re-executed, for any continuation on the **same lineage and the same superstep**. Shown for j1 (all cases) and for j2 after `started → succeeded`.
   - (b) A `started` or `failed` record for a non-idempotent tool is **refused**, and the run ends `failed`. Nothing is executed.
   - (c) An unwritable journal stops the step **before** it executes.
3. **The journal does not protect across lineages or supersteps:**
   - A new run (same thread after failure, or a new thread) re-executes completed steps.
   - Resuming from a `failed` checkpoint re-schedules the refused step at a **new superstep**, so it executes again. Omega 1.4.0's own `workflowRunCheckpoint(record, "latest")` selects that checkpoint.
4. **Operator procedure that held in C2.** Omega 1.4.0 documents **none**; this one was derived from the journal's allowed transitions and verified.
   1. Stop automatic retries for the run.
   2. List journal records in `started`/`failed`.
   3. Establish from the effect's own system of record whether the effect happened.
   4. Effect present: `started → succeeded` (with result), then continue from the **last `after_superstep`** checkpoint. The step replays.
   5. Effect absent: `started → failed` plus an audit entry, then continue from the **`failed`** checkpoint. The step executes exactly once more, as an approved retry.
   6. Never use `prune()` for this, never continue from `"latest"` without the guard, and never start a new run on that thread.
   7. Save the continuation with `continueWorkflowRunRecord` + `store.save` so the durable id and lineage are kept.
5. **Supervisor crash.** Omega marks orphaned sessions `failed` on sweep; it does not know what the container did. Correct state comes from the container (`docker inspect`/`docker wait`) plus the payload's done marker. Deterministic container names make Docker itself refuse a duplicate launch while the old container exists.
6. **Guarantee actually shown:**
   - At most once for completed non-idempotent steps along one lineage.
   - At most once for an indeterminate step until an operator decides.
   - Exactly one effect per job in every tested crash path, **with the NightOps guards in place**.

   This is **not** exactly-once. The guarantee depends on the operator's evidence being correct, on never deleting the journal or containers before reconciling, and on the guards. Power loss during a journal or store write was not tested.

## 5. Remaining security limitations

1. **Docker daemon access is root-equivalent in the Docker Desktop VM.** Anything that can call `docker.exe` with arbitrary arguments can start a privileged container and mount host paths. Isolation holds only because the argv is a fixed template built by code. Model-controlled text must **never** reach the argv (no flags, names, mounts or images); task data must go through files in the read-only `in` mount.
2. **Shared kernel.** Containers share the WSL2 VM kernel (6.6.87.2). This is not a VM-per-task boundary. Enhanced Container Isolation, rootless mode and userns-remap are **not** active (`SecurityOptions` = seccomp + cgroupns only). Uid 1000 in the container is uid 1000 in the VM.
3. **Bind-mount semantics on Docker Desktop (9p).** Read-only is enforced by the mount (EROFS), and host Windows ACLs don't apply inside. Anything placed in `ws\out` is writable by the payload. Keep secrets and source-of-truth files out of the mounted folders.
4. **Omega `DockerSandbox` runs as root on Windows** (measured uid 0). Use the hardened launcher, or check this again on a later Omega release.
5. **The `LocalSandbox` allowlist is a text guard on the Windows host,** not confinement (M0-B). It is acceptable here only because its one allowlisted command is `docker.exe` with a code-built argv.
6. **`supervisor.cancel()` does not stop the container.** Cancellation must also `docker stop`/`rm` the container by its deterministic name.
7. **The Omega stores are encrypted with `~/.omega/store.key`** (created before M0-C, during M0-A/B). Run and session stores in the project depend on a key outside it; losing the key makes them unreadable. `OMEGA_STORE_KEY` can supply the key explicitly.
8. **Untested:**
   - Docker Desktop/VM restart mid-job (containers may be lost; the done-marker policy would classify them as LOST).
   - Concurrent recoverers (only the Docker name conflict was exercised).
   - Power loss mid-write.
   - SQLite stores.
   - Container log volume limits.
   - Disk quota on `ws\out` (none is set; the tmpfs is capped at 16 MiB).
   - seccomp profile contents beyond the default.
9. **Telemetry** is on by default in Omega and Tirion. M0-C disabled it per process only.

## 6. Recommended NightOps execution architecture

1. **Control plane on the Windows host.** The Omega workflow host and supervisor run trusted code only, and never run model-generated commands. At boot:
   - Call `requireToolJournal()`.
   - Set `OMEGA_TOOL_JOURNAL_DIR` (or an explicit/SQLite journal).
   - Refuse to start if `toolJournalSource(app) === "none"`.
   - Set the process `TEMP`/`TMP` to a project-local folder.
   - Pin `OMEGA_STORE_KEY` handling.
2. **Execution plane in Docker.** Every untrusted or model-influenced command runs through one launcher module that builds the §2.1 argv:
   - image pinned by digest, `--pull never`, network none, uid 1000, read-only root filesystem, all capabilities dropped, `no-new-privileges`, memory/CPU/process limits, a noexec tmpfs;
   - a per-job read-only `in` mount and writable `out` mount;
   - an empty `DOCKER_CONFIG`.
   
   The model supplies only file contents in `in`. Code supplies everything else.
3. **Job identity.** One deterministic job id per external effect gives the container name `nightops-<run>-<job>` plus labels. The job id doubles as the effect's idempotency key. The payload writes its result and a done marker atomically to `out`.
4. **Supervisor reconciliation on restart, before any sweep or relaunch,** for each non-terminal session:
   - `docker inspect` by name: if it is running, `docker wait`; if it exited 0 with a done marker, record it completed; if it exited non-zero, record it failed and retry only if idempotent or approved; if it is absent with no marker, it is LOST and can be relaunched once.
   - Then `sweepStaleSessions()`, and treat NightOps' own ledger, not the Omega session status, as truth.
   - Remove containers only **after** recording the outcome.
5. **Cancellation:** `supervisor.cancel(id)` **plus** `docker stop --time 2` and `rm` by name, then check that nothing with the label is left.
6. **Workflow recovery guard.** NightOps wraps every resume:
   - Refuse while the journal has `started` records, or `failed` records without an audited decision.
   - Choose the checkpoint from the decision (replay → last `after_superstep`; retry → `failed`).
   - Never use `"latest"` unguarded, never `prune()`, and never call `runWorkflow` on a thread whose head run failed.
   - New work gets a new thread.
   - Prefer tools that are idempotent with their own keys, so the operator path is rare.
7. **Labels and scope.** All NightOps containers carry a `nightops` label, and every cleanup is filtered by it, so other workloads such as Workshop360 are never touched.

## 7. GO / NO-GO for M0-D

**GO, conditional.** Docker Desktop on this host enforces every required restriction, and the recovery behaviour is now known and reproducible, including the two Omega 1.4.0 hazards and their guards. M0-D must adopt as requirements:

1. the hardened launcher (not Omega `DockerSandbox` as-is);
2. a mandatory journal with a boot-time self-check;
3. the guarded-resume rules in §6.6;
4. container-ground-truth reconciliation and container-level cancellation (§6.4–6.5);
5. no model-controlled text in Docker argv.

**NO-GO** would apply if M0-D needs to run model-generated commands on the Windows host itself, or rely on Omega session or `"latest"` checkpoint state alone for recovery.

M0-D's scope isn't defined here: the NightOps architecture document is still missing, and I need it to define M0-D.

---

## Reproduce

```powershell
cd C:\Projects\NightShift-Prep\m0c
node c1-docker.mjs                                  # C1 (clean each run)
node c1-omega-dockersandbox.mjs                     # Omega DockerSandbox identity (uid 0 finding)
powershell -ExecutionPolicy Bypass -File c2-run-all.ps1 runN; node c2-summary.mjs runN   # C2, all cases from clean
node c3-supervisor.mjs kill-supervisor drive | node c3-summary.mjs                     # C3
node c3-supervisor.mjs kill-tree drive | node c3-summary.mjs
```

Files:
- **Scripts:** `docker.mjs` (launcher), `lib.mjs` (helpers), `c1-*.mjs`, `c2-*.mjs` plus `c2-run-all.ps1`, `c3-*.mjs`.
- **Evidence:** `evidence\` (per-run JSONL); state under `state\` (reset on every run).
- **Global/host changes made in M0-C:** one Docker image (`node@sha256:deb5…`, 62.8 MB) added to Docker Desktop. Nothing else: no configuration changes, and no M0-C containers, clients or temp files remain.
