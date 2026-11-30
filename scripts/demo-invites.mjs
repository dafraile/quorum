#!/usr/bin/env node
// Builds QUORUM_INVITES for the demo server from a local list that never leaves this machine.
//
//   study-data/demo-invites.txt     one invite per line: a WhatsApp number in international form or an email address,
//                                   then an optional "# label". study-data/ is untracked.
//   study-data/demo-invite-key.txt  the HMAC key (created on first run); the same value is the QUORUM_INVITE_KEY secret.
//
//   node scripts/demo-invites.mjs           prints the digest list (no numbers or addresses) for `flyctl secrets set`
//   node scripts/demo-invites.mjs --check   prints how many invites there are and their labels
//
// Matches server/quorum/gate.ts: numbers are stored as E.164 ("+61…"), emails lower-cased.
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = path.resolve(process.env.STUDY_DATA_DIR || "study-data");
const listFile = path.join(dir, "demo-invites.txt");
const keyFile = path.join(dir, "demo-invite-key.txt");

if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString("base64url"), { mode: 0o600 });
const key = readFileSync(keyFile, "utf8").trim();

const canonical = (raw) => {
  const text = raw.trim();
  if (text.includes("@")) return text.toLowerCase();
  const digits = text.replace(/\D/g, "");
  if (text.startsWith("+")) return `+${digits}`;
  if (digits.startsWith("00")) return `+${digits.slice(2)}`;
  if (digits.startsWith("0")) return `+61${digits.slice(1)}`;
  throw new Error(`Write "${text}" with its country code (+…)`);
};

const entries = existsSync(listFile)
  ? readFileSync(listFile, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => {
        const [id, ...label] = line.split("#");
        return { id: canonical(id), label: label.join("#").trim() };
      })
  : [];

if (process.argv.includes("--check")) {
  console.log(`${entries.length} invite(s): ${entries.map((entry, index) => entry.label || `#${index + 1}`).join(", ")}`);
} else {
  process.stdout.write(entries.map((entry) => createHmac("sha256", key).update(entry.id).digest("hex")).join(","));
}
