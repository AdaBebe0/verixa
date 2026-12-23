import { describe, expect, it } from "vitest";

import {
  evaluate,
  exemption,
  findClosingIssues,
  issueProblems,
  summarise,
} from "../../infra/ci/check-wave-pr.mjs";

/**
 * The "Wave issue link" check (infra/ci/check-wave-pr.mjs): a contributor pull request must close
 * an open issue that is assigned to its author and carries one complexity label.
 */
const REPO = "Kyvera-Labs/verixa";

function pullRequest(overrides: Record<string, unknown> = {}) {
  return {
    body: "Closes #42\n\nAdds the thing.",
    user: { login: "contributor", type: "User" },
    author_association: "CONTRIBUTOR",
    labels: [] as { name: string }[],
    ...overrides,
  };
}

function issue(overrides: Record<string, unknown> = {}) {
  return {
    state: "open",
    assignees: [{ login: "contributor" }],
    labels: [{ name: "complexity: medium" }, { name: "phase-12" }],
    ...overrides,
  };
}

describe("findClosingIssues", () => {
  it("reads every GitHub closing keyword, case-insensitively", () => {
    const body = "closes #1\nFixes #2\nRESOLVED #3\nfixed: #4\nResolves #5";
    expect(findClosingIssues(body, REPO)).toEqual([1, 2, 3, 4, 5]);
  });

  it("accepts a full link to an issue in this repository", () => {
    expect(findClosingIssues(`Closes https://github.com/${REPO}/issues/77`, REPO)).toEqual([77]);
  });

  it("ignores links to other repositories, which close nothing here", () => {
    expect(findClosingIssues("Closes https://github.com/someone/else/issues/77", REPO)).toEqual([]);
  });

  it("ignores a mention without a closing keyword", () => {
    expect(findClosingIssues("Related to #42, see #43", REPO)).toEqual([]);
  });

  it("ignores a closing keyword in an HTML comment spliced together from two comments", () => {
    expect(findClosingIssues("<!<!-- x -->-- Closes #9 -->", REPO)).toEqual([]);
  });

  it("ignores the template's hint inside an HTML comment", () => {
    expect(findClosingIssues("<!-- e.g. Closes #123 -->\nNo issue here", REPO)).toEqual([]);
  });

  it("does not match a keyword that is only part of a word", () => {
    expect(findClosingIssues("encloses #42", REPO)).toEqual([]);
  });
});

describe("exemption", () => {
  it("exempts bots such as Dependabot", () => {
    const pr = pullRequest({ user: { login: "dependabot[bot]", type: "Bot" }, body: "" });
    expect(exemption(pr)).toContain("bot");
  });

  it.each(["OWNER", "MEMBER", "COLLABORATOR"])("exempts a %s", (association) => {
    expect(exemption(pullRequest({ author_association: association }))).toContain("maintainer");
  });

  it("exempts a pull request labelled no-issue", () => {
    expect(exemption(pullRequest({ labels: [{ name: "no-issue" }] }))).toContain("no-issue");
  });

  it.each(["CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "NONE"])(
    "does not exempt %s",
    (association) => {
      expect(exemption(pullRequest({ author_association: association }))).toBeNull();
    },
  );
});

describe("issueProblems", () => {
  it("accepts an open, assigned issue with one complexity label", () => {
    expect(issueProblems(42, issue(), "contributor")).toEqual([]);
  });

  it("matches the assignee case-insensitively, as GitHub logins are", () => {
    expect(
      issueProblems(42, issue({ assignees: [{ login: "Contributor" }] }), "contributor"),
    ).toEqual([]);
  });

  it("rejects an issue that does not exist", () => {
    expect(issueProblems(42, null, "contributor")).toEqual([
      "#42 does not exist in this repository.",
    ]);
  });

  it("rejects a pull request referenced as if it were an issue", () => {
    const problems = issueProblems(42, issue({ pull_request: { url: "x" } }), "contributor");
    expect(problems).toEqual(["#42 is a pull request, not an issue."]);
  });

  it("rejects a closed issue", () => {
    expect(issueProblems(42, issue({ state: "closed" }), "contributor")).toEqual([
      "#42 is closed.",
    ]);
  });

  it("rejects an issue assigned to someone else", () => {
    const problems = issueProblems(42, issue({ assignees: [{ login: "someone" }] }), "contributor");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("not assigned to @contributor");
  });

  it("rejects an issue with no complexity label", () => {
    const problems = issueProblems(42, issue({ labels: [{ name: "phase-12" }] }), "contributor");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("no `complexity: *` label");
  });

  it("rejects an issue with two complexity labels", () => {
    const labels = [{ name: "complexity: trivial" }, { name: "complexity: high" }];
    const problems = issueProblems(42, issue({ labels }), "contributor");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("more than one complexity label");
  });

  it("reports every problem at once, so the contributor fixes them in one go", () => {
    const problems = issueProblems(
      42,
      issue({ state: "closed", assignees: [], labels: [] }),
      "contributor",
    );
    expect(problems).toHaveLength(3);
  });
});

describe("evaluate", () => {
  it("passes a pull request closing a valid issue", () => {
    const result = evaluate(pullRequest(), new Map([[42, issue()]]), REPO);
    expect(result).toMatchObject({ ok: true, closes: [42], problems: [] });
  });

  it("fails a pull request that closes nothing", () => {
    const result = evaluate(pullRequest({ body: "Small fix." }), new Map(), REPO);
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain("does not close an issue");
  });

  it("fails when the only referenced issue has a problem", () => {
    const result = evaluate(pullRequest(), new Map([[42, issue({ assignees: [] })]]), REPO);
    expect(result.ok).toBe(false);
    expect(result.problems).toHaveLength(1);
  });

  it("passes when one of several referenced issues is valid", () => {
    const pr = pullRequest({ body: "Closes #41\nCloses #42" });
    const result = evaluate(
      pr,
      new Map([
        [41, null],
        [42, issue()],
      ]),
      REPO,
    );
    expect(result.ok).toBe(true);
  });

  it("passes an exempt pull request without reading its description", () => {
    const pr = pullRequest({ author_association: "OWNER", body: "" });
    const result = evaluate(pr, new Map(), REPO);
    expect(result.ok).toBe(true);
    expect(result.exempt).toContain("maintainer");
  });
});

describe("summarise", () => {
  it("lists every problem and tells the contributor how to re-run the check", () => {
    const text = summarise({
      ok: false,
      exempt: null,
      closes: [42],
      problems: ["#42 is closed."],
    });
    expect(text).toContain("needs attention");
    expect(text).toContain("- #42 is closed.");
    expect(text).toContain("edit the pull request description");
  });

  it("says why an exempt pull request needed nothing", () => {
    const text = summarise({ ok: true, exempt: "opened by a bot (x)", closes: [], problems: [] });
    expect(text).toContain("not required");
  });
});
