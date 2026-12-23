# NightOps frontend

Your autonomous overnight engineering crew — operations console and Morning Report.

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # vitest: mapping, errors, ladder, trust rendering, mock invariants
npm run lint && npm run typecheck && npm run build
```

## Data sources (`.env.example`)

- `NEXT_PUBLIC_NIGHTOPS_DATA_SOURCE=mock` (default): fixtures, labelled **SIMULATED DATA**, with two snapshots of one night
  (Night · 03:12, Morning · 07:30). Decisions are simulated in the browser tab and never sent anywhere.
- `NEXT_PUBLIC_NIGHTOPS_DATA_SOURCE=http` + `NIGHTOPS_API_URL` (default `http://127.0.0.1:8787`): the NightOps backend.
  All reads happen on the Next.js server; every write goes through a server action. No silent fallback to mock data:
  an unreachable backend, 502/503 upstream error or contract mismatch is shown as such.

### Real backend (M1-E)

```bash
# terminal 1 (nightops/)            # terminal 2 (frontend/, .env.local)
npm start                            NEXT_PUBLIC_NIGHTOPS_DATA_SOURCE=http
                                     NIGHTOPS_API_URL=http://127.0.0.1:8787
                                     npm run build && npm start
```

Writes used: `POST /api/runs/:id/decisions` (approve, reject, request_changes, retry, resume, hold, cancel, unblock; PR approve/reject;
sends `expectedStatus`, so a stale decision is refused with 409), `POST /api/runs/:id/workflow` (run, resolve, guarded),
`POST /api/batches/:id/start`, `POST /api/batches/:id/report` (new version; earlier versions stay readable via `?version=`).
The actor is the backend's `NIGHTOPS_OPERATOR_LABEL`; the UI sends none. A decision is shown as applied only when the backend
returns `applied`. SonarQube scans stay operator-triggered: the UI shows the command, it never runs it.

## Model (mirrors `nightops/src/domain`)

Batch (one overnight execution, 2–3 runs, sequential) → Run (one SonarQube issue) → Attempts → Evidence (append-only, with a trust label).
Fix ladder: generated → tests_passed → sonar_verified → human_approved, or rejected. PRs are dry-run proposals unless a GitHub number exists.
Values the backend does not provide are shown as **unavailable**, never estimated.

## Layout

- `src/lib/domain` — types, trust, ladder, presentation state.
- `src/lib/api/contract.ts` — the only data surface pages use. `http/` maps backend JSON (`map.ts`), `mock/` serves `src/mocks/fixtures`.
- `src/components`, `src/app/(console)` — the eight sections.
