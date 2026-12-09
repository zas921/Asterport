#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = path.join(projectRoot, "docs/migration/source-baseline.json");

// Deliberately fixed: do not walk the source tree or read runtime/configuration data.
const sourceFiles = Object.freeze([
  "LICENSE",
  "package.json",
  "server/package.json",
  "pc/src/agent/core.js",
  "pc/src/agent-runtime/index.js",
  "pc/src/agent-runtime/sandbox.js",
  "server/src/devices/hub.ts",
  "server/src/work/queue.ts",
  "server/src/agents/handoff-checkpoint.ts",
  "server/src/turns/run-turn.ts",
  "server/src/resource-admission.ts",
  "agent-computer/src/control.ts",
  "android/app/src/main/java/cn/ayase/chisabot/phone/PhoneAccessibilityService.kt",
  "server/tests/devices-hub-resume.test.ts",
  "server/tests/goal-recovery.integration.test.ts",
]);

function parseSourceRoot(args) {
  if (args.length === 0) return { input: path.resolve(projectRoot, "../source"), mode: "default-relative" };
  if (args.length === 2 && args[0] === "--source-root" && path.isAbsolute(args[1])) {
    return { input: args[1], mode: "explicit-absolute-redacted" };
  }
  throw new Error("Usage: node scripts/capture-source-baseline.mjs [--source-root ABSOLUTE_PATH]");
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

function git(sourceRoot, args) {
  const result = spawnSync("git", ["-c", "core.fsmonitor=false", "-C", sourceRoot, ...args], {
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  // Never forward stderr/stdout on failure: either may contain private paths.
  return result.status === 0 && !result.error ? result.stdout : null;
}

function countStatusEntries(porcelain) {
  const records = porcelain.split("\0");
  let count = 0;
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (!record) continue;
    if (record.length < 3 || record[2] !== " ") return null;
    count += 1;
    // In -z output a rename/copy has a second path record, not a second change.
    if (/[RC]/u.test(record.slice(0, 2))) i += 1;
  }
  return count;
}

async function captureGit(sourceRoot) {
  const top = git(sourceRoot, ["rev-parse", "--show-toplevel"]);
  if (top === null) return { status: "unavailable", head: null, trackedDirtyEntryCount: null };
  let resolvedTop;
  try { resolvedTop = await realpath(top.trim()); } catch {
    return { status: "unavailable", head: null, trackedDirtyEntryCount: null };
  }
  if (path.relative(sourceRoot, resolvedTop) !== "") {
    return { status: "source-is-not-repository-root", head: null, trackedDirtyEntryCount: null };
  }
  const headText = git(sourceRoot, ["rev-parse", "--verify", "HEAD"]);
  const statusText = git(sourceRoot, ["status", "--porcelain", "--untracked-files=no", "-z"]);
  const head = headText?.trim();
  const dirtyCount = statusText === null ? null : countStatusEntries(statusText);
  return {
    status: head && /^[a-f0-9]{40,64}$/iu.test(head) && dirtyCount !== null ? "captured" : "incomplete",
    head: head && /^[a-f0-9]{40,64}$/iu.test(head) ? head : null,
    trackedDirtyEntryCount: dirtyCount,
  };
}

async function fingerprint(root, relativePath) {
  const candidate = path.join(root, relativePath);
  const resolved = await realpath(candidate);
  if (!isInside(root, resolved)) throw new Error(`Allowlisted file escapes its root: ${relativePath}`);
  if (!(await lstat(candidate)).isFile()) throw new Error(`Allowlisted entry is not a regular file: ${relativePath}`);
  const before = await stat(candidate, { bigint: true });
  const content = await readFile(candidate);
  const after = await stat(candidate, { bigint: true });
  if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ino !== after.ino) {
    throw new Error(`Allowlisted file changed while being read: ${relativePath}`);
  }
  return { path: relativePath, bytes: content.length, sha256: createHash("sha256").update(content).digest("hex") };
}

async function main() {
  const source = parseSourceRoot(process.argv.slice(2));
  const sourceRoot = await realpath(source.input);
  const rootInfo = await stat(sourceRoot);
  if (!rootInfo.isDirectory()) throw new Error("Source root must be a directory.");
  const startedAt = new Date().toISOString();
  const beforeGit = await captureGit(sourceRoot);
  const files = [];
  for (const relativePath of sourceFiles) files.push(await fingerprint(sourceRoot, relativePath));
  const blueprint = await fingerprint(await realpath(projectRoot), "docs/blueprint.zh-CN.md");
  const afterGit = await captureGit(sourceRoot);
  const snapshot = {
    schemaVersion: 1,
    purpose: "Read-only migration reference; not proof of production/source parity or completed acceptance.",
    startedAt,
    capturedAt: new Date().toISOString(),
    sourceLocation: source.mode === "default-relative" ? "../source (relative to project root)" : "explicit absolute path (not recorded)",
    sourceGit: afterGit,
    gitMetadataStableDuringCapture: beforeGit.status === "captured" && afterGit.status === "captured"
      ? beforeGit.head === afterGit.head && beforeGit.trackedDirtyEntryCount === afterGit.trackedDirtyEntryCount
      : null,
    files,
    blueprint,
    limitations: [
      "Only the explicit allowlist is hashed; this is not a full repository snapshot.",
      "Git status excludes untracked files; private changed paths are neither saved nor printed.",
      "The tracked dirty count includes Git porcelain entries, not a count of modified source lines.",
      "Matching HEAD and dirty counts do not guarantee an atomic snapshot; concurrent edits may retain the same count.",
      "No production system, deployed image, credentials, model service or device was accessed.",
      "Existing test files were fingerprinted, not executed; their presence does not demonstrate passing tests.",
    ],
  };
  // Failures before this point leave the prior baseline untouched.
  await mkdir(path.dirname(outputPath), { recursive: true });
  const temporaryPath = `${outputPath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(snapshot, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  await rename(temporaryPath, outputPath);
  console.log(`Captured ${files.length} allowlisted files and the blueprint into docs/migration/source-baseline.json.`);
  console.log(`Git metadata: ${afterGit.status}; tracked dirty entries: ${afterGit.trackedDirtyEntryCount ?? "unknown"}.`);
}

main().catch((error) => {
  // Node filesystem errors embed full paths; report only safe, authored messages.
  const safeMessage = typeof error?.message === "string" && (
    error.message.startsWith("Usage:") || error.message.startsWith("Allowlisted ") || error.message === "Source root must be a directory."
  ) ? error.message : "Baseline capture failed; verify the source root, allowlisted files, Git availability and output permissions.";
  console.error(safeMessage);
  process.exitCode = 1;
});
