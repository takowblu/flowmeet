#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SITE_DIR = path.join(ROOT, "public");
const SITE_PATH = "meetroom";
const BRANCH = "gh-pages";
const API_ROOT = "https://api.github.com";
const API_VERSION = "2022-11-28";

function readEnv() {
  const file = path.join(ROOT, ".env");
  if (!fs.existsSync(file)) return {};
  const values = {};
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = raw.trim().match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) value = value.slice(1, -1);
    values[match[1]] = value;
  }
  return values;
}

function listFiles(directory, relative = "") {
  return fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).flatMap((entry) => {
    const child = path.posix.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Refusing to deploy symlink: ${child}`);
    if (entry.isDirectory()) return listFiles(directory, child);
    if (!entry.isFile()) return [];
    return [{ relative: child, fullPath: path.join(directory, child) }];
  });
}

async function deploy() {
  const env = readEnv();
  const token = process.env.PAGES_DEPLOY_TOKEN || env.PAGES_DEPLOY_TOKEN || process.env.GIT_KEY || env.GIT_KEY;
  const remote = process.env.GIT_REPO_URL || env.GIT_REPO_URL;
  let defaultSlug = "";
  if (remote) {
    const parsed = new URL(remote);
    if (parsed.hostname.toLowerCase() !== "github.com") throw new Error("GIT_REPO_URL must point to github.com.");
    defaultSlug = parsed.pathname.replace(/^\/+/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  }
  const slug = process.env.PAGES_REPOSITORY || env.PAGES_REPOSITORY || defaultSlug;
  if (!token) throw new Error("PAGES_DEPLOY_TOKEN is not configured.");
  if (!slug || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) throw new Error("PAGES_REPOSITORY must be owner/repository.");
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": API_VERSION,
    "User-Agent": "flowmeet-pages-deployer",
  };

  async function request(endpoint, method = "GET", body) {
    let response;
    try {
      response = await fetch(`${API_ROOT}/repos/${slug}/${endpoint}`, {
        method,
        headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      throw new Error(`GitHub API request failed (${error?.cause?.code || error?.name || "network error"}); credentials were not printed.`);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`GitHub API returned ${response.status}: ${data.message || "request failed"}`);
    return data;
  }

  const pages = await request("pages");
  if (pages.source?.branch !== BRANCH || (pages.source?.path || "/") !== "/") {
    throw new Error(`GitHub Pages is configured for ${pages.source?.branch || "unknown"}:${pages.source?.path || "/"}; expected ${BRANCH}:/.`);
  }
  const branch = await request(`branches/${BRANCH}`);
  const parentSha = branch.commit.sha;
  const baseCommit = await request(`git/commits/${parentSha}`);
  const baseTreeSha = baseCommit.tree.sha;
  const currentTree = await request(`git/trees/${baseTreeSha}?recursive=1`);
  if (currentTree.truncated) throw new Error("Pages tree was truncated; refusing to publish an incomplete tree.");
  const marker = `${SITE_PATH}/.meetroom-managed`;
  const existing = (currentTree.tree || []).filter((item) => item.path.startsWith(`${SITE_PATH}/`));
  if (existing.length && !existing.some((item) => item.path === marker)) {
    throw new Error(`Refusing to replace ${SITE_PATH}/ without its deployment marker.`);
  }

  const files = listFiles(SITE_DIR);
  if (!files.some((file) => file.relative === "index.html")) throw new Error("public/index.html is missing.");
  files.push({ relative: "current.html", fullPath: path.join(SITE_DIR, "index.html") });
  files.push({ relative: ".meetroom-managed", fullPath: null });

  const entries = [];
  for (const file of files) {
    const content = file.fullPath
      ? fs.readFileSync(file.fullPath).toString("base64")
      : Buffer.from("Flowmeet deployment marker. Managed by the Flowmeet source repository.\n").toString("base64");
    const blob = await request("git/blobs", "POST", { content, encoding: "base64" });
    entries.push({ path: `${SITE_PATH}/${file.relative}`, mode: "100644", type: "blob", sha: blob.sha });
  }

  // Release HTML aliases are retained in the Pages branch's commit history, but
  // removed from its current tree. Keep only the stable index.html/current.html URLs.
  const obsoleteNames = /^(?:latest|workspace|active|app|launch|release(?:-\d+)?)\.html$/i;
  for (const item of existing) {
    const relative = item.path.slice(`${SITE_PATH}/`.length);
    if (item.type === "blob" && obsoleteNames.test(relative) && !files.some((file) => file.relative === relative)) {
      entries.push({ path: item.path, mode: item.mode || "100644", type: "blob", sha: null });
    }
  }

  const tree = await request("git/trees", "POST", { base_tree: baseTreeSha, tree: entries });
  const commit = await request("git/commits", "POST", {
    message: "Deploy Flowmeet current release",
    tree: tree.sha,
    parents: [parentSha],
  });
  await request(`git/refs/heads/${BRANCH}`, "PATCH", { sha: commit.sha, force: false });
  console.log(JSON.stringify({ repository: slug, branch: BRANCH, commit: commit.sha, path: SITE_PATH, stableEntry: `https://${slug.split("/")[0]}.github.io/${slug.split("/")[1]}/${SITE_PATH}/current.html`, files: files.length }, null, 2));
}

deploy().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
