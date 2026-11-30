#!/usr/bin/env node
// Records one live session for the public demo mode (src/quorum/recordings/<which>.json).
//
// Drives the real table in a headless browser against a local server with the demo routes on (no invite gate), puts a
// fixed set of questions, and saves every panel answer. The demo then replays it in the browser with no model calls.
//
//   PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs CHROME=/path/to/chrome \
//     node scripts/record-demo.mjs clinical|thinking [http://127.0.0.1:8080]
//
// Re-record after changing prompts or cases, then check the demo end to end.
import { writeFileSync } from "node:fs";
import path from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_CORE ?? "playwright-core");
const which = process.argv[2];
const base = process.argv[3] ?? "http://127.0.0.1:8080";
if (which !== "clinical" && which !== "thinking") throw new Error("Say which: clinical or thinking");

// ------------------------------------------------------------------ the script of the session

const clinical = {
  plan: {
    diagnosis: "Heart failure progressing after discharge; probably still fluid overloaded.",
    plan: "Increase his furosemide to clear the fluid. Repeat bloods in a week and review in two weeks.",
    confidence: 4,
  },
  // Asked in this order. The Advocate is asked before Mr T speaks, because it steps back once he does.
  round1: [
    { seat: "patientAdvocate", text: "What does Mr T need from today's visit?" },
    { seat: "intern", text: "What is the first thing you would check?" },
    { seat: "oldGeezer", text: "Is a bit more furosemide reasonable here?" },
    { seat: "patient", text: "How have you been feeling since you got home?" },
    { seat: "patient", text: "How much have you been drinking each day?" },
    { seat: "contrarian", text: "What is the strongest case against my plan?" },
    { seat: "patient", text: "Have you taken any extra water tablets?" },
    { seat: "oldNurse", text: "How is he likely to be managing his tablets at home?" },
    { seat: "biblioRat", text: "What does the evidence say about diuretic doses after a heart failure admission?" },
    { seat: "patient", text: "What matters most to you at the moment?" },
    { seat: "floor", text: "What is the single most important thing to do today?" },
  ],
  round2: [{ seat: "floor", text: "Where do you each stand now on increasing the furosemide?" }],
};

const thinking = {
  matter: {
    question: "Should I let an AI assistant draft my grant applications?",
    context:
      "I'm an early-career researcher. Each application takes me three or four weeks of evenings. Colleagues are split: some use AI for everything, others think it hollows out your thinking. Some funders now ask applicants to declare any AI use.",
    leaning: "Use it for structure and editing, but write the core ideas myself.",
  },
  // Thinking seats keep the study's ids: intern = Beginner, oldNurse = Maker, biblioRat = Collector, patientAdvocate = Heart,
  // oldGeezer = Elder.
  round1: [
    { seat: "intern", text: "What question should I be asking that I'm not?" },
    { seat: "contrarian", text: "What is the strongest case against my plan?" },
    { seat: "oldNurse", text: "What would a two-week trial look like?" },
    { seat: "patientAdvocate", text: "What am I afraid of here?" },
    { seat: "biblioRat", text: "What are the main arguments people make on each side?" },
    { seat: "oldGeezer", text: "What would you have done at my stage?" },
    { seat: "floor", text: "What should I decide this week?" },
  ],
  round2: [{ seat: "floor", text: "Has the debate changed anyone's mind?" }],
};

// ------------------------------------------------------------------ the browser

