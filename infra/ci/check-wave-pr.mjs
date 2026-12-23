#!/usr/bin/env node
/**
 * Wave issue link: the "Wave issue link" check on pull requests.
 *
 * Contributors work on issues in Drips Waves, and points are earned when the pull request that
 * closes an issue is merged. That only works if every contributor pull request says which issue it
 * closes, and the issue was actually given to its author. This check requires that the pull request
 * description closes an issue in this repository (`Closes #N`, `Fixes #N` or `Resolves #N`), and
 * that the issue:
 *
 * - exists, is an issue rather than a pull request, and is open;
 * - is assigned to the pull request's author, since the issue template says assignment comes
 *   before starting and two people building the same thing wastes one of them;
 * - carries exactly one `complexity: *` label, so the points it is worth are settled before review
 *   rather than argued about after it.
 *
 * Maintainers (owner, members, collaborators) and bots are exempt, and so is any pull request
 * labelled `no-issue`, which only someone with write access can add. The workflow runs main's copy
 * of this script, so a pull request cannot change the rule it is checked against.
 *
 * Plain JavaScript with no dependencies. Usage, inside GitHub Actions:
 *
 *     node infra/ci/check-wave-pr.mjs
 *
 * reads the pull request from GITHUB_EVENT_PATH, fetches the referenced issues with GITHUB_TOKEN,
 * writes a summary to GITHUB_STEP_SUMMARY, and exits 1 when the rules are not met.
 */

import { appendFileSync, readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

/** Author associations GitHub gives people with write access to the repository. */
const MAINTAINER_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** The label a maintainer adds to a pull request that legitimately has no issue. */
export const NO_ISSUE_LABEL = "no-issue";

/** Prefix of the Drips Wave complexity labels (`complexity: trivial` and so on). */
export const COMPLEXITY_PREFIX = "complexity: ";

/**
 * Issue numbers the description closes with a GitHub closing keyword. Only `#N` and links to
 * issues in this repository count: a closing keyword pointing at another repository closes nothing
 * here. Keywords inside HTML comments (the pull request template's hints) are ignored.
 */
export function findClosingIssues(body, repository) {
  let text = body ?? "";
  // Repeat until nothing changes, so removing one comment cannot splice a new one together.
  for (let previous; previous !== text;) {
    previous = text;
    text = text.replace(/<!--[\s\S]*?-->/g, "");
  }
  const keyword = String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+`;
  const escaped = repository.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const target = String.raw`(?:#|https://github\.com/${escaped}/issues/)(\d+)\b`;
  const pattern = new RegExp(keyword + target, "gi");
  const numbers = new Set();
  for (const match of text.matchAll(pattern)) numbers.add(Number.parseInt(match[1], 10));
  return [...numbers];
}

/** Why a pull request does not need an issue, or null when it does. */
export function exemption(pullRequest) {
  if (pullRequest.user?.type === "Bot") return `opened by a bot (${pullRequest.user.login})`;
  if (MAINTAINER_ASSOCIATIONS.has(pullRequest.author_association)) {
    return `opened by a maintainer (${pullRequest.user?.login ?? "unknown"})`;
  }
  const labels = (pullRequest.labels ?? []).map((label) => label.name);
  if (labels.includes(NO_ISSUE_LABEL)) return `labelled \`${NO_ISSUE_LABEL}\` by a maintainer`;
  return null;
}

/**
 * Problems with one referenced issue, for a pull request by `author`. An empty list means the
 * issue satisfies every rule. `issue` is the GitHub REST issue object, or null when it was not
 * found.
 */
export function issueProblems(number, issue, author) {
  if (!issue) return [`#${number} does not exist in this repository.`];
  if (issue.pull_request) return [`#${number} is a pull request, not an issue.`];

  const problems = [];
  if (issue.state !== "open") problems.push(`#${number} is closed.`);

  const assignees = (issue.assignees ?? []).map((user) => user.login.toLowerCase());
  if (!assignees.includes(author.toLowerCase())) {
    problems.push(
      `#${number} is not assigned to @${author}. Ask on the issue to be assigned before working on it.`,
    );
  }

  const complexity = (issue.labels ?? [])
    .map((label) => (typeof label === "string" ? label : label.name))
    .filter((name) => name.startsWith(COMPLEXITY_PREFIX));
  if (complexity.length === 0) {
    problems.push(
      `#${number} has no \`complexity: *\` label, so its points are not settled. A maintainer needs to add one.`,
    );
  } else if (complexity.length > 1) {
    problems.push(
      `#${number} has more than one complexity label (${complexity.join(", ")}). A maintainer needs to keep one.`,
    );
  }
  return problems;
}

/**
 * The verdict for a pull request. `issues` maps each referenced number to its issue object (or
 * null). The pull request passes when at least one referenced issue has no problems.
 */
export function evaluate(pullRequest, issues, repository) {
  const exempt = exemption(pullRequest);
  if (exempt) return { ok: true, exempt, closes: [], problems: [] };

  const closes = findClosingIssues(pullRequest.body, repository);
  if (closes.length === 0) {
    return {
      ok: false,
      exempt: null,
      closes,
      problems: [
        "The description does not close an issue. Add a line such as `Closes #123` with the number of the issue you were assigned.",
      ],
    };
  }

  const author = pullRequest.user?.login ?? "";
  const perIssue = closes.map((number) =>
    issueProblems(number, issues.get(number) ?? null, author),
  );
  const ok = perIssue.some((problems) => problems.length === 0);
  return { ok, exempt: null, closes, problems: ok ? [] : perIssue.flat() };
}

/** Markdown for the job summary. */
export function summarise(result) {
  if (result.exempt)
    return `### Wave issue link: not required\n\nThis pull request was ${result.exempt}.\n`;
  if (result.ok) {
    return `### Wave issue link: ok\n\nCloses ${result.closes.map((n) => `#${n}`).join(", ")}, assigned to the author and labelled with its complexity.\n`;
  }
  return [
    "### Wave issue link: needs attention",
    "",
    ...result.problems.map((problem) => `- ${problem}`),
    "",
    'Every contributor pull request closes an issue that was assigned to its author and has a complexity label. See CONTRIBUTING.md, "Working on a Drips Wave issue". After fixing it, edit the pull request description (or push a commit) to run this check again.',
    "",
  ].join("\n");
}

async function fetchIssue(repository, number, token) {
  const response = await fetch(`https://api.github.com/repos/${repository}/issues/${number}`, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
    },
  });
  if (response.status === 404 || response.status === 410) return null;
  if (!response.ok) throw new Error(`GitHub API answered ${response.status} for issue #${number}`);
  return response.json();
}

async function main() {
  const { GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_STEP_SUMMARY } = process.env;
  if (!GITHUB_EVENT_PATH || !GITHUB_REPOSITORY || !GITHUB_TOKEN) {
    process.stderr.write(
      "wave issue link: GITHUB_EVENT_PATH, GITHUB_REPOSITORY and GITHUB_TOKEN are required\n",
    );
    process.exit(2);
  }

  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
  const pullRequest = event.pull_request;
  const issues = new Map();
  if (!exemption(pullRequest)) {
    for (const number of findClosingIssues(pullRequest.body, GITHUB_REPOSITORY)) {
      issues.set(number, await fetchIssue(GITHUB_REPOSITORY, number, GITHUB_TOKEN));
    }
  }

  const result = evaluate(pullRequest, issues, GITHUB_REPOSITORY);
  const summary = summarise(result);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, summary);
  process.stdout.write(summary);
  if (!result.ok) {
    for (const problem of result.problems)
      process.stdout.write(`::error title=Wave issue link::${problem}\n`);
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
