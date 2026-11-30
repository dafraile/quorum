import type {
  AgentKey,
  ChairPlan,
  Candidate,
  ClerkProposal,
  Contribution,
  DebateContribution,
  Debrief,
  MinuteInput,
  MinutesSummary,
  ProceedingLine,
  Round,
  SessionPayload,
} from "../../shared/studyTypes";

export const studyToken = () => new URLSearchParams(window.location.search).get("t") ?? "";

/**
 * Where the table's requests go. The GP study (default) sends the participant's token to /api/study;
 * the Quorum demo sends its table (case or question, mode) to /api/quorum and logs nothing.
 */
type ApiTarget = {
  base: string;
  body: () => Record<string, unknown>;
  events: boolean;
  /** Where requests are sent: the network by default; the demo's recorded sessions answer from the browser. */
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
};

const send = (url: string, init: RequestInit) => (target.fetcher ?? fetch)(url, init);

let target: ApiTarget = { base: "/api/study", body: () => ({ token: studyToken() }), events: true };

export const configureApi = (next: ApiTarget) => {
  target = next;
};

export class StudyApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A server that is restarting or waking answers 502/503 or refuses the connection for a moment: worth one or two retries. */
const transient = (error: unknown) => error instanceof StudyApiError && (error.status === 0 || error.status === 502 || error.status === 503);
const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

const post = async <T>(path: string, body: Record<string, unknown>, timeoutMs = 90_000): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await postOnce<T>(path, body, timeoutMs);
    } catch (error) {
      if (attempt >= 3 || !transient(error)) throw error;
      await pause(1500 * attempt);
    }
  }
};

const postOnce = async <T>(path: string, body: Record<string, unknown>, timeoutMs: number): Promise<T> => {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await send(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...target.body(), ...body }),
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new StudyApiError(response.status, payload.error || `Request failed (${response.status})`);
    return payload as T;
  } catch (error) {
    if (error instanceof StudyApiError) throw error;
    if (controller.signal.aborted) throw new StudyApiError(504, "The request took too long. Please try again.");
    throw new StudyApiError(0, "Connection problem. Please check your network and try again.");
  } finally {
    window.clearTimeout(timer);
  }
};

export const fetchSession = () => post<SessionPayload>(`${target.base}/session`, {});

export const fetchStaticFloor = (caseIndex: number) =>
  post<{ contributions: Contribution[]; vetted: boolean }>(`${target.base}/static-floor`, { caseIndex });

export const fetchContribution = (input: { caseIndex: number; agentId: AgentKey; requestId: string }) =>
  post<Contribution>(`${target.base}/contribution`, input);

export type ChatRequest = {
  caseIndex: number;
  round: Round;
  agentId: AgentKey;
  kind: "question" | "motion" | "hook" | "patient-motion";
  message: string;
  requestId: string;
  motionId?: string;
  thread: Array<{ speaker: "chair" | "agent"; text: string; toFloor?: boolean }>;
  opening?: { answer: string; hook: string };
  proceedings?: ProceedingLine[];
  debateStatement?: string;
  patientUtterances?: string[];
  chairPlan?: ChairPlan;
};

/** Streams a panel member's reply. Calls onDelta with each text chunk; resolves with the full text. */
export const streamChat = async (input: ChatRequest, onDelta: (text: string) => void, timeoutMs = 90_000) => {
  for (let attempt = 1; ; attempt += 1) {
    let received = false;
    try {
      return await streamChatOnce(input, (text) => {
        received = true;
        onDelta(text);
      }, timeoutMs);
    } catch (error) {
      // Retry only if nothing has reached the screen yet, so a reply is never duplicated.
      if (attempt >= 2 || received || !transient(error)) throw error;
      await pause(1500);
    }
  }
};

const streamChatOnce = async (input: ChatRequest, onDelta: (text: string) => void, timeoutMs: number) => {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  let text = "";
  try {
    const response = await send(`${target.base}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...target.body(), ...input }),
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      const payload = await response.json().catch(() => ({}));
      throw new StudyApiError(response.status, payload.error || `Request failed (${response.status})`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line) continue;
        const event = JSON.parse(line) as { t: string; v?: string; error?: string };
        if (event.t === "d" && event.v) {
          text += event.v;
          onDelta(event.v);
        } else if (event.t === "err") {
          throw new StudyApiError(502, event.error || "The panel member could not answer.");
        }
      }
    }
    return text.trim();
  } catch (error) {
    if (error instanceof StudyApiError) throw error;
    if (controller.signal.aborted) throw new StudyApiError(504, "The reply took too long. Ask again.");
    throw new StudyApiError(0, "Connection problem. Check your network and ask again.");
  } finally {
    window.clearTimeout(timer);
  }
};

export const fetchDebate = (input: {
  caseIndex: number;
  agentId: AgentKey;
  others: AgentKey[];
  proceedings: ProceedingLine[];
  pinned: string[];
  patientUtterances?: string[];
  chairPlan?: ChairPlan;
  requestId: string;
}) => post<DebateContribution>(`${target.base}/debate`, input, 100_000);

export const fetchClerkCandidates = (input: {
  caseIndex: number;
  proceedings: ProceedingLine[];
  pinned: Array<{ agentId: AgentKey; quote: string }>;
}) => post<{ candidates: Candidate[] }>(`${target.base}/clerk/candidates`, input, 110_000);

export const fetchClerkReply = (input: {
  caseIndex: number;
  candidates: Array<Candidate & { ruling?: string }>;
  history: Array<{ speaker: "chair" | "clerk"; text: string }>;
  message: string;
}) => post<{ reply: string; proposals: ClerkProposal[] }>(`${target.base}/clerk/chat`, input, 70_000);

export const fetchClerkSummary = (input: { caseIndex: number; minutes: MinuteInput[] }) =>
  post<MinutesSummary>(`${target.base}/clerk/summary`, input, 70_000);

export const fetchPatientReply = (input: {
  caseIndex: number;
  question: string;
  history: Array<{ role: "chair" | "patient"; text: string }>;
  floorSummary: string[];
}) => post<{ reply: string }>(`${target.base}/patient`, input, 60_000);

export const fetchDebrief = (caseIndex: number) => post<Debrief>(`${target.base}/debrief`, { caseIndex });

export const markComplete = () => post<{ ok: true }>(`${target.base}/complete`, {});

export const saveSnapshot = (snapshot: unknown) => post<{ ok: true }>(`${target.base}/snapshot`, { snapshot }, 20_000);

// Events are sent in order through a small queue that retries on network failure,
// so a dropped connection delays the log rather than losing it.
type QueuedEvent = { type: string; caseIndex?: number; data?: unknown; clientAt: string; resolve: () => void };
const queue: QueuedEvent[] = [];
let flushing = false;

const flush = async () => {
  if (flushing) return;
  flushing = true;
  while (queue.length) {
    const next = queue[0];
    try {
      await post(`${target.base}/event`, { type: next.type, caseIndex: next.caseIndex, data: next.data, clientAt: next.clientAt }, 20_000);
      queue.shift();
      next.resolve();
    } catch (error) {
      if (error instanceof StudyApiError && error.status >= 400 && error.status < 500) {
        queue.shift(); // rejected by the server; retrying will not help
        next.resolve();
        continue;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 3000));
    }
  }
  flushing = false;
};

/** Queues an event; the promise resolves once the server has stored it. */
export const logEvent = (type: string, data?: unknown, caseIndex?: number) =>
  new Promise<void>((resolve) => {
    if (!target.events) {
      resolve();
      return;
    }
    queue.push({ type, caseIndex, data, clientAt: new Date().toISOString(), resolve });
    void flush();
  });
