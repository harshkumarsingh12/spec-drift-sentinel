# Spec Drift Sentinel

**Keeps code honest to its specification.**

Built for **Deploy or Die** — HowToAlgo x GDG on Campus KIIT, Track B (Developer Productivity Tools).

**🔗 Live dashboard: [spec-drift-sentinel.onrender.com](https://spec-drift-sentinel.onrender.com/)**
— no install needed. Click through Inbox → a diff-viewer verdict → Matrix → Timeline. It's
reading real, live-generated data (see [Deployment](#deployment)), not a static screenshot.

---

## For reviewers — start here

**Fastest path, 2 minutes, no install.** Open the
[live dashboard](https://spec-drift-sentinel.onrender.com/) and click through:

1. **Home** — live counts, pulled from the real audit log and the real spec at request time.
2. **Inbox** — pending verdicts. Notice the regression has no Approve button and doesn't
   link anywhere — that's deliberate, not missing functionality (see AC-1).
3. **Click an "intentional change" row** → the diff viewer, the one screen that matters: the
   proposed test change shown next to the acceptance criterion cited as its authorisation,
   with Approve and Reject styled **identically on purpose** (a prominent Approve would nudge
   reviewers into rubber-stamping, which is the exact failure mode this product exists to stop).
4. **Matrix** — every criterion in `spec/PRD.md`, colour-coded by coverage status computed by
   scanning the actual repo tree for `@covers` annotations — not hand-typed.
5. **Timeline** — every decision ever recorded, oldest to newest, with who ratified it.

**Try clicking Approve or Reject** on a pending verdict. It's a real write to the audit log —
the row disappears from the inbox and appears in the timeline immediately, because every page
reads `.sentinel/audit.jsonl` fresh on each request (no build-time caching). If you want to see
this without altering the live demo state, do it locally instead (below).

**How to tell this isn't a hand-built mockup:** the dashboard's content comes from
[`web/scripts/seed-audit-log.mjs`](web/scripts/seed-audit-log.mjs), which runs the real
`runClassify` pipeline (`src/commands/classify.ts` — the same code `sentinel classify` uses)
with a scripted model response instead of a live network call, so it's reproducible on every
deploy. Verdict IDs are real UUIDs assigned at classify time, not fixture strings.

### The 5 non-negotiable gate items

| # | Item | Where |
|---|---|---|
| 1 | Architecture document | [`ARCHITECTURE.md`](ARCHITECTURE.md) |
| 2 | Agent rules | [`AGENTS.md`](AGENTS.md) |
| 3 | Working code | [live dashboard](https://spec-drift-sentinel.onrender.com/), or run it yourself below |
| 4 | Custom agent + custom skill | [`AGENTS_AND_SKILLS.md`](AGENTS_AND_SKILLS.md) |
| 5 | Green CI/CD pipeline | [Actions tab](https://github.com/harshkumarsingh12/spec-drift-sentinel/actions) — most recent run |

### Run it yourself, ~10 minutes, no API key needed

```bash
git clone https://github.com/harshkumarsingh12/spec-drift-sentinel.git
cd spec-drift-sentinel
npm install && npm test           # 102 unit tests
npm run sentinel -- arch          # deterministic architecture check
npm run sentinel -- trace         # acceptance criterion → code → test matrix

cd web
npm install && npm run dev        # http://localhost:3000 — real data, same as the live site
npx playwright test               # 18 end-to-end specs against the real dashboard
```

### See the classifier make a real model call, ~2 minutes, needs your own free API key

Jump to [Demo script](#demo-script) — it walks through both verdict paths (a genuine
regression and a spec-authorised change) against a live model, end to end, including
ratifying the result in the dashboard.

---

## The problem

When an end-to-end test fails, two very different things may have happened:

| | What it means | What should happen |
|---|---|---|
| **Regression** | The code broke a contract the spec still asserts | The test is right. CI stays red. |
| **Intentional contract change** | The spec moved; the test is stale | The test should be updated — deliberately |

Nothing in a normal CI run tells you which. So teams treat both the same way: rewrite the
test until the pipeline goes green. That trains people to silence tests without asking which
situation they were in, and specifications rot into fiction.

## What we're building

Spec Drift Sentinel makes that call explicit.

1. It parses the acceptance criteria out of `spec/PRD.md`.
2. It maps each criterion to the code and tests that claim to implement it.
3. When a test fails, it classifies the failure as a **regression** or an **intentional
   contract change** — and to call something intentional it must cite the exact acceptance
   criterion that authorises it.
4. For a regression, CI stays red and the broken contract is named. No test is touched.
5. For an authorised change, it drafts an updated test and sends it to the **web dashboard**
   as a proposal, alongside the criterion it cites.
6. A human approves or rejects. Only then is anything applied.
7. Every decision — automated and human — lands in an append-only audit log.

A verdict that cannot cite a real criterion is downgraded to a regression. The model cannot
argue its way past that check; it's enforced in code, not in the prompt.

## The web dashboard

The approval gate is a real interface, not a CLI prompt. Four views:

| View | Purpose |
|---|---|
| **Drift inbox** | Every pending verdict awaiting human ratification |
| **Diff viewer** | The proposed test change side by side with the criterion cited as authorisation, plus approve / reject |
| **Traceability matrix** | Acceptance criterion → code → tests, colour-coded by coverage status |
| **Audit timeline** | Every decision in order: verdict, reasoning, who ratified it, when |

The diff viewer is the heart of it. Showing the proposed change *next to* the criterion that
supposedly permits it means the reviewer can check the claim rather than trust it.

---

## Architecture

### Design principle

**Determinism where determinism is possible.** Exactly one question in this system needs a
language model: *did the specification authorise this behaviour change?* Everything else —
parsing criteria, walking the import graph, building the traceability map, recording
decisions — is ordinary computation and is written as such.

This keeps the unreliable surface small and auditable. It also means the deterministic half
works with no API key at all, which is what you fall back on when free-tier quota runs out.

### Layers

```
┌─────────────────────────────────────────────────────────────────┐
│  Layer 1 — deterministic  (no LLM, no API key required)         │
│                                                                 │
│    src/analyzers/architecture.ts   import-graph rule checks     │
│    src/analyzers/traceability.ts   AC → code → test mapping     │
└─────────────────────────────────────────────────────────────────┘
┌─────────────────────────────────────────────────────────────────┐
│  Layer 2 — agent-driven                                         │
│                                                                 │
│    src/agent/classifier.ts   regression vs intentional change   │
│    src/agent/proposer.ts     drafts a candidate test diff       │
│    src/agent/provider.ts     NVIDIA → Groq failover on 429      │
└─────────────────────────────────────────────────────────────────┘
┌─────────────────────────────────────────────────────────────────┐
│  Ratification and record                                        │
│                                                                 │
│    web/             dashboard: inbox, diff viewer, matrix       │
│    src/audit/log.ts append-only JSONL decision log              │
└─────────────────────────────────────────────────────────────────┘
```

### Flow

```
spec/PRD.md ──┐
              ├──> traceability map (AC → code → tests)
codebase ─────┘
                     │
git diff ────────────┤
                     ▼
           affected criteria identified
                     │
       test run → failures
                     ▼
         ┌──── drift-classifier ────┐
         │ regression? intentional? │
         └────────────┬─────────────┘
    regression        │        intentional_change (must cite an AC)
         │            │              │
   CI stays red,      │      propose-playwright-test
   contract named,    │      drafts a diff
   no test touched    │              │
         │            │              ▼
         └────────────┴──────> dashboard: human approves or rejects
                                      │
                                      ▼
                              audit log (append-only)
```

### The custom agent and skill

| | Name | Role |
|---|---|---|
| **Agent** | `drift-classifier` | Decides regression vs intentional change. Must cite an `AC-n`; the citation is verified against the parsed spec, not trusted. |
| **Skill** | `propose-playwright-test` | Drafts the updated test. Throws if handed anything other than an authorised intentional change. |

Both are documented in detail in [`AGENTS_AND_SKILLS.md`](AGENTS_AND_SKILLS.md).

### Safety properties

Enforced in code and covered by tests — not merely intended:

1. An `intentional_change` citing a criterion that doesn't exist is downgraded to
   `regression`.
2. `propose()` throws unless the verdict is an authorised `intentional_change` whose cited
   criterion matches the one supplied.
3. No code path writes a proposed diff to a test file. Application requires a human decision.
4. Deterministic checks run correctly with no provider configured.

### Data model

`src/types.ts` is the **frozen contract** between the analysis backend and the dashboard.
The frontend builds against mocks shaped like these while the backend is still being written,
so neither half of the team blocks the other.

| Type | Purpose |
|---|---|
| `AcceptanceCriterion` | An `AC-n` parsed from the PRD, with its prose and source line |
| `TestFailure` | A failing test, normalised from the runner's report |
| `Verdict` | Kind, cited AC, confidence, reasoning, optional proposed diff |
| `AuditEntry` | One append-only row: decision, ratifier, diff hash, timestamp |
| `DependencyRule` / `ArchitectureViolation` | A declared boundary and a concrete breach |
| `TraceabilityRow` | A criterion with the code and tests claiming to cover it |

### Stack

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript on Node 22+ | Playwright is native here; trivial GitHub Actions support |
| Dashboard | Next.js + React | The ratification UI |
| Tests | `node:test` | Built in — no runner dependency, fast CI |
| E2E | Playwright | Tests the dashboard, and is the class of test the tool reasons about |
| LLM primary | NVIDIA Build | Bulk inference loop, free tier, no card |
| LLM fallback | Groq | Fall through on 429 rather than waiting it out |

---

## Getting started

### Prerequisites

- [ ] **Node 22 or newer** — `node --test` needs glob support that Node 20 lacks
- [ ] Git
- [ ] An [NVIDIA Build](https://build.nvidia.com) account → `nvapi-...` key *(save it immediately, it's shown once)* — **only needed for `sentinel classify`**, the dashboard itself runs without one
- [ ] A [Groq](https://console.groq.com) account → `gsk_...` key, as fallback

> **Generate your own keys.** Free-tier limits are per account, so four members with four
> keys is four times the capacity. If you just want to see the dashboard, skip all of this
> and use the [live deployment](https://spec-drift-sentinel.onrender.com/) instead.

### Setup

```bash
git clone https://github.com/harshkumarsingh12/spec-drift-sentinel.git
cd spec-drift-sentinel
npm install               # also creates .env for you from the template
npm test                  # should be green before you change anything

# paste your own keys into .env, then:
npm run check:providers   # confirms both providers actually respond
```

`.env` is created automatically on install and is gitignored — it never gets committed, so
each person's keys stay on their own machine.

### Setup checklist

- [ ] `node --version` reports 22 or higher
- [ ] `npm install` completed without errors
- [ ] `npm test` is green — 107 tests passing
- [ ] `.env` populated with **your own** keys
- [ ] `npm run check:providers` reports 2 working
- [ ] `npm run sentinel -- arch` runs and passes
- [ ] You've read [`CONTRIBUTING.md`](CONTRIBUTING.md) and know which paths you own

## Commands

```bash
npm test                        # build, then run the unit tests
npm run typecheck               # type-check without emitting
npm run build                   # compile to dist/
npm run lint                    # ESLint
npm run lint:fix                # ESLint, fixing what it can
npm run check:providers         # verify both LLM providers respond

npm run sentinel -- arch        # dependency rules — deterministic, no API key
npm run sentinel -- trace       # acceptance criterion → code → test matrix
npm run sentinel -- trace --strict   # …and fail if any criterion is uncovered
npm run sentinel -- audit       # the decision log
npm run sentinel -- diff        # which acceptance criteria a git diff touches
npm run sentinel -- diff --diff change.patch   # …or a specific diff file
npm run sentinel -- help

# diagnose a failing test against the spec (needs a provider key)
npx playwright test 2>&1 | npm run sentinel -- classify --propose
npm run sentinel -- classify --failures failures.txt --propose
```

`classify` is the whole pipeline in one command: it reads the acceptance criteria,
takes a git diff and a test-failure log, decides regression vs. authorised change,
optionally drafts a test update, and records the decision in the audit log. It never
writes to a test file — the proposal goes to the dashboard for a human to ratify.

Dashboard and its end-to-end tests live in `web/`:

```bash
cd web
npm run dev                     # http://localhost:3000
npm run test:e2e                # Playwright — builds and starts the app itself
npm run test:e2e:report         # open the HTML report
```

The demo fixture lives in `fixture-app/`:

```bash
cd fixture-app
npm start                       # http://localhost:3100
npm run test:e2e                # 7 specs — these are what you break in the demo
```

**Exit codes are a contract**, because the CLI runs as a CI gate:

| Code | Meaning |
|---|---|
| `0` | Clean |
| `1` | Violations or drift found — fail the build |
| `2` | Bad usage or missing configuration |

`classify` returns `1` for both verdict kinds. A regression is obviously not clean, and
an authorised change still needs a human to ratify it before the build can be green —
nothing has been applied yet.

## Deployment

**Live: [spec-drift-sentinel.onrender.com](https://spec-drift-sentinel.onrender.com/)**

The dashboard is **not static** — it reads `.sentinel/audit.jsonl` and `spec/PRD.md` from
disk at request time, and Approve/Reject write back to that same file. A static host
(GitHub Pages) or a serverless platform with a read-only filesystem (Vercel's production
functions) would silently break the ratification flow — writes would just fail. It has to
run as a normal, persistent Node process.

**Render** does that, on a free tier, so that's the target. [`render.yaml`](render.yaml) is
a Blueprint describing the service: it builds the root backend, seeds real demo content
through the actual `runClassify` pipeline (deterministic, no network — see
[`web/scripts/seed-audit-log.mjs`](web/scripts/seed-audit-log.mjs)), builds the dashboard,
and starts it bound to Render's `$PORT`.

### One-time setup (do this once, by hand — an Action can't create the account for you)

1. Create a [Render](https://render.com) account (free).
2. Dashboard → **New** → **Blueprint** → connect this GitHub repo. Render reads
   `render.yaml` and provisions the `spec-drift-sentinel` web service automatically.
3. Once created, open the service → **Settings** → **Deploy Hook**, copy the URL.
4. In this GitHub repo: **Settings** → **Secrets and variables** → **Actions** → **New
   repository secret** → name it `RENDER_DEPLOY_HOOK_URL`, paste the URL.

### After that, it's automatic

Pushing a tag matching `v*` (e.g. `git tag v1.0.0 && git push origin v1.0.0`) runs CI
(`.github/workflows/ci.yml`) and, once `verify` and `e2e` both pass:

- **`deploy`** — POSTs the Render deploy hook, triggering a fresh build and rollout.
- **`release`** — creates a GitHub Release for the tag with auto-generated notes.

Writes made through the live dashboard persist for the life of that deploy, but are wiped
on the next redeploy (no persistent disk attached) — acceptable for a demo site, since the
build step reseeds realistic content every time anyway.

## Project structure

```
spec/PRD.md              acceptance criteria — AC-1..6 the product, AC-7..9 the fixture
src/
  types.ts               FROZEN shared contract: Verdict, AuditEntry, …
  cli.ts                 entry point, CI-gate exit codes
  config.ts              reads sentinel.config.json
  analyzers/
    architecture.ts      Layer 1 — import-graph dependency rules
    traceability.ts      Layer 1 — AC → code → test mapping
  agent/
    classifier.ts        custom agent: drift-classifier
    proposer.ts          custom skill: propose-playwright-test
    provider.ts          NVIDIA → Groq failover, with per-request timeout
  commands/classify.ts   orchestration: classify → propose → record
  audit/log.ts           append-only JSONL decision log
web/                     Next.js dashboard (inbox, diff viewer, matrix, timeline)
fixture-app/             the demo prop — a tiny cart API, built to be broken
tests/                   unit tests, including the safety guarantees
.github/workflows/ci.yml CI pipeline
```

**Three npm packages.** The root (CLI + unit tests), `web/` (dashboard + its Playwright specs),
and `fixture-app/` (demo prop + its Playwright specs). Each has its own `package.json`, so check
which directory you are in before wondering why a script does not exist.

## How the spec works

Acceptance criteria are declared in `spec/PRD.md` as headings:

```markdown
### AC-2: A test update may only be proposed, never applied
The system may draft an updated test only when …
```

Code and tests claim coverage with an annotation:

```ts
/** @covers AC-2 */
```

Run `npm run sentinel -- trace` to see the current mapping. A criterion nothing claims is
reported as `orphaned` rather than being silently matched to something that looks related.

**Changing an acceptance criterion is how you authorise a behaviour change.** Nothing else
authorises one. If the code moves and no criterion moved with it, the Sentinel calls it a
regression — including on this repository itself.

---

## Checklists

### Submission gate — all five are pass/fail

Miss any one and the submission never reaches a scorer.

- [x] **Architecture document** — [`ARCHITECTURE.md`](ARCHITECTURE.md)
- [x] **Agent rules** — [`AGENTS.md`](AGENTS.md)
- [x] **Working code** — builds, runs, 107 tests passing
- [x] **One custom agent + one custom skill** — documented in [`AGENTS_AND_SKILLS.md`](AGENTS_AND_SKILLS.md)
- [x] **Green CI/CD pipeline** — GitHub Actions, most recent run passing

### Scored deliverables

- [x] Specification / PRD with acceptance criteria — [`spec/PRD.md`](spec/PRD.md)
- [x] Playwright end-to-end tests — 18 specs, passing in CI, HTML report uploaded as an artifact
- [x] Code-quality configuration — ESLint, enforced by a pre-commit hook and in CI
- [ ] Clean, progressive commit history *(ongoing — commit continuously)*
- [x] Task breakdown — [`PROJECT_BRIEF.md`](PROJECT_BRIEF.md)
- [x] Tagged release with semantic versioning — `v1.0.0`, published automatically on tag push

### Build checklist

- [x] Repo scaffolded, gate items present, CI green
- [x] Shared type contract frozen (`src/types.ts`)
- [x] Deterministic analyzer working end to end
- [x] Append-only audit log
- [x] Classifier producing verdicts from real Playwright output — `sentinel classify`
- [x] Proposer drafting test updates, recorded but never applied
- [x] Dashboard: drift inbox
- [x] Dashboard: diff viewer — renders; approve / reject wired up
- [x] **`fixture-app`** — 3 endpoints, 1 screen, 7 Playwright tests
- [x] **Both demo paths rehearsed against a live model** — regression and authorised change
- [x] **Dashboard: approve / reject actually working**
- [x] **Dashboard reading the real `.sentinel/audit.jsonl` instead of mocks**
- [x] Dashboard: traceability matrix built out (scans the real tree for `@covers`)
- [x] Dashboard: audit timeline built out (reads every real row, oldest to newest)
- [x] `sentinel diff` — git diff → affected criteria (`src/analyzers/traceability.ts`'s
      `changedFilesFromDiff` + `affectedCriteria`, wired into the CLI)
- [x] Fix the `@covers` false positive (matches ids inside string literals) — see Known
      limitations
- [x] Tag `v1.0.0` — triggers `deploy` + `release` in CI (see Deployment above)
- [ ] ~3 minute demo video recorded

### Definition of done — before opening a PR

- [ ] `npm test` passes locally
- [ ] `npm run typecheck` is clean
- [ ] `npm run sentinel -- arch` passes
- [ ] New behaviour has a test
- [ ] If behaviour changed, `spec/PRD.md` changed too
- [ ] `@covers AC-n` added to anything implementing a criterion
- [ ] No secrets, no `.env`, no `dist/`, no `node_modules/`

### Demo script

Both classification paths are **rehearsed and working** against a live model. Run them exactly
like this — the scoped `git diff` matters, see the note below.

**1. A genuine bug → `regression`**

```bash
# break the fee in fixture-app/server.mjs: 4.99 -> 9.99. Do NOT touch the spec.
cd fixture-app && npx playwright test > ../failures.txt 2>&1 ; cd ..
git diff -- spec fixture-app > change.patch
npm run sentinel -- classify --failures failures.txt --diff change.patch --propose
```

Expect `regression`, no criterion cited, no proposal, exit 1, and *"Fix the code."*

**2. An authorised change → `intentional_change`**

```bash
# restore the fee, then lower the threshold 500 -> 300 in BOTH
# spec/PRD.md (AC-7 and AC-8) and fixture-app/server.mjs
cd fixture-app && npx playwright test > ../failures.txt 2>&1 ; cd ..
git diff -- spec fixture-app > change.patch
npm run sentinel -- classify --failures failures.txt --diff change.patch --propose
```

Expect `intentional_change` citing AC-7, a proposed test diff carrying
`// Authorized by AC-7`, and *"NOT applied, awaiting human ratification."*

**3. Ratify** — approve in the dashboard, then show both decisions in the audit timeline.

**4. Deterministic** — add an illegal import, run `sentinel arch`. Fails with no LLM involved.

> **Scope the diff.** `git diff -- spec fixture-app` rather than a bare `git diff`. Unrelated
> changes elsewhere in the tree get sent to the model and can steer its reasoning — during
> rehearsal, in-flight edits to the classifier's own source came back paraphrased in the
> verdict. Send only the change under review.

> **Change AC-7 and AC-8 together.** Editing only one leaves the spec self-contradictory —
> "below 500 costs 4.99" alongside "300 or more ships free" — and the classifier reasons badly
> about a spec that disagrees with itself. Which is fair.

---

## Round 2 — two-approver ratification (AC-10)

**Approving a proposed test update is the single highest-risk action this system takes** — the
moment a test would be rewritten on the strength of an AI's classification. It now requires
**two distinct people**, enforced entirely in `web/app/api/verdicts/[verdictId]/decision/route.ts`
— not the UI, so calling the endpoint directly and skipping the dashboard does not let a single
approval through.

```
pending
  ├─ reject (anyone)        → rejected                    [terminal]
  └─ approve (Alice)        → awaiting_second_approval
                                 ├─ approve (Alice again) → 409, rejected
                                 ├─ approve (Bob)          → approved  [terminal]
                                 └─ reject (anyone)        → rejected  [terminal]
```

Rejecting stays one-step, from any non-terminal state, regardless of kind or whether the cited
criterion still resolves — blocking a change needs no consensus and no justification; only
authorising one does.

**No new field was needed for the audit trail.** The log is already append-only: the first
approval writes one row (`awaiting_second_approval`, `decidedBy: Alice`), the second writes
another (`approved`, `decidedBy: Bob`). Reading both rows for a `verdictId` *is* "who approved
and when, for both approvals." The same-person check is equally cheap — a verdict's current
`decidedBy` while `awaiting_second_approval` already names the one person who must not approve
it again.

**Identity is named, not authenticated.** There is no login; `reviewerName` is a required field
the client sends and the server validates and records. Production would put a real logged-in
user here. What is actually enforced — and load-bearing — is that the same name cannot supply
both approvals, checked server-side regardless of what the browser shows.

### Proving it

```bash
# 1. First approval does not go through
curl -X POST http://localhost:3000/api/verdicts/<id>/decision \
  -H 'Content-Type: application/json' \
  -d '{"decision":"approved","reviewerName":"Alice"}'
# => 200 {"ok":true,"status":"awaiting_second_approval"}

# 2. The same person again — rejected
curl -X POST http://localhost:3000/api/verdicts/<id>/decision \
  -H 'Content-Type: application/json' \
  -d '{"decision":"approved","reviewerName":"Alice"}'
# => 409 "Alice already provided the first approval — a second, different person is required."

# 3. A second, distinct person — now it goes through
curl -X POST http://localhost:3000/api/verdicts/<id>/decision \
  -H 'Content-Type: application/json' \
  -d '{"decision":"approved","reviewerName":"Bob"}'
# => 200 {"ok":true,"status":"approved"}

# 4. Audit log shows both, by name and time
npm run sentinel -- audit
```

`web/e2e/decision-api.spec.ts`'s `two-approver enforcement on approval` block runs this exact
sequence over real HTTP — including two people racing to be the second approver concurrently,
which the same per-verdict lock from the ratification race fix already serialises correctly.

`npm run seed` (used by `web/scripts/seed-audit-log.mjs` before every dashboard test run) plants
one verdict already sitting at `awaiting_second_approval` and one fully closed by two distinct
reviewers, so the dashboard shows both states without anyone triggering the flow live first.

---

## Development history

Built in stages, backend first: the deterministic analyzer and the agent layer (classifier +
proposer) landed and were rehearsed against a live model before the dashboard existed —
`sentinel classify` could already run the whole pipeline and record genuine verdicts from a
terminal. The dashboard then went from rendering `web/lib/mock-data.ts` fixtures to reading
`.sentinel/audit.jsonl` and `spec/PRD.md` directly (`web/lib/data.ts`), with Approve/Reject
wired to a real route handler and a deterministic seed script
(`web/scripts/seed-audit-log.mjs`) providing realistic content on a clean clone without
needing network access or API keys.

[`WEB.md`](WEB.md) and [`PROJECT_BRIEF.md`](PROJECT_BRIEF.md) are kept as the original
per-view specs and team plan — useful for how decisions were made, not current status
(README and [`ARCHITECTURE.md`](ARCHITECTURE.md) are canonical for that).

One design note worth calling out on its own: Approve and Reject are styled **identically on
purpose** (see the comment in `web/app/globals.css`) — making Approve the visually obvious
default would nudge reviewers into rubber-stamping, which is the exact failure mode this
product exists to prevent.

---

## Contributing

Four people, one repo. [`CONTRIBUTING.md`](CONTRIBUTING.md) covers setup, who owns which
paths, branching, commit conventions and the definition of done. Read it before your first
commit.

House rules, in short:

1. **Never make a failing test pass by weakening it.** No deleted assertions, no loosened
   matchers, no `.skip`, no inflated timeouts.
2. **Never auto-apply a proposed test change.** A human ratifies. That's the whole point.
3. **Deterministic beats probabilistic.** If a check can be static analysis, it must be.
4. **When uncertain, fail safe** — classify as `regression`, keep CI red, surface the question.

## Documents

| Document | Contents |
|---|---|
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Setup, path ownership, branching, definition of done |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | Full design, data model, safety properties |
| [`AGENTS.md`](AGENTS.md) | Rules for AI agents working in this repo |
| [`AGENTS_AND_SKILLS.md`](AGENTS_AND_SKILLS.md) | The custom agent and skill in detail |
| [`spec/PRD.md`](spec/PRD.md) | Acceptance criteria — the contract |
| [`PROJECT_BRIEF.md`](PROJECT_BRIEF.md) | Team brief: plan, work split, demo script |

## Known limitations

- `trace` is report-only by default; run with `--strict` once every criterion is expected to
  be covered.

Fixed since first written up, kept as a record of what "known limitations" meant at the time:

- ~~The `@covers AC-n` scanner matches annotations inside string literals, so a test file that
  mentions an id in its fixtures is wrongly credited with covering it.~~ Fixed —
  `extractComments()` in `src/analyzers/traceability.ts` (mirrored in `web/lib/data.ts`) now
  scans only real `//` and `/* */` comments, not string or template literal contents. Caught a
  genuine live instance of this bug in the project's own test suite: `tests/traceability.test.ts`
  was crediting itself with covering AC-1 and AC-2 purely because a test fixture string quoted
  `@covers AC-1`/`@covers AC-2` as example input.