const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const t0 = Date.now();
const step = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${msg}`);
page.on("pageerror", (error) => console.log("PAGE ERROR", String(error)));

let round = 1;
const roundStarts = { 2: Infinity, 3: Infinity };

// Every call the table makes is copied inside the page as it streams (Playwright can miss the body of a streamed reply).
await page.addInitScript(() => {
  window.__rec = [];
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (!url.includes("/api/quorum/")) return original(input, init);
    const entry = { url, body: typeof init?.body === "string" ? init.body : null, status: 0, text: null, done: false };
    window.__rec.push(entry);
    try {
      const response = await original(input, init);
      entry.status = response.status;
      response
        .clone()
        .text()
        .then((text) => {
          entry.text = text;
          entry.done = true;
        })
        .catch(() => {
          entry.done = true;
        });
      return response;
    } catch (error) {
      entry.done = true;
      throw error;
    }
  };
});

const counts = () =>
  page.evaluate(() => ({ total: window.__rec.length, pending: window.__rec.filter((entry) => !entry.done).length }));

/** Waits until every call the table has made is complete and nothing new has started for a while. */
const settle = async (timeout = 180000) => {
  const start = Date.now();
  let last = -1;
  let quietSince = Date.now();
  while (Date.now() - start < timeout) {
    await page.waitForTimeout(300);
    const { total, pending } = await counts();
    if (pending > 0 || total !== last) {
      quietSince = Date.now();
      last = total;
    } else if (Date.now() - quietSince > 2000) return;
  }
  throw new Error("Timed out waiting for the panel");
};

/** If Mr T has raised something, put it to the panel (the demo replays these answers too). */
const motions = async () => {
  const put = page.getByRole("button", { name: "Put it to the panel" });
  if (await put.isVisible().catch(() => false)) {
    step(`patient Motion: ${(await page.locator(".patient-pane .bubble").last().innerText().catch(() => "")).slice(0, 80)}`);
    await put.click();
    await settle();
  }
};

const tour = async () => {
  await page.locator(".tour-card").waitFor({ timeout: 15000 });
  while (await page.locator(".tour-card").isVisible().catch(() => false)) {
    const next = page.locator(".tour-actions button.brass");
    const label = await next.textContent();
    await next.click();
    await page.waitForTimeout(200);
    if (label?.includes("Start")) break;
  }
};

const close = async () => {
  if (await page.locator(".card-window-close").isVisible().catch(() => false)) await page.locator(".card-window-close").click();
  await page.waitForTimeout(250);
};

const openSeat = async (name) => {
  await close();
  await page.locator(".seat-card", { has: page.locator(".seat-name", { hasText: name }) }).click();
  await page.locator(".card-window").waitFor();
};

const ask = async ({ seat, text }, names) => {
  if (seat === "patient") {
    await close();
    await page.locator(".patient-pane:not(.record-pane) .paper-compose textarea").fill(text);
    await page.locator(".patient-pane:not(.record-pane) .paper-compose button.brass").click();
  } else if (seat === "floor") {
    // The debate opens on the Floor, so in round 2 it is usually open already.
    if (!(await page.locator(".floor-window").isVisible().catch(() => false))) {
      await close();
      await page.locator(".floor-seal").click({ force: true });
      await page.locator(".floor-window").waitFor();
    }
    await page.locator(".floor-window .paper-compose textarea").fill(text);
    await page.locator(".floor-window .paper-compose button.brass").click();
  } else {
    await openSeat(names[seat]);
    await page.locator(".card-window .paper-compose textarea").fill(text);
    await page.locator(".card-window .paper-compose button.brass").click();
  }
  await settle();
  step(`asked ${seat}: ${text}`);
  await motions();
};

const advance = async () => {
  await close();
  await page.keyboard.press("Escape");
  await page.locator(".advance button:enabled").waitFor({ timeout: 120000 });
  await page.locator(".advance button").click();
  await page.locator(".between-sheet button.brass.big:enabled").click();
};

// ------------------------------------------------------------------ the session

const run = which === "clinical" ? clinical : thinking;

if (which === "clinical") {
  await page.goto(`${base}/clinical/training`);
  const card = page.locator(".library-card", { hasText: "Post-discharge" });
  await card.waitFor();
  const room = card.locator("input[type=checkbox]");
  if ((await room.count()) && !(await room.isChecked())) await room.check();
  await card.getByRole("button", { name: /Start this case/ }).click();
  await page.locator(".precommit textarea").nth(0).fill(clinical.plan.diagnosis);
  await page.locator(".precommit textarea").nth(1).fill(clinical.plan.plan);
  await page.locator(".precommit .scale label").nth(clinical.plan.confidence - 1).click();
  await page.getByRole("button", { name: "Lock my plan and open the table" }).click();
} else {
  await page.goto(`${base}/thinking`);
  const areas = page.locator(".thinking-intake textarea");
  await areas.nth(0).fill(thinking.matter.question);
  await areas.nth(1).fill(thinking.matter.context);
  await areas.nth(2).fill(thinking.matter.leaning);
  await page.getByRole("button", { name: "Sit down at the table" }).click();
}

await tour();
await settle();
const shortNames =
  which === "clinical"
    ? { intern: "Intern", oldNurse: "Nurse", biblioRat: "Librarian", contrarian: "Contrarian", patientAdvocate: "Advocate", oldGeezer: "Not updated" }
    : { intern: "Beginner", oldNurse: "Maker", biblioRat: "Collector", contrarian: "Contrarian", patientAdvocate: "Heart", oldGeezer: "Elder" };

const hear = async (id) => {
  await openSeat(shortNames[id]);
  await settle();
  step(`opened ${shortNames[id]}`);
  await motions();
};

// Clinical: the Advocate first (opened and asked), because it steps back as soon as Mr T speaks.
const first = which === "clinical" ? run.round1.filter((item) => item.seat === "patientAdvocate") : [];
if (first.length) {
  await hear("patientAdvocate");
  for (const item of first) await ask(item, shortNames);
}
for (const id of Object.keys(shortNames)) if (!(first.length && id === "patientAdvocate")) await hear(id);
for (const item of run.round1) if (!first.includes(item)) await ask(item, shortNames);
await motions();

round = 2;
roundStarts[2] = (await counts()).total;
await advance();
await settle(240000);
step("debate in");
for (const item of run.round2) await ask(item, shortNames);

round = 3;
roundStarts[3] = (await counts()).total;
await advance();
await settle(240000);
step("candidates in");
await close();
// Carry the first few points forward and leave the rest, then seal.
const carry = page.locator(".ledger button", { hasText: "Carry forward" });
for (let index = 0; index < Math.min(4, await carry.count()); index += 1) {
  await carry.first().click();
  await page.waitForTimeout(200);
}
await page.locator("button.seal:enabled").click();
await page.getByRole("button", { name: "Seal the Minutes" }).last().click();
await settle();
await page.getByRole("button", { name: /final plan|where you/i }).first().click();
await page.waitForTimeout(500);
for (const group of await page.locator(".scale").all()) await group.locator("label").nth(2).click();
const finals = page.locator("textarea");
for (let index = 0; index < (await finals.count()); index += 1) {
  if (!(await finals.nth(index).inputValue()).trim()) await finals.nth(index).fill("Recorded demo session.");
}
await page.locator("button.brass.big").last().click();
await settle();
step("final submitted");

// ------------------------------------------------------------------ save

const raw = await page.evaluate(() => window.__rec);
let spec;
let library;
const captured = [];
raw.forEach((entry, index) => {
  const route = entry.url.replace(/^.*\/api\/quorum/, "");
  if (route === "/library") {
    if (entry.text) library = JSON.parse(entry.text);
    return;
  }
  if (route === "/event" || route === "/snapshot") return;
  const body = entry.body ? JSON.parse(entry.body) : {};
  spec ??= body.table;
  const at = index >= roundStarts[3] ? 3 : index >= roundStarts[2] ? 2 : 1;
  captured.push({
    path: route,
    req: { agentId: body.agentId, kind: body.kind, message: body.message, question: body.question, round: body.round ?? at },
    status: entry.status,
    body: entry.text ?? "",
  });
});
const missing = captured.filter((item) => item.status !== 200 || !item.body);
if (missing.length) step(`WARNING: ${missing.length} calls without a full answer: ${missing.map((item) => item.path + " " + (item.req.agentId ?? "")).join(", ")}`);

const suggestions = [];
const seen = new Set();
for (const item of captured) {
  const { kind, agentId, message, question, round: at } = item.req;
  const entry =
    item.path === "/chat" && kind === "question"
      ? { seat: agentId, round: at, text: message }
      : item.path === "/chat" && kind === "motion"
        ? { seat: "floor", round: at, text: message }
        : item.path === "/patient"
          ? { seat: "patient", round: at, text: question }
          : undefined;
  if (!entry || entry.round > 2) continue;
  const key = `${entry.seat}|${entry.round}|${entry.text}`;
  if (!seen.has(key)) {
    seen.add(key);
    suggestions.push(entry);
  }
}

const publicCase =
  which === "clinical" ? library?.cases?.find((item) => item.id === "post-discharge-hf") : undefined;
const recording = {
  id: which,
  domain: which,
  title: which === "clinical" ? "Post-discharge review" : thinking.matter.question,
  spec,
  publicCase,
  mode: which === "clinical" ? "triadic" : "dyadic",
  seats: which === "thinking" ? spec?.seats : undefined,
  plan: which === "clinical" ? clinical.plan : { diagnosis: thinking.matter.leaning, plan: "", confidence: 0 },
  suggestions,
  responses: captured.map(({ path: route, req, status, body }) => ({
    path: route,
    req: { agentId: req.agentId, kind: req.kind, message: req.message, question: req.question },
    status,
    body,
  })),
  recordedAt: new Date().toISOString(),
};
const out = path.resolve("src/quorum/recordings", `${which}.json`);
writeFileSync(out, `${JSON.stringify(recording, null, 1)}\n`);
step(`saved ${out}: ${captured.length} answers, ${suggestions.length} suggested questions`);
await browser.close();
