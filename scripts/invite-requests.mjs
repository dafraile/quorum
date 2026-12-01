#!/usr/bin/env node
// Invite requests left on the demo server's landing page (wehavequorum.fly.dev/invite). Nothing is sent to anyone: you
// read the list, approve the people you want, and write to them yourself.
//
//   node scripts/invite-requests.mjs                  pending requests (newest first)
//   node scripts/invite-requests.mjs --all            every request: pending, invited and dismissed
//   node scripts/invite-requests.mjs approve <email>  adds the address to study-data/demo-invites.txt and updates the
//                                                     server's invite list (restarts the machine, ~20 s)
//   node scripts/invite-requests.mjs dismiss <email>  hides a request you will not take up (restore <email> undoes it)
//
// The admin token is study-data/demo-admin-token.txt (made on first run); the same value is the QUORUM_ADMIN_TOKEN secret
// on the Fly app (wehavequorum). QUORUM_DEMO_URL points elsewhere (e.g. a local run).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = "wehavequorum";
const base = (process.env.QUORUM_DEMO_URL || `https://${app}.fly.dev`).replace(/\/$/, "");
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.resolve(repo, process.env.STUDY_DATA_DIR || "study-data");
const tokenFile = path.join(dir, "demo-admin-token.txt");
const listFile = path.join(dir, "demo-invites.txt");
const flyctl = process.env.FLYCTL || path.join(os.homedir(), ".fly/bin/flyctl");

if (!existsSync(tokenFile)) {
  writeFileSync(tokenFile, randomBytes(32).toString("base64url"), { mode: 0o600 });
  console.log(`Made a new admin token in ${tokenFile}. Set it on the server once:`);
  console.log(`  ${flyctl} secrets set --app ${app} QUORUM_ADMIN_TOKEN="$(cat ${tokenFile})"`);
}
const token = readFileSync(tokenFile, "utf8").trim();

const call = async (method, body) => {
  const response = await fetch(`${base}/api/quorum/invite-requests`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${response.status}: ${payload.error ?? "request failed"}`);
  return payload;
};

/** What the visitor typed, safe to print: no control characters. */
const safe = (text = "") => String(text).replace(/\p{Cc}/gu, " ");
const when = (iso) => iso.slice(0, 16).replace("T", " ") + " UTC";

const [command, target] = process.argv.slice(2).filter((arg) => arg !== "--all");
const showAll = process.argv.includes("--all");

const main = async () => {
  if (!command) {
    const { requests, stored } = await call("GET");
    const shown = showAll ? requests : requests.filter((request) => request.status === "pending");
    const counts = ["pending", "invited", "dismissed"].map((status) => `${requests.filter((r) => r.status === status).length} ${status}`);
    console.log(`${base}: ${counts.join(", ")}${stored ? "" : " (server has no data directory: requests are lost on restart)"}\n`);
    for (const request of shown) {
      console.log(`${when(request.lastAt)}  ${safe(request.email)}${request.name ? `  (${safe(request.name)})` : ""}${showAll ? `  [${request.status}]` : ""}`);
      if (request.note) console.log(`    "${safe(request.note)}"`);
      if (request.times > 1) console.log(`    asked ${request.times} times since ${when(request.firstAt)}`);
    }
    if (!shown.length) console.log(showAll ? "No requests yet." : "Nothing pending.");
    else if (!showAll) console.log(`\nApprove with: node scripts/invite-requests.mjs approve <email>`);
  } else if (command === "dismiss" || command === "restore") {
    if (!target) throw new Error(`Usage: node scripts/invite-requests.mjs ${command} <email>`);
    await call("POST", { email: target, action: command });
    console.log(`${command === "dismiss" ? "Dismissed" : "Restored"} ${target}.`);
  } else if (command === "approve") {
    if (!target?.includes("@")) throw new Error("Usage: node scripts/invite-requests.mjs approve <email>");
    const email = target.trim().toLowerCase();
    const { requests } = await call("GET");
    const request = requests.find((item) => item.email === email);
    if (!request) throw new Error(`No request from ${email}. To invite someone who did not ask, add them to ${listFile} directly.`);
    const listed = existsSync(listFile) && readFileSync(listFile, "utf8").toLowerCase().split("\n").some((line) => line.split("#")[0].trim() === email);
    if (!listed) {
      const label = `${request.name ? `${safe(request.name).replace(/#/g, "")}, ` : ""}requested on the site (${new Date().toISOString().slice(0, 10)})`;
      appendFileSync(listFile, `${email}  # ${label}\n`);
      console.log(`Added ${email} to ${listFile}.`);
    }
    const digests = execFileSync(process.execPath, [path.join(repo, "scripts/demo-invites.mjs")], {
      encoding: "utf8",
      env: { ...process.env, STUDY_DATA_DIR: dir },
    });
    console.log(`Updating the invite list on ${app} (the machine restarts, about 20 s)…`);
    execFileSync(flyctl, ["secrets", "set", "--app", app, `QUORUM_INVITES=${digests}`], { stdio: ["ignore", "ignore", "inherit"] });
    let after;
    for (let tries = 0; tries < 15 && after?.status !== "invited"; tries++) {
      after = await call("GET")
        .then((payload) => payload.requests.find((item) => item.email === email))
        .catch(() => undefined); // the machine may still be starting
      if (after?.status !== "invited") await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    console.log(after?.status === "invited" ? `${email} is invited. Write to them: they sign in at ${base} with this address.` : `Check: status is ${after?.status}.`);
  } else {
    console.log("Usage: node scripts/invite-requests.mjs [--all] | approve <email> | dismiss <email> | restore <email>");
  }
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
