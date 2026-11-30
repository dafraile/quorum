// Demo mode: a recorded session answers the table from the browser, so anyone can try Quorum without an invite and
// without a single model call. Recordings are made once against the live panel (scripts/record-demo.mjs) and kept in
// src/quorum/recordings. Replies stream at reading pace, so the table behaves as it does live.
import type { AgentKey, PublicCase, StudyMode } from "../../shared/studyTypes";
import type { TableSpec } from "./demo";

export type RecordedRequest = { agentId?: string; kind?: string; message?: string; question?: string };
export type RecordedResponse = { path: string; req: RecordedRequest; status: number; body: string };
/** A question the visitor can put, as it was put in the recording. seat: a panel member, "floor" or "patient". */
export type Suggestion = { seat: string; round: 1 | 2; text: string };

export type Recording = {
  id: string;
  domain: "clinical" | "thinking";
  title: string;
  spec: TableSpec;
  /** The clinical case as the library serves it; a Thinking table builds its own from the spec. */
  publicCase?: PublicCase;
  mode: StudyMode;
  seats?: AgentKey[];
  plan: { diagnosis: string; plan: string; confidence: number };
  suggestions: Suggestion[];
  responses: RecordedResponse[];
  recordedAt: string;
};

const normalise = (text = "") => text.toLowerCase().replace(/\s+/g, " ").trim();
const endpoint = (url: string) => url.replace(/^.*\/api\/(quorum|study)/, "");
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
const jitter = (low: number, high: number) => low + Math.random() * (high - low);

/** The text of a recorded chat stream (newline-delimited {"t":"d","v":…} events). */
const streamText = (body: string) =>
  body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        const event = JSON.parse(line) as { t: string; v?: string };
        return event.t === "d" ? (event.v ?? "") : "";
      } catch {
        return "";
      }
    })
    .join("");

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });

/** Streams text the way the server does, a few words at a time. */
const stream = (text: string, startDelay: number) => {
  const encoder = new TextEncoder();
  const pieces = text.match(/\S+\s*/g) ?? [text];
  return new Response(
    new ReadableStream({
      async start(controller) {
        await wait(startDelay);
        for (let index = 0; index < pieces.length; index += 3) {
          controller.enqueue(encoder.encode(`${JSON.stringify({ t: "d", v: pieces.slice(index, index + 3).join("") })}\n`));
          await wait(jitter(28, 60));
        }
        controller.enqueue(encoder.encode(`${JSON.stringify({ t: "end" })}\n`));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "application/x-ndjson" } },
  );
};

const offScript = {
  chat: "This is the recorded demo, so I can only answer the questions suggested on the table. With an invite you can ask me anything.",
  patient: "(In the recorded demo the patient answers only the suggested questions. With an invite you can ask anything.)",
};

/** A fetch that answers from the recording. */
export const replayFetch = (recording: Recording) => {
  const find = (path: string, match: (req: RecordedRequest) => boolean) =>
    recording.responses.find((item) => item.path === path && match(item.req));

  return async (url: string, init: RequestInit): Promise<Response> => {
    const path = endpoint(url);
    const body = (() => {
      try {
        return JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      } catch {
        return {};
      }
    })();
    const agentId = typeof body.agentId === "string" ? body.agentId : undefined;

    switch (path) {
      case "/event":
      case "/snapshot":
        return json({ ok: true });

      case "/chat": {
        const kind = String(body.kind ?? "");
        const message = normalise(String(body.message ?? ""));
        const hit = find("/chat", (req) => req.agentId === agentId && req.kind === kind && (kind === "hook" || normalise(req.message) === message));
        return stream(hit ? streamText(hit.body) : offScript.chat, jitter(500, 1100));
      }

      case "/patient": {
        const question = normalise(String(body.question ?? ""));
        const hit = find("/patient", (req) => normalise(req.question) === question);
        await wait(jitter(700, 1300));
        return hit ? new Response(hit.body, { status: hit.status, headers: { "Content-Type": "application/json" } }) : json({ reply: offScript.patient });
      }

      case "/clerk/summary": {
        // The Clerk's summary restates whatever this visitor carried forward, so it is built from their own Minutes.
        const minutes = Array.isArray(body.minutes) ? (body.minutes as Array<{ id: string; text: string; agentIds: AgentKey[] }>) : [];
        await wait(jitter(900, 1500));
        return json({
          overview: minutes.length
            ? "What you carried into the Minutes, ready for your final plan."
            : "Nothing was carried into the Minutes.",
          points: minutes.map((minute, index) => ({ id: `p${index + 1}`, text: minute.text, minuteIds: [minute.id], agentIds: minute.agentIds })),
        });
      }

      case "/clerk/chat":
        await wait(600);
        return json({ reply: "In the recorded demo, rule on each point directly on the table. With an invite you can tell me in your own words.", proposals: [] });

      default: {
        // static-floor, contribution, debate, clerk/candidates, debrief: one recorded answer each (per panel member where it applies).
        const hit = find(path, (req) => !agentId || req.agentId === agentId);
        const delay =
          path === "/debate" ? jitter(1400, 3200) : path === "/contribution" ? jitter(700, 2200) : path === "/clerk/candidates" ? jitter(1500, 2400) : jitter(300, 700);
        await wait(delay);
        if (!hit) return json({ error: "This part is not in the recorded demo." }, 404);
        return new Response(hit.body, { status: hit.status, headers: { "Content-Type": "application/json" } });
      }
    }
  };
};

/** The recordings, loaded only when a demo table opens. */
export const loadRecording = async (id: "clinical" | "thinking"): Promise<Recording> =>
  id === "clinical"
    ? ((await import("./recordings/clinical.json")).default as unknown as Recording)
    : ((await import("./recordings/thinking.json")).default as unknown as Recording);
