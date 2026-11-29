# Quorum

Quorum is a turn-based deliberation platform for high-stakes knowledge work.

Most AI assistants are a single voice. Quorum takes the opposite stance: a Session of archetypal AI agents deliberates on the Floor, the human Chair governs, and the Clerks produce only what the Chair signs off.

The app supports both clinical-facing review and general thinking sessions. Clinical input is kept local until the local anonymizer has approved the text for live model calls.

## Demo Video

[![Quorum demo video](https://img.youtube.com/vi/l1OfnIDQYUI/hqdefault.jpg)](https://www.youtube.com/watch?v=l1OfnIDQYUI)

[Watch the Quorum demo video](https://www.youtube.com/watch?v=l1OfnIDQYUI).

## Current App

Four surfaces, one server:

- `/`: the Quorum demo landing page, with two clearly separate products.
  - **Clinical** (green chamber, parchment, the clinical panel):
    - `/clinical/training`: a case library. Commit to your own plan, then take the case to the panel, optionally with a simulated patient in the room, and finish with a reference plan. Uses the study's vetted, pre-written opening Floors.
    - `/clinical/consult`: bring your own case. Disclaimer first; the text is anonymised in the browser (`src/quorum/anonymise.ts`: names after titles and relations, dates, Medicare, IHI, DVA, record numbers, phones, emails, addresses, places, facilities; age, sex and occupation kept). The clinician reviews every redaction, can keep or add words, and confirms before anything is sent. Live panel.
  - **Thinking** (`/thinking`, indigo and marigold, Fraunces): put a question to general archetypes in the same six seats: the Beginner (beginner's mind), the Maker (knowledge in action), the Collector (facts and figures), the Contrarian, the Heart (feelings) and the Elder (experience). Pick at least two; no question limit by default, or a 5/3 or 3/2 budget. Prompts in `server/quorum/thinkingPrompts.ts`, roster in `shared/thinkingRoster.ts`, placeholder card art from `node scripts/thinking-cards.mjs`.
  - Both use the study's table (cards, Floor, Keep, debate, Clerk, Minutes, final plan) through `src/study/tableConfig.ts` (who sits, wording, limits) and `configureApi` (requests go to `/api/quorum/*` with the table in the body). Nothing is stored server-side; the session record can be copied or downloaded.
- `/study`: the GP study (unchanged routes and prompts under `/api/study/*`), with `/study/admin` for the researcher console.
- `/workbench`: the original hackathon workbench (sessions, Lounge, Clerk records, pattern anonymiser).

The demo routes call the models for anyone who reaches the server, so they are on in development and off in production unless `QUORUM_DEMO=on` (`fly.toml` sets it off). Gate them before turning them on publicly.

## Run

```bash
npm install
npm run dev -- --port 5173
```

Open `http://localhost:5173`.

Build check (client, type-checked server, and bundled production server):

```bash
npm run build
```

Production server (serves `dist/` and the same `/api` routes on one port):

```bash
npm run build
PORT=8080 npm start
```

## Live model mode

The app runs without network access using deterministic fallback outputs. To enable real model calls, put provider keys in the server environment:

```bash
OPENAI_API_KEY=... ANTHROPIC_API_KEY=... npm run dev -- --port 5173
```

Optional defaults (used when a card's model is "Server default"):

```bash
OPENAI_MODEL=gpt-5.5
ANTHROPIC_MODEL=claude-opus-5-5
```

Each archetype card chooses its provider (OpenAI or Anthropic) in its settings. The browser calls `/api/runtime`, `/api/agent` and `/api/clerk`; keys stay server-side, in the Vite dev process or the production server. OpenAI requests are sent with `store: false`. Evidence web search for the Biblio Rat runs on OpenAI only. If a live call times out or fails, the affected card falls back to a deterministic local response.

## Study mode (GP pilot)

A narrow, instrumented flow for the Macquarie University GP study (HREC project 520251820563964, Part 2), separate from the workbench:

- `/study?t=<token>`: participant session. Consent, demographics, two synthetic cases (the approved counterbalanced design, one with the patient in the room and one without; restored after pilots 3-4, with a one-case option in the console), questionnaire. A case with the patient is framed as a simulated consultation that pauses while the panel sits; there is no physical examination. Each case: record, then pre-commitment (working diagnosis, plan, confidence, locked), then the table, then final plan and confidence, then debrief.
- At the table (since 2026-11-30): "Meet the panel" opens the tour; all six cards are visible around the table; live chat and the debate see the Chair's own plan (the Contrarian targets it, the unreliable card backs its routine reading and opens the debate); a "We have Quorum." seal stamps the table when every card has spoken in a round and when the Minutes are sealed.
- The table: the archetype cards sit around a table you turn left and right. Clicking a card turns it over: its back is your conversation with that member alone. The Floor seal asks everyone at once; each answers on their own card and the Floor lists who said what. Beside the table, a pane shows the patient at a glance (key facts and result trends in both unit systems); in triadic cases it is a live consultation with the scripted simulated patient, who can raise points of their own, and the Patient Advocate withdraws once the patient speaks. Replies come as short points, can be read aloud, and are never edited: you keep words by selecting them or pressing Keep. A short guided tour runs when the table first opens (Guide replays it). Three rounds: **consultations** (one-to-one), **debate** (each agent reads round 1 and challenges or backs the others, drawn as threads across the table), **synthesis** (the Clerk gathers the points, turns what you say into proposed rulings, you confirm carry forward / in part / leave out = accept / amend / reject, and only then are the Minutes sealed; the Clerk then summarises the sealed Minutes into plan-ready points, which enter the final plan marked as from the Floor, where the Chair keeps, edits or removes each one). Carried-forward points can be edited into the Chair's own words (the panel's words stay on the record) or removed. Between rounds, and at any time from the rail, the Chair can revise a working plan and keep private notes; the locked pre-commitment never changes. Rounds 1 and 2 have a question budget (5 and 3); questions to the patient are free. Cards open either with a paragraph or a one-line hook that invites a conversation.
- `/study/admin`: researcher console. Create participant links (block-randomised sequence; per case: static or live opening, paragraph or hook, pre-filled or blank final-plan box), export all data as JSON, withdraw a participant, delete incomplete sessions.

Server environment:

```bash
OPENAI_API_KEY=... ANTHROPIC_API_KEY=...
STUDY_ADMIN_TOKEN=...            # enables /study/admin; unset = console disabled
STUDY_DATA_DIR=./study-data      # per-participant JSON, JSONL event log, resume snapshot
STUDY_LIVE_EFFORT=medium         # reasoning effort for live openings and the debate
STUDY_CHAT_EFFORT=low            # reasoning effort for streamed chat replies
STUDY_PATIENT_PROVIDER=anthropic # simulated patient provider
STUDY_CLERK_PROVIDER=anthropic   # the Clerk (synthesis)
```

Live panel calls use a per-participant random 50/50 split of archetypes across OpenAI and Anthropic. Static opening Floors are pre-generated with Claude Opus and must be read and vetted by the CI (set `"vetted": true` in `server/study/floors/<case>.json`):

```bash
node --experimental-strip-types scripts/generate-static-floors.ts [caseId] [--force]
node --experimental-strip-types scripts/add-floor-hooks.ts [caseId] [--force]   # one-line hooks, answers untouched
```

Cases, hidden patient scripts and reference plans live server-side in `server/study/cases.ts` and are never sent to the browser before the debrief. Analysis tables from an export:

```bash
node --experimental-strip-types scripts/study-metrics.ts quorum-study-export.json out/
```

No participant identifiers are collected on the platform; participants are known by ID only (`T01…` pilot, `P01…` study).

## Deploy (Fly.io, Sydney)

One container (`Dockerfile`) serves the client and the API; study data goes to a volume mounted at `/data`. The deployed image sets `QUORUM_WORKBENCH=off` and `QUORUM_DEMO=off`, which remove the unauthenticated workbench and demo model routes; study routes always need a participant link token.

```bash
fly apps create quorum-chamber
fly volumes create quorum_data --region syd --size 1 --app quorum-chamber
fly secrets set --app quorum-chamber OPENAI_API_KEY=... ANTHROPIC_API_KEY=... STUDY_ADMIN_TOKEN=...
fly deploy --ha=false
```

Participant links are then `https://quorum-chamber.fly.dev/study?t=<token>`, created from `/study/admin` on that deployment.

## Working Flow

1. Choose Clinical or Thinking mode.
2. Paste the case, problem, decision, draft, or question.
3. Create the Session.
4. Run the local anonymizer for clinical text and resolve residual preflight flags before enabling live calls.
5. Draw and tune archetype cards.
6. Call the Session and review the archetype outputs.
7. Ask direct follow-ups or route a Lounge turn between archetypes.
8. Accept, reject, reroll, or request revision.
9. Ask the Clerk to summarize key actions, edit the draft, and commit the signed record.
10. Brief the next turn from the signed record and unresolved tensions.
11. Call the next turn from the same Session when the Chair wants to continue deliberation.

## Runtime stance

The current app supports both live OpenAI calls and deterministic local outputs, so sessions remain usable during network, auth, latency, rate limit, or search-quality failures.

The runtime is intentionally shaped around a future OpenAI Responses API or Agents SDK integration: each archetype has a stable ID, promptable stance, output zone, review state, and Clerk handoff point. The Biblio Rat is the first candidate for live tool use: literature search, evidence summary, and citation trace.

## Anonymization stance

The current clinical privacy path is a local browser free-text preflight. It redacts common identifiers, flags residual risk, and blocks live clinical calls until reviewed text is approved. The Microsoft [Tools for Health Data Anonymization](https://github.com/microsoft/Tools-for-Health-Data-Anonymization) project remains the intended backend adapter target for proper FHIR/DICOM anonymization.

## License

Quorum is licensed under the [Apache License 2.0](LICENSE).

Do not pitch this as diagnosis. The architecture surfaces deliberation; the Chair decides.
