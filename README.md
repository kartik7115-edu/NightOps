# NightOps

**Your autonomous overnight engineering crew.**

NightOps takes a small, human-selected set of SonarQube issues, has an AI developer (Tirion, on a pinned Gemini model) fix
each one inside a locked-down Docker sandbox, proves every fix with tests and a fresh SonarQube analysis, and leaves a
**Morning Report** and dry-run pull-request proposals for a human to approve, reject or send back.

Nothing is trusted because a model said so. Every step is recorded as append-only evidence with a SHA-256 integrity hash per record, and every claim
in the UI is labelled with how it was proven.

> Status: hackathon prototype (Night Shift, December 2026). Windows only. Pull requests are **dry-run only**.

---

## Contents

- [How it works](#how-it-works)
- [Repository layout](#repository-layout)
- [Security boundaries](#security-boundaries)
- [Prerequisites](#prerequisites)
- [Quick start: fixture mode](#quick-start-fixture-mode-no-model-no-docker)
- [Live mode setup](#live-mode-setup)
- [Running an overnight batch](#running-an-overnight-batch)
- [Tests and checks](#tests-and-checks)
- [Configuration reference](#configuration-reference)
- [Known limitations](#known-limitations)
- [Licence](#licence)

---

## How it works

```
 SonarQube (local, 127.0.0.1:9000)
        │  read-only issue sync
        ▼
 NightOps API  (nightops/, Node 24, SQLite, 127.0.0.1 only) ◄──── Frontend console (frontend/, Next.js; server-side reads)
        │  spawns, one at a time
        ▼
 Omega workflow host  (durable checkpoints + mandatory tool journal; guarded recovery)
        │
        ├─ investigate → plan                     deterministic, from SonarQube data
        ├─ develop     → Tirion (Gemini, pinned)  shell denied; its ONLY command tool is the hardened Docker launcher
        ├─ test        → hardened Docker launcher no network, read-only root, non-root, caps dropped, read-only source mount
        ├─ reanalysis  → OPERATOR runs the printed SonarQube scan of the exact tested tree
        ├─ verify      → issue gone, no new issues, analysis version == tested tree hash
        └─ propose PR  → dry-run proposal (nothing is sent to GitHub)
        ▼
 needs_review → human decision: approve · reject · request_changes · hold · retry · resume
        ▼
 Morning Report (new versioned record each time; history is never rewritten)
```

Each fix climbs a **verification ladder**: AI-generated → container-executed → tests passed → SonarQube-confirmed →
human-approved. The UI shows which rungs are proven and the evidence for each.

## Repository layout

| Path | What it is |
|---|---|
| [`nightops/`](nightops/) | Backend: API server, run/batch services, Omega workflow host, adapters (SonarQube, Tirion, Docker, GitHub dry-run), tests. See [`nightops/README.md`](nightops/README.md). |
| [`frontend/`](frontend/) | Operations console and Morning Report (Next.js). Mock or live data source. See [`frontend/README.md`](frontend/README.md). |
| [`m0c/`](m0c/) | **Frozen** M0 Docker hardening (`docker.mjs`: the only `docker run` argument builder) and its validation scripts. |
| [`m0d/d25/`](m0d/d25/) | **Frozen** M0 Tirion harness (`lib25.mjs`), hardened MCP launcher (`launcher/`), recovery supervisor, regression scripts, test templates. |
| `m0d/*.md`, `m0c/M0C_REPORT.md`, `nightops/M1B_REPORT.md` | Summary reports of the security validation milestones. Raw evidence is kept locally and is not published. |
| `package.json` (root) | Pins Omega (`@future-agi/omega-*` 1.4.0), used by the backend and the M0 harness. |

"Frozen" means these files are a reviewed security boundary: NightOps imports them read-only and they are changed only by
a deliberate, separately reviewed decision.

## Security boundaries

- **No model-generated commands on the host.** Tirion runs with shell denied, fail-on-ask permissions, no subagents, no
  hooks, plugins or extra MCP servers. Its only command tool is the hardened launcher, which accepts no command text: it
  runs the project's own tests in a container.
- **Hardened containers** (checked with `docker inspect` on every run): user `1000:1000`, `--network none`, read-only root
  filesystem, `--cap-drop ALL`, `no-new-privileges`, 64 PIDs, 256 MiB memory, source mounted read-only, image pinned by
  digest and never pulled implicitly.
- **Credentials never reach models or containers.** The Gemini key and SonarQube tokens are stored with Windows DPAPI
  (current user only), removed from the environment at start-up, redacted from logs and evidence, and never mounted into
  containers.
- **Model pinning, no automatic fallback.** The run model must equal the harness model. Switching is a manual operator action.
- **Fail-closed durability.** Omega's tool journal is mandatory. Recovery never resumes "the latest checkpoint" blindly:
  a human `retry` starts a new attempt from a pristine copy, and `resume` only replays a step proven complete.
  Exactly-once execution is **not** claimed.
- **Humans decide.** Batches contain 2–3 human-selected issues, processed strictly one at a time. SonarQube re-scans are
  operator-triggered. Approval is required before any PR could be created, and the GitHub adapter is dry-run only.
- **Local only.** The API and SonarQube bind to `127.0.0.1`. There is no authentication (see limitations).

## Prerequisites

| | Fixture mode | Live mode |
|---|---|---|
| Windows 11 (the only tested OS) with Windows PowerShell 5.1 | required | required |
| Node.js **24 or later** (uses built-in `node:sqlite`) | required | required |
| Docker Desktop (Linux containers) | for `test:docker` only | required |
| Hardened test image `node:24.24.0-alpine3.25` pinned by digest | for `test:docker` only | required |
| Tirion **0.4.0.980** at `%LOCALAPPDATA%\Programs\tirion\tirion.exe` | – | required |
| Google Gemini API key (free tier; see the quota note under [Known limitations](#known-limitations)) | – | required |
| ~4 GB free RAM for the SonarQube container | – | required |

No paid services are needed.

## Quick start: fixture mode (no model, no Docker)

Fixture mode serves labelled synthetic data and simulated adapters, so you can explore the API and the UI safely.

```powershell
git clone <this repository> nightops
cd nightops
npm install                      # root: installs Omega (required by the backend)
cd nightops
npm test                         # backend unit + API tests
$env:NIGHTOPS_DEMO = "1"; npm start   # http://127.0.0.1:8787/api/health  (mode: fixture)
```

In a second PowerShell window:

```powershell
cd frontend
npm install
Copy-Item .env.example .env.local     # NEXT_PUBLIC_NIGHTOPS_DATA_SOURCE=mock by default
npm run dev                            # http://localhost:3000
```

To point the UI at the fixture backend instead of browser-side mocks, set `NEXT_PUBLIC_NIGHTOPS_DATA_SOURCE=http` and
`NIGHTOPS_API_URL=http://127.0.0.1:8787` in `frontend/.env.local`.

## Live mode setup

Live mode uses the real local SonarQube, Tirion and hardened Docker. Commands run from the repository root unless noted.

**1. Dependencies and the hardened image**

```powershell
npm install
docker pull node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f   # node:24.24.0-alpine3.25
```

**2. Local SonarQube** (pinned Community Build, `127.0.0.1:9000` only). `init` creates a random admin password and a
read-only reader token and stores them with DPAPI. The `analyze` step records the baseline analysis of the sample repository.

```powershell
cd nightops
node scripts/sonar-local.mjs up
node scripts/sonar-local.mjs init
node scripts/sonar-local.mjs analyze fixtures/repos/sample-service nightops-sample-service
cd ..
```

**3. Gemini key** (stored DPAPI-encrypted in `m0d\d25\secrets\gemini-key.dpapi`, which git ignores; it is never printed):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File m0d\d25\secrets\save-gemini-key.ps1
```

**4. Tirion workspace.** The harness runs Tirion against the disposable workspace `m0d\d25\ws`.

```powershell
New-Item -ItemType Directory -Force m0d\d25\empty-claude-config | Out-Null   # must stay EMPTY (fail-closed guard)
& "$env:LOCALAPPDATA\Programs\tirion\tirion.exe" -C m0d\d25\ws auth set google --local
```

Then create the workspace's Local settings file,
`%LOCALAPPDATA%\Tirion\workspaces\<workspace-id>\config\local-settings.toml`, from this template. Replace `<repo>` with the
absolute path of your clone. The file contains no secret.

```toml
schema_version = 1

[model_profiles.gem35]
provider_profile = "google"
base_model = "gemini-3.5-flash-lite"

[model_profiles.gem31]                 # manual fallback only (set D25_MODEL=gemini-3.1-flash-lite and switch roles)
provider_profile = "google"
base_model = "gemini-3.1-flash-lite"

[roles]
build = "gem35"
plan = "gem35"
ask = "gem35"
orchestrate = "gem35"
freehand = "gem35"
utility = "gem35"

[hooks]
enabled = false

[routing]
enabled = false
judge_enabled = false

[decision_model]
enabled = false

[prompt_cache]
mode = "off"

[provider_profiles.claude_code]        # points at an empty folder, so this route can never authenticate
claude_config_dir = "<repo>/m0d/d25/empty-claude-config"

[provider_profiles.google]
service = "google"

[provider_profiles.google.authentication.primary]
key = "<the credential id created by 'auth set google --local'>"
scope = "local"
source = "stored"

# Tirion 0.4.0.980 sends newer (non-"AIza") Google keys as a Bearer token, which Google refuses.
# The same key is therefore also sent as x-goog-api-key, decrypted on demand by a local helper.
[provider_profiles.google.headers]
x-goog-api-key = "!powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File <repo>\\m0d\\d25\\secrets\\get-gemini-key.ps1"
```

Validate the settings with `tirion -C m0d\d25\ws config validate --strict`. Every live run also starts with a preflight
that makes no model request. It refuses to run unless the provider, pinned model, tool allow/deny lists, fail-on-ask mode,
disabled hooks and plugins, and a clean environment all match.

**5. Start the live backend** (new PowerShell window; the variables apply to that window only):

```powershell
cd nightops
$env:NIGHTOPS_MODE = "live"
$env:NIGHTOPS_SONAR_URL = "http://127.0.0.1:9000"
$env:NIGHTOPS_OPERATOR_LABEL = "night-desk (operator)"
npm start                       # check: http://127.0.0.1:8787/api/health shows mode "live"
```

Do **not** set `NIGHTOPS_SONAR_TOKEN`: the token is read from the DPAPI store. Starting the backend executes nothing.
Work only starts through `POST /api/runs/:id/workflow` or `POST /api/batches/:id/start`.

**6. Frontend against the live backend**: in `frontend/.env.local` set `NEXT_PUBLIC_NIGHTOPS_DATA_SOURCE=http` and
`NIGHTOPS_API_URL=http://127.0.0.1:8787`, then `npm run build; npm start`.

## Running an overnight batch

1. Sync issues: `POST /api/repositories/repo_live_sample/sync-issues`.
2. Create a batch of 2–3 issues: `POST /api/batches {repositoryId, issueKeys, rationale}`. Then start it with
   `POST /api/batches/:id/start` (the console has buttons for both).
3. When a run reaches re-analysis, the runner prints **`OPERATOR_ACTION_REQUIRED`** with the exact
   `node scripts/sonar-local.mjs analyze …` command (also in `nightops/data/batches/<id>/operator-action.json`). Run it.
   Verification only accepts an analysis of the exact tested tree that is also the project's latest analysis.
4. In the morning, review each run (`approve`, `reject`, `request_changes`, `hold`, `retry`, `resume`) and generate the
   Morning Report. Interrupted or uncertain runs pause the batch, and recovery always needs a fresh human decision.

Details: [`nightops/README.md`](nightops/README.md).

## Tests and checks

```powershell
cd nightops;  npm test                 # backend: unit, API, workflow, batch, review (fixture adapters, no model)
cd nightops;  npm run test:docker      # real hardened launcher + docker inspect (needs Docker and the pinned image; no model)
cd m0d\d25;   node d4-mcp-direct.mjs <tag>   # M0 launcher regression: escape, mount, network and argument attacks (no model)
cd frontend;  npm test; npm run lint; npm run typecheck; npm run build
```

The M0 regression writes its evidence to `m0d/d25/evidence/` (git-ignored). The M0 scripts that drive Tirion itself
(`d3-*`, `d4-run.mjs`, `d5-*`) were written for the original development workspace and use its Tirion workspace id. On a
new machine, treat them as reference material.

## Configuration reference

| Variable | Default | Purpose |
|---|---|---|
| `NIGHTOPS_MODE` | `fixture` | `fixture` (simulated adapters) or `live` (real SonarQube, Tirion, Docker; GitHub stays dry-run) |
| `NIGHTOPS_PORT` | `8787` | API port (always bound to `127.0.0.1`) |
| `NIGHTOPS_DB` | `nightops/data/nightops-<mode>.db` | SQLite database; fixture and live never share one |
| `NIGHTOPS_ALLOWED_ORIGINS` | `localhost:5173`, `127.0.0.1:5173`, `localhost:3000` | Browser origins allowed to send writes |
| `NIGHTOPS_SONAR_URL` | – | Live only, required: the local SonarQube URL |
| `NIGHTOPS_SONAR_TOKEN` | DPAPI `sonar-reader-token` | Optional override. Removed from the environment at start-up |
| `NIGHTOPS_SONAR_PROJECT` | `nightops-sample-service` | Baseline SonarQube project key |
| `NIGHTOPS_OPERATOR_LABEL` | `local operator (unauthenticated)` | Label recorded on human decisions (not an identity) |
| `NIGHTOPS_REANALYSIS_WAIT_SEC` / `_POLL_MS` | `1800` / `10000` | How long a run waits for the operator's SonarQube scan |
| `NIGHTOPS_DEMO` | – | `1` seeds demo runs in fixture mode |
| `D25_MODEL` | `gemini-3.5-flash-lite` | Manual model switch; only `gemini-3.1-flash-lite` is the approved alternative |

## Known limitations

- **Windows only.** Secrets use DPAPI, process checks use PowerShell/CIM, and the Tirion harness expects its Windows install path.
- **No authentication.** The API binds to localhost and checks browser origins, but any local program can call it. The
  operator label is not an identity.
- **No real pull requests.** The GitHub adapter is dry-run, and PR "creation" returns the request it would have sent.
- **SonarQube re-scans are manual**, and verification uses a **local SonarQube Community Build** ("Sonar way core"
  profile). That local instance checks each agent fix. Separately, this repository's own code is analysed by
  **SonarQube Cloud** through the GitHub Actions workflow [`.github/workflows/sonarqube.yml`](.github/workflows/sonarqube.yml)
  (secretless OIDC, runs on pushes to `main`). The two analyses cover different code; see
  [`runs/NIGHT_SHIFT_RUN_LOG.md`](runs/NIGHT_SHIFT_RUN_LOG.md).
- **One sample repository.** Live mode targets `nightops/fixtures/repos/sample-service`, a synthetic project with planted
  issues, not a customer codebase.
- **Small, sequential batches.** 2–3 issues per batch, one run at a time, one batch runner at a time.
- **Model quota.** The M0 model-switch report recorded a daily quota of 500 requests for `gemini-3.5-flash-lite` on
  the project used. Check your own quota in Google AI Studio. A run uses up to 14 requests (4 in typical runs).
- **Request-changes feedback is not passed to the model.** A retry after `request_changes` creates a follow-up run from
  the original prompt.
- **Exactly-once execution is not claimed.** Recovery is human-gated and conservative instead.
- **Tirion 0.4 header workaround** for newer Google keys (see the settings template).

## Licence

[MIT](LICENSE). Third-party components keep their own licences: Omega (Apache-2.0, npm dependency), Next.js/React and
frontend packages (MIT and other permissive licences; fonts under OFL-1.1). External tools are installed separately and
not distributed here: Tirion (proprietary), SonarQube Community Build (LGPL-3.0), and Docker images (their respective licences).
