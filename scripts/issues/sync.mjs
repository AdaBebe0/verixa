/**
 * Brings existing open roadmap issues in line with the current roadmap and issue template.
 *
 *     node scripts/issues/sync.mjs                 # dry run: lists what would change
 *     node scripts/issues/sync.mjs --only 371      # one issue
 *     node scripts/issues/sync.mjs --execute
 *
 * `push.mjs` creates issues and never touches them again, so a template change or a corrected
 * roadmap entry never reached the issues already on GitHub. This script re-renders each open issue
 * that carries a roadmap id (the hidden marker in its body, or the old `[NNN]` title prefix) and
 * updates, only where they differ:
 *
 * - the body, rendered with the issue's own number so its "Closes #N" line is exact;
 * - the title, when the roadmap entry was renamed;
 * - the Wave complexity label, only on issues that have none yet. A complexity label a maintainer
 *   set by hand is never changed, and the body's Complexity line is rendered to match it. Other
 *   labels are left alone too.
 *
 * Closed issues are never touched. Issues without a roadmap id (bugs, chores) are listed and
 * skipped: they are written by hand.
 */
import { spawnSync } from "node:child_process";

import { loadRoadmap, roadmapIdOf } from "./roadmap.mjs";
import { complexityLabel, renderIssueBody, renderIssueTitle, waveComplexityOf } from "./render.mjs";

const REPO = "Kyvera-Labs/verixa";

/** Prefix of the Drips Wave complexity labels. */
const COMPLEXITY_PREFIX = "complexity: ";

/** Pause between edits. Comfortably under GitHub's secondary limits. */
const DELAY_MS = 2000;

/** Attempts per `gh` call. Every edit here is idempotent, so retrying one is always safe. */
const ATTEMPTS = 4;

function gh(args, { input } = {}) {
  let failure = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const result = spawnSync("gh", args, {
      encoding: "utf8",
      shell: false,
      input,
      maxBuffer: 256 * 1024 * 1024,
    });
    if (result.status === 0) return result.stdout;
    failure = result.stderr || result.stdout || String(result.error ?? "");
    if (attempt < ATTEMPTS) {
      // Synchronous back-off: 5s, 10s, 15s. Network drops here last seconds to minutes.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 5000);
    }
  }
  throw new Error(`gh ${args.slice(0, 3).join(" ")} failed:\n${failure}`);
}

function parseArgs(argv) {
  const args = { execute: false, only: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--execute") args.execute = true;
    if (argv[i] === "--only") args.only = Number.parseInt(argv[i + 1], 10);
  }
  return args;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Line endings and trailing space differ between what GitHub stores and what we render. */
const normalise = (text) => text.replace(/\r\n/g, "\n").trim();

async function main() {
  const { execute, only } = parseArgs(process.argv.slice(2));
  const { issues, phases } = await loadRoadmap();
  const byId = new Map(issues.map((issue) => [issue.id, issue]));

  const all = JSON.parse(
    gh([
      "issue",
      "list",
      "--repo",
      REPO,
      "--state",
      "all",
      "--limit",
      "1000",
      "--json",
      "number,title,state,body,labels",
    ]),
  );

  // Every roadmap id that has an issue, open or closed, so dependencies link to real numbers.
  const numbers = {};
  for (const issue of all) {
    const id = roadmapIdOf(issue);
    if (id) numbers[id] = issue.number;
  }

  const open = all
    .filter((issue) => issue.state === "OPEN")
    .filter((issue) => only === null || issue.number === only)
    .sort((a, b) => a.number - b.number);

  const changes = [];
  const skipped = [];
  const ambiguous = [];
  for (const issue of open) {
    const id = roadmapIdOf(issue);
    const entry = id ? byId.get(id) : undefined;
    if (!entry) {
      skipped.push(issue);
      continue;
    }

    // A complexity label a maintainer set by hand always wins: sync never changes it, and the
    // body is rendered to match it. The roadmap estimate only labels issues that have none.
    const current = issue.labels.map((label) => label.name);
    const labelled = current
      .filter((name) => name.startsWith(COMPLEXITY_PREFIX))
      .map((name) => name.slice(COMPLEXITY_PREFIX.length));
    if (labelled.length > 1) ambiguous.push(issue);
    const level = labelled.length === 1 ? labelled[0] : undefined;

    const body = renderIssueBody(entry, phases.get(entry.phase), numbers, issue.number, level);
    const title = renderIssueTitle(entry);
    const wanted = complexityLabel(waveComplexityOf(entry.complexity));

    const change = {
      number: issue.number,
      title,
      body: normalise(issue.body) !== normalise(body) ? body : null,
      retitle: issue.title !== title,
      addLabel: labelled.length === 0 ? wanted : null,
      removeLabels: [],
    };
    if (change.body || change.retitle || change.addLabel || change.removeLabels.length > 0) {
      changes.push(change);
    }
  }

  process.stdout.write(
    `Open issues:          ${String(open.length)}\n` +
      `To update:            ${String(changes.length)}\n` +
      `Without roadmap id:   ${String(skipped.length)} (written by hand, not touched)\n` +
      `Mode:                 ${execute ? "EXECUTE: issues will be edited" : "DRY RUN: nothing will be edited"}\n\n`,
  );

  const failed = [];
  for (const [index, change] of changes.entries()) {
    const what = [
      change.body ? "body" : null,
      change.retitle ? "title" : null,
      change.addLabel ? `+${change.addLabel}` : null,
      ...change.removeLabels.map((label) => `-${label}`),
    ].filter(Boolean);
    const position = `[${String(index + 1).padStart(3)}/${String(changes.length)}]`;
    process.stdout.write(
      `${position} #${String(change.number)} ${change.title}: ${what.join(", ")}\n`,
    );
    if (!execute) continue;

    const args = ["issue", "edit", String(change.number), "--repo", REPO];
    if (change.retitle) args.push("--title", change.title);
    if (change.addLabel) args.push("--add-label", change.addLabel);
    for (const label of change.removeLabels) args.push("--remove-label", label);
    if (change.body) args.push("--body-file", "-");
    try {
      gh(args, { input: change.body ?? undefined });
    } catch (error) {
      // Keep going: one unreachable issue should not leave the rest stale. A re-run picks up
      // whatever is still different.
      failed.push(change.number);
      process.stdout.write(
        `  FAILED #${String(change.number)}: ${String(error.message).split("\n").pop()}\n`,
      );
    }
    await sleep(DELAY_MS);
  }

  if (failed.length > 0) {
    process.stdout.write(
      `\n${String(failed.length)} edit(s) failed: ${failed.map((n) => `#${String(n)}`).join(" ")}. Re-run to retry them.\n`,
    );
    process.exitCode = 1;
  }

  if (ambiguous.length > 0) {
    process.stdout.write(`
More than one complexity label (left as they are; a maintainer should keep one):
`);
    for (const issue of ambiguous)
      process.stdout.write(`  #${String(issue.number)} ${issue.title}
`);
  }

  if (skipped.length > 0) {
    process.stdout.write(`\nNot touched (no roadmap id):\n`);
    for (const issue of skipped)
      process.stdout.write(`  #${String(issue.number)} ${issue.title}\n`);
  }
  if (!execute) process.stdout.write(`\nDry run complete. Add --execute to apply.\n`);
}

await main();
