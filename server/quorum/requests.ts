// Invite requests for the demo server: anyone can leave an email address (and, if they like, a name and a line on what
// they would use Quorum for). Nothing is sent to them automatically; the researcher reviews the list and invites by hand
// (scripts/invite-requests.mjs lists, approves and dismisses).
//
// Requests are appended to invite-requests.jsonl in QUORUM_DATA_DIR (or STUDY_DATA_DIR), which on wehavequorum is a
// small volume, so they survive restarts and invite-list updates. Listing needs Authorization: Bearer $QUORUM_ADMIN_TOKEN.
import { timingSafeEqual } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { clientOf, invitedDigest, json, readJson } from "./gate.ts";

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

type Entry =
  | { kind: "request"; email: string; name: string; note: string; at: string }
  | { kind: "dismiss" | "restore"; email: string; at: string };

const dataDir = () => process.env.QUORUM_DATA_DIR || process.env.STUDY_DATA_DIR || "";
const file = () => path.join(dataDir(), "invite-requests.jsonl");

/** Without a data directory (a local run) requests are kept in memory only. */
const memory: Entry[] = [];

const readEntries = async (): Promise<Entry[]> => {
  if (!dataDir()) return memory;
  try {
    return (await readFile(file(), "utf8"))
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as Entry];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
};

const append = async (entry: Entry) => {
  if (!dataDir()) {
    memory.push(entry);
    return;
  }
  await mkdir(dataDir(), { recursive: true });
  await appendFile(file(), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
};

/** One line of plain text: control characters (which could also drive a terminal) become spaces. */
const clean = (value: unknown, max: number) =>
  typeof value === "string"
    ? value
        .replace(/\p{Cc}/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max)
    : "";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ------------------------------------------------------------------ limits

const perClientPerHour = 10; // a shared office or campus network can send several
const perDay = 300;
const maxStored = 5000;
const recentByClient = new Map<string, number[]>();
let today = { day: "", count: 0 };

// ------------------------------------------------------------------ routes

const requestInvite: Handler = async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
  const body = await readJson(req);
  // A hidden field people never see: anything in it is a bot. It is told all went well and nothing is kept.
  if (clean(body.website, 200)) return json(res, 200, { ok: true });

  const email = clean(body.email, 254).toLowerCase();
  if (!emailPattern.test(email)) return json(res, 400, { error: "Please enter an email address we can reply to." });

  // Someone already invited only needs to sign in.
  if (invitedDigest(email)) return json(res, 200, { ok: true, invited: true });

  const client = clientOf(req);
  const now = Date.now();
  const recent = (recentByClient.get(client) ?? []).filter((at) => now - at < 3600_000);
  const day = new Date().toISOString().slice(0, 10);
  if (today.day !== day) today = { day, count: 0 };
  if (recent.length >= perClientPerHour || today.count >= perDay) {
    return json(res, 429, { error: "We have had a lot of requests just now. Please try again later." });
  }

  const entries = await readEntries();
  if (entries.length >= maxStored) return json(res, 503, { error: "Requests are closed for now. Please try again later." });

  recentByClient.set(client, [...recent, now]);
  today.count += 1;
  await append({ kind: "request", email, name: clean(body.name, 100), note: clean(body.note, 500), at: new Date().toISOString() });
  json(res, 200, { ok: true });
};

const adminAuthorised = (req: IncomingMessage) => {
  const expected = process.env.QUORUM_ADMIN_TOKEN ?? "";
  const header = req.headers.authorization ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  return expected.length > 0 && given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
};

/**
 * GET: every address that asked, newest first, with what they wrote, how often they asked, and its status:
 * "invited" (now on the invite list), "dismissed", or "pending".
 * POST {email, action: "dismiss" | "restore"}: hides a request from the pending list, or brings it back.
 */
const inviteRequests: Handler = async (req, res) => {
  if (!adminAuthorised(req)) return json(res, 401, { error: "Not authorised" });

  if (req.method === "POST") {
    const body = await readJson(req);
    const email = clean(body.email, 254).toLowerCase();
    const action = body.action === "dismiss" || body.action === "restore" ? body.action : undefined;
    if (!email || !action) return json(res, 400, { error: "Send {email, action: dismiss | restore}" });
    if (!(await readEntries()).some((entry) => entry.kind === "request" && entry.email === email)) {
      return json(res, 404, { error: "No request from that address" });
    }
    await append({ kind: action, email, at: new Date().toISOString() });
    return json(res, 200, { ok: true });
  }
  if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });

  const byEmail = new Map<string, { email: string; name: string; note: string; firstAt: string; lastAt: string; times: number; dismissed: boolean }>();
  for (const entry of await readEntries()) {
    const current = byEmail.get(entry.email);
    if (entry.kind === "request") {
      byEmail.set(entry.email, {
        email: entry.email,
        name: entry.name || current?.name || "",
        // Every different thing they wrote, oldest first.
        note: [...new Set([...(current?.note ? current.note.split(" / ") : []), ...(entry.note ? [entry.note] : [])])].join(" / "),
        firstAt: current?.firstAt ?? entry.at,
        lastAt: entry.at,
        times: (current?.times ?? 0) + 1,
        dismissed: false, // asking again brings a dismissed request back
      });
    } else if (current) {
      current.dismissed = entry.kind === "dismiss";
    }
  }
  const requests = [...byEmail.values()]
    .map(({ dismissed, ...request }) => ({
      ...request,
      status: invitedDigest(request.email) ? "invited" : dismissed ? "dismissed" : "pending",
    }))
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  json(res, 200, { stored: Boolean(dataDir()), requests });
};

export const requestRoutes: Record<string, Handler> = {
  "/api/quorum/request-invite": requestInvite,
  "/api/quorum/invite-requests": inviteRequests,
};
