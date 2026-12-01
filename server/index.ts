// Production server: serves the built client from dist/ and the same /api routes
// the Vite dev server mounts. Build with `npm run build`, run with `npm start`.
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiRoutes, sendJson } from "./api.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(process.env.QUORUM_DIST_DIR || path.join(here, "..", "dist"));
const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || "0.0.0.0";

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/** This server's own address, for the absolute URLs link previews need (index.html's __SITE_ORIGIN__). */
const originOf = (req: IncomingMessage) => {
  const host = String(req.headers.host ?? "").toLowerCase();
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) return "";
  const forwarded = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
  const scheme = forwarded === "https" || forwarded === "http" ? forwarded : process.env.NODE_ENV === "production" ? "https" : "http";
  return `${scheme}://${host}`;
};

const fileExists = async (filePath: string) => {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
};

/** A retired address forwards everything to the current one (QUORUM_REDIRECT_TO=https://wehavequorum.fly.dev). */
const redirectTo = process.env.QUORUM_REDIRECT_TO?.replace(/\/$/, "");

const server = createServer(async (req, res) => {
  if (redirectTo) {
    // 301 for pages; 308 keeps the method and body for API calls from a page still open on the old address.
    res.statusCode = req.method === "GET" || req.method === "HEAD" ? 301 : 308;
    res.setHeader("Location", `${redirectTo}${req.url || "/"}`);
    res.end();
    return;
  }
  const pathname = decodeURIComponent(new URL(req.url || "/", "http://localhost").pathname);

  if (pathname.startsWith("/api/")) {
    const handler = apiRoutes[pathname];
    if (!handler) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }
    await handler(req, res);
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  // Resolve inside dist/ only; anything that is not a file falls back to the SPA shell.
  const requested = path.resolve(distDir, `.${pathname}`);
  const insideDist = requested === distDir || requested.startsWith(`${distDir}${path.sep}`);
  const filePath = insideDist && (await fileExists(requested)) ? requested : path.join(distDir, "index.html");

  res.statusCode = 200;
  res.setHeader("Content-Type", contentTypes[path.extname(filePath)] ?? "application/octet-stream");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (filePath.includes(`${path.sep}assets${path.sep}`)) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  }
  if (path.basename(filePath) === "index.html") {
    const page = Buffer.from((await readFile(filePath, "utf8")).replaceAll("__SITE_ORIGIN__", originOf(req)));
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Content-Length", page.length);
    res.end(req.method === "HEAD" ? undefined : page);
    return;
  }
  // The size up front: some link-preview fetchers (WhatsApp, Slack…) check it before taking an image.
  res.setHeader("Content-Length", (await stat(filePath)).size);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
});

server.listen(port, host, () => {
  console.log(`Quorum listening on http://${host}:${port} (serving ${distDir})`);
});
