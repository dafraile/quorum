// Invite gate for the public Quorum demo (Clinical and Thinking), switched on with QUORUM_GATE=invite.
//
// People are invited by WhatsApp number or email address. The server never holds the list in plain text: QUORUM_INVITES
// is a comma- or newline-separated list of HMAC-SHA256 digests of each normalised identifier, keyed with QUORUM_INVITE_KEY.
// Both are deployment secrets; scripts/demo-invites.mjs builds the list from a local, untracked file.
//
// This checks that someone knows an invited number or address. It does not prove they own it (no code is sent), so it is
// paired with per-invite and global daily call caps, and an invite can be revoked by removing it from the list.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

export const gateOn = () => process.env.QUORUM_GATE === "invite";

const key = () => process.env.QUORUM_INVITE_KEY ?? "";
const digest = (value: string) => createHmac("sha256", key()).update(value).digest("hex");
const invites = () =>
  new Set(
    (process.env.QUORUM_INVITES ?? "")
      .split(/[\s,]+/)
      .map((item) => item.trim().toLowerCase())
      .filter((item) => /^[0-9a-f]{64}$/.test(item)),
  );

/**
 * The forms an identifier might be invited under. Emails are lower-cased. Phone numbers become E.164: "+…" or "00…" is
 * international; a leading 0 is read as an Australian national number; bare digits are tried as international, and a
 * ten-digit number also as North American (+1).
 */
export const identifierCandidates = (raw: string): string[] => {
  const text = raw.trim();
  if (text.includes("@")) return [text.toLowerCase()];
  const digits = text.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return [];
  if (text.startsWith("+")) return [`+${digits}`];
  if (digits.startsWith("00")) return [`+${digits.slice(2)}`];
  if (digits.startsWith("0")) return [`+61${digits.slice(1)}`];
  const forms = [`+${digits}`];
  if (digits.length === 10) forms.push(`+1${digits}`);
  if (digits.length === 9 && digits.startsWith("4")) forms.push(`+61${digits}`);
  return forms;
};

/** The digest an identifier is listed under (what scripts/demo-invites.mjs writes), or undefined if it is not invited. */
export const invitedDigest = (raw: string) => {
  const listed = invites();
  return identifierCandidates(raw)
    .map(digest)
    .find((item) => listed.has(item));
};

// ------------------------------------------------------------------ the session cookie

const cookieName = "quorum_invite";
const sessionDays = 30;

const sign = (value: string) => createHmac("sha256", key()).update(`session:${value}`).digest("base64url");

const cookieOf = (req: IncomingMessage) => {
  const header = req.headers.cookie ?? "";
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === cookieName) return rest.join("=");
  }
  return undefined;
};

/** The invite a request is signed in under, while that invite is still on the list. */
export const invitedAs = (req: IncomingMessage): string | undefined => {
  const value = cookieOf(req);
  if (!value) return undefined;
  const [id, expires, signature] = value.split(".");
  if (!id || !expires || !signature) return undefined;
  const expected = sign(`${id}.${expires}`);
  if (expected.length !== signature.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return undefined;
  if (Number(expires) < Date.now()) return undefined;
  return invites().has(id) ? id : undefined;
};

const setCookie = (res: ServerResponse, value: string, maxAgeSeconds: number) => {
  res.setHeader(
    "Set-Cookie",
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`,
  );
};

// ------------------------------------------------------------------ limits

const perInvitePerDay = () => Number(process.env.QUORUM_DAILY_PER_INVITE) || 150;
const totalPerDay = () => Number(process.env.QUORUM_DAILY_TOTAL) || 1500;
const day = () => new Date().toISOString().slice(0, 10);
let usage = { day: day(), total: 0, byInvite: new Map<string, number>() };

/** Counts one model call; false when the invite's or the day's allowance is used up. Counts reset at midnight UTC. */
const spend = (invite: string) => {
  if (usage.day !== day()) usage = { day: day(), total: 0, byInvite: new Map() };
  const used = usage.byInvite.get(invite) ?? 0;
  if (used >= perInvitePerDay() || usage.total >= totalPerDay()) return false;
  usage.byInvite.set(invite, used + 1);
  usage.total += 1;
  return true;
};

/** Failed sign-ins per client address, to stop anyone working through numbers. */
const attempts = new Map<string, number[]>();
const attemptWindowMs = 15 * 60 * 1000;
const maxAttempts = 8;
export const clientOf = (req: IncomingMessage) =>
  String(req.headers["fly-client-ip"] ?? req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "unknown")
    .split(",")[0]
    .trim();

// ------------------------------------------------------------------ routes

export const json = (res: ServerResponse, status: number, payload: unknown) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
};

export const readJson = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) break;
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
};

const signIn: Handler = async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
  const client = clientOf(req);
  const now = Date.now();
  const recent = (attempts.get(client) ?? []).filter((at) => now - at < attemptWindowMs);
  if (recent.length >= maxAttempts) return json(res, 429, { error: "Too many tries. Please wait a few minutes and try again." });

  const body = await readJson(req);
  const raw = typeof body.id === "string" ? body.id.slice(0, 120) : "";
  const found = key() ? invitedDigest(raw) : undefined;
  if (!found) {
    attempts.set(client, [...recent, now]); // only misses count towards the limit
    return json(res, 403, {
      error: "That number or address is not on the invite list. Use the WhatsApp number (with its country code) or the email you asked for the invite with.",
    });
  }
  const expires = String(now + sessionDays * 86400 * 1000);
  setCookie(res, `${found}.${expires}.${sign(`${found}.${expires}`)}`, sessionDays * 86400);
  json(res, 200, { ok: true });
};

const signOut: Handler = (_req, res) => {
  setCookie(res, "", 0);
  json(res, 200, { ok: true });
};

/** Model-free routes: they answer for anyone signed in and do not count against the allowance. */
const free = new Set(["/api/quorum/library", "/api/quorum/event", "/api/quorum/snapshot"]);

/** Wraps the demo routes: signed-in invites only, and model calls within the daily allowance. */
export const gateRoutes = (routes: Record<string, Handler>): Record<string, Handler> => {
  if (!gateOn()) return routes;
  const gated = Object.fromEntries(
    Object.entries(routes).map(([path, handler]) => [
      path,
      (async (req, res) => {
        res.setHeader("X-Quorum-Gate", "invite"); // tells the page to offer "Sign out"
        const invite = invitedAs(req);
        if (!invite) return json(res, 401, { error: "Please sign in with your invite.", gate: "invite" });
        if (!free.has(path) && !spend(invite)) {
          return json(res, 429, { error: "Today's allowance for the demo is used up. It resets at midnight UTC." });
        }
        await handler(req, res);
      }) as Handler,
    ]),
  );
  return { ...gated, "/api/quorum/signin": signIn, "/api/quorum/signout": signOut };
};
