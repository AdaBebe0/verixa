/**
 * Renders a parsed roadmap entry into a GitHub issue body in the Drips Wave format: description and
 * why it matters, a complexity level that maps to Wave points, requirements and context, suggested
 * execution, the changes to implement, how to test and commit, and the guidelines a pull request is
 * reviewed against. A contributor should be able to start from it without asking questions, and a
 * reviewer should be able to check a pull request against it line by line.
 */

import { roadmapMarker } from "./roadmap.mjs";

/** Which package a file path belongs to, used to pick the right exemplars. */
function packageOf(filesAffected) {
  const match = /packages\/([a-z-]+)/.exec(filesAffected ?? "");
  if (match) return match[1];
  if (/apps\/api/.test(filesAffected ?? "")) return "api";
  if (/^tests\//m.test(filesAffected ?? "")) return "tests";
  return null;
}

/** Which architectural layer, inferred from the paths the issue touches. */
function layerOf(filesAffected = "") {
  if (/domain\/entities/.test(filesAffected)) return "domain-entity";
  if (/domain\/value-objects/.test(filesAffected)) return "domain-value-object";
  if (/application\/ports/.test(filesAffected)) return "port";
  if (/application\/use-cases/.test(filesAffected)) return "use-case";
  if (/infrastructure\/persistence/.test(filesAffected)) return "adapter";
  if (/infrastructure/.test(filesAffected)) return "infrastructure";
  if (/routes|apps\/api/.test(filesAffected)) return "http";
  if (/\.github|Dockerfile|docker-compose|scripts\//.test(filesAffected)) return "ops";
  if (/docs\//.test(filesAffected)) return "docs";
  if (/^tests\//m.test(filesAffected) || /integration/.test(filesAffected)) return "tests";
  return "general";
}

/**
 * Real files in this repository that already solve the same shape of problem.
 *
 * Every path here is verified to exist. A broken pointer is worse than no
 * pointer: it costs the contributor the time to discover it is broken and
 * then the confidence that anything else in the issue is accurate.
 */
const EXEMPLARS = {
  "domain-entity": [
    ["packages/identity/domain/entities/user.ts", "state transitions, invariants, domain events"],
    ["packages/audit/domain/entities/audit-log-entry.ts", "hashing, canonical form, no-setters"],
  ],
  "domain-value-object": [
    [
      "packages/identity/domain/value-objects/email.ts",
      "validation returning Result, normalisation",
    ],
    [
      "packages/credentials/domain/value-objects/raw-password.ts",
      "a value object that must never leak — redaction across every serialisation path",
    ],
  ],
  port: [
    [
      "packages/identity/application/ports/user-repository.ts",
      "method contracts documented in prose",
    ],
    [
      "packages/stellar-anchor/application/ports/hash-anchor.ts",
      "a port with no mention of its adapter",
    ],
  ],
  "use-case": [
    ["packages/identity/application/use-cases/register-user.ts", "the simplest complete example"],
    [
      "packages/credentials/application/use-cases/authenticate-with-password.ts",
      "a harder one: transaction boundaries, disclosure rules, failure paths",
    ],
  ],
  adapter: [
    [
      "packages/identity/infrastructure/persistence/prisma-user-repository.ts",
      "mapper + repository",
    ],
    [
      "packages/identity/infrastructure/testing/contracts/",
      "the contract suite every adapter must pass",
    ],
  ],
  infrastructure: [
    [
      "packages/credentials/infrastructure/argon2-password-hasher.ts",
      "wrapping a third-party library behind a port",
    ],
    [
      "packages/stellar-anchor/infrastructure/stellar/stellar-hash-anchor.ts",
      "an external-network adapter",
    ],
  ],
  http: [
    ["apps/api/src/routes/auth.ts", "schema validation, error mapping, no business logic"],
    ["apps/api/src/composition-root.ts", "where concrete implementations get wired"],
  ],
  tests: [
    ["tests/integration/auth-login-route.spec.ts", "real HTTP against a real database"],
    [
      "packages/credentials/application/use-cases/password-reset.spec.ts",
      "use case against in-memory fakes",
    ],
  ],
  ops: [[".github/workflows/ci.yml", "the existing pipeline and its comments"]],
  docs: [["docs/security/authentication-flows.md", "depth and tone expected of a docs change"]],
  general: [["packages/identity/", "the most complete package — follow its structure"]],
};

/** Layer-specific guidance that is genuinely different per layer. */
const LAYER_NOTES = {
  "domain-entity":
    "This is domain code, so it must not import anything from `infrastructure/`, Prisma, Fastify, or any library that talks to the outside world. If you find yourself needing one, the thing you actually need is a port.",
  "domain-value-object":
    "Value objects validate on construction and are immutable afterwards. Use a `Result` return rather than throwing — invalid input is an expected outcome here, not an exceptional one.",
  port: "A port is an interface plus the prose that says what implementations must guarantee. Write the contract comments as carefully as the signatures; they are what makes two adapters actually interchangeable.",
  "use-case":
    "Use cases orchestrate and do not contain business rules — those live in the domain. Keep expensive work (hashing, network calls) outside transaction boundaries, and return `Result` rather than throwing for expected failures.",
  adapter:
    "Adapters are the only place Prisma types may appear. Every repository adapter must pass the shared contract suite, which is what keeps the in-memory fake and the real database honest about behaving identically.",
  infrastructure:
    "Wrap the third-party library completely. Nothing above this layer should be able to tell which library you chose, which is what makes replacing it later a one-file change.",
  http: "Route handlers translate HTTP to a use case and back. No business logic, no repository access, no Prisma. Validate shape with JSON Schema; let the domain enforce rules.",
  tests:
    "Prefer testing behaviour over implementation. Database-backed tests skip themselves when no Postgres is reachable, so `pnpm test` still passes on a fresh clone without Docker.",
  ops: "Changes here affect every contributor. Explain the why in comments — the existing workflow files are written that way deliberately.",
  docs: "Documentation in this repo explains reasoning, not just mechanics. A paragraph on why a decision was made is worth more than three describing what the code does.",
  general:
    "Follow the structure of `packages/identity`, which is the most complete example in the repository.",
};

/**
 * Drips Wave complexity levels. Each maps to the points a contributor earns when the pull request
 * that closes the issue is merged, so the level has to match the real scope of the work: inflated
 * levels reward easy work, underpriced ones drive careful contributors away. The roadmap's own
 * estimates (XS to XL) map onto the three levels below.
 */
export const WAVE_COMPLEXITY = {
  trivial: {
    label: "Trivial",
    points: 100,
    hint: "A small, clearly bounded change with obvious acceptance criteria.",
  },
  medium: {
    label: "Medium",
    points: 150,
    hint: "A standard feature or piece of logic touching several parts of the codebase.",
  },
  high: {
    label: "High",
    points: 200,
    hint: "Complex engineering, such as an integration or an architectural change. Post your plan on the issue before writing much code.",
  },
};

const ROADMAP_TO_WAVE = { XS: "trivial", S: "trivial", M: "medium", L: "high", XL: "high" };

/** The Wave complexity level for a roadmap estimate; unknown estimates count as medium. */
export function waveComplexityOf(roadmapComplexity) {
  return ROADMAP_TO_WAVE[roadmapComplexity] ?? "medium";
}

/** The GitHub label carrying a Wave complexity level. */
export function complexityLabel(level) {
  return `complexity: ${level}`;
}

/** Splits a prose acceptance-criteria field into checklist items. */
function toChecklist(prose) {
  if (!prose) return [];
  return prose
    .split(/;\s*|\.\s+(?=[A-Z`])/)
    .map((part) => part.trim().replace(/\.$/, ""))
    .filter((part) => part.length > 3)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1));
}

/** Splits a comma-separated backtick-quoted file list into individual paths. */
function toFileList(prose) {
  if (!prose) return [];
  const quoted = [...prose.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  return quoted.length > 0 ? quoted : [prose];
}

/** Conventional Commits type for the kind of work, so the example message passes commitlint. */
function commitTypeOf(layer) {
  return { docs: "docs", ops: "ci", tests: "test" }[layer] ?? "feat";
}

/** A short kebab-case slug for branch names. */
function slugOf(title) {
  return title
    .replace(/`/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .split("-")
    .slice(0, 6)
    .join("-");
}

/** An example commit header that satisfies commitlint (lower-case subject, 100 characters max). */
function exampleCommit(issue, layer, pkg) {
  const type = commitTypeOf(layer);
  const scope = pkg ? `(${pkg})` : "";
  const subject = issue.title.replace(/`/g, "").replace(/\s+/g, " ").trim();
  const lowered = subject.charAt(0).toLowerCase() + subject.slice(1);
  const header = `${type}${scope}: add ${lowered}`;
  return header.length <= 100 ? header : `${header.slice(0, 97).trimEnd()}...`;
}

/**
 * Renders one issue body.
 *
 * `issueNumbers` maps roadmap ids to GitHub issue numbers, so dependencies become clickable links.
 * `selfNumber` is this issue's own number when it is already known (when an existing issue is
 * re-rendered), so the "Closes #N" line a pull request must contain can be given exactly.
 * `levelOverride` is the complexity level a maintainer set on the issue's label; when given, it
 * wins over the roadmap estimate, so the body always agrees with the label.
 */
export function renderIssueBody(
  issue,
  phase,
  issueNumbers = {},
  selfNumber = undefined,
  levelOverride = undefined,
) {
  const layer = layerOf(issue.filesAffected);
  const pkg = packageOf(issue.filesAffected);
  const level = WAVE_COMPLEXITY[levelOverride] ? levelOverride : waveComplexityOf(issue.complexity);
  const complexity = WAVE_COMPLEXITY[level];
  const exemplars = EXEMPLARS[layer] ?? EXEMPLARS.general;
  const checklist = toChecklist(issue.acceptanceCriteria);
  const files = toFileList(issue.filesAffected);
  const closes = selfNumber ? `Closes #${selfNumber}` : "Closes #<this issue's number>";
  const branch = `${commitTypeOf(layer)}/${issue.id.toLowerCase()}-${slugOf(issue.title)}`;

  const deps = issue.dependencies.map((id) => {
    const number = issueNumbers[id];
    return number ? `#${number} (roadmap ${id})` : `roadmap issue ${id}`;
  });

  const out = [];

  out.push(`## Description\n\n${issue.description}\n`);
  if (issue.objective) out.push(`**Why it matters:** ${issue.objective}\n`);
  out.push(
    `**Complexity:** ${complexity.label} (${complexity.points} points). ${complexity.hint}\n`,
  );

  out.push(`## Requirements and context\n`);
  out.push(
    `This is roadmap issue \`${issue.id}\` in **Phase ${phase.number}: ${phase.title}** ([specification](../blob/main/${phase.file})).${phase.context ? ` ${phase.context}` : ""}\n`,
  );
  out.push(
    deps.length > 0
      ? `**Depends on:** ${deps.join(", ")}. If any of these are still open, ask on this issue before starting: you may be able to build against the interface alone, or it may be worth waiting.\n`
      : `**Depends on:** nothing. This can be picked up immediately.\n`,
  );
  out.push(
    `### Acceptance criteria\n\n${
      checklist.length > 0
        ? checklist.map((item) => `- [ ] ${item}`).join("\n")
        : `- [ ] ${issue.acceptanceCriteria}`
    }\n`,
  );
  out.push(`### Constraints\n\n${LAYER_NOTES[layer]}\n`);
  out.push(
    `### Read these first\n\nThey solve the same shape of problem and set the conventions your change should follow:\n\n${exemplars
      .map(([path, why]) => `- [\`${path}\`](../blob/main/${path}): ${why}`)
      .join("\n")}\n`,
  );

  out.push(
    `## Suggested execution\n\nFork the repository, then:\n\n\`\`\`bash\ngit clone https://github.com/<your-username>/verixa.git\ncd verixa\ngit checkout -b ${branch}\npnpm install          # also generates the Prisma client\ndocker compose up -d postgres redis   # only needed for database-backed tests\n\`\`\`\n`,
  );

  out.push(
    `## Implement changes\n\n${files.map((f) => `- \`${f}\``).join("\n")}\n\nThese paths are a guide, not a constraint. If the work belongs somewhere else, say so on this issue first.\n\nOut of scope for this pull request: refactors of unrelated code, reformatting files you did not otherwise change, dependency upgrades the issue does not need, and work belonging to other roadmap issues. Open a separate issue for anything worth fixing along the way.\n`,
  );

  const docs =
    issue.documentationRequired && !/^none$/i.test(issue.documentationRequired)
      ? `- Documentation: ${issue.documentationRequired} Explain *why*, not only *what*: if you made a judgement call, write down the alternative you rejected and the reason.\n`
      : "";
  out.push(
    `## Test and commit\n\n- Tests: ${issue.testsRequired} New behaviour needs tests that fail without the change; tests that only assert the code exists are sent back.\n${docs}- Run before pushing: \`pnpm lint && pnpm typecheck && pnpm test && pnpm format:check\`\n- In the pull request, include the test output for the new tests, and for HTTP changes a request/response example (curl output or a screenshot).\n\n**Example commit message**\n\n\`\`\`\n${exampleCommit(issue, layer, pkg)}\n\`\`\`\n\nCommits must follow [Conventional Commits](../blob/main/docs/guides/conventional-commits.md); CI enforces it.\n`,
  );

  out.push(
    `## Guidelines\n\n- **Assignment required before starting.** Comment on this issue to ask for it and wait to be assigned, so two people do not build the same thing. Pull requests from someone who is not assigned fail the Wave check.\n- **The pull request description must include \`${closes}\`.**\n- One issue per pull request, scoped to the acceptance criteria above.\n- **How it is reviewed:** every acceptance criterion is met, all required checks pass (including the Malware scan), new behaviour has tests that fail without it, docs are updated where this issue asks, and nothing outside the issue's scope is changed.\n- Questions on the issue are welcome and are not a sign you should not be working on it. See [CONTRIBUTING.md](../blob/main/CONTRIBUTING.md) for the full workflow.\n`,
  );

  if (issue.educationalNotes) {
    out.push(
      `## Why this is interesting\n\n${issue.educationalNotes}\n\nVerixa doubles as a teaching codebase, so this context is part of the deliverable. If you learn something while implementing it that is not written down here, add it.\n`,
    );
  }

  out.push(`---\n\n**Deliverable:** ${issue.deliverables}\n\n${roadmapMarker(issue.id)}\n`);

  return out.join("\n");
}

/**
 * The issue title as it appears on GitHub: the roadmap title alone. GitHub numbers issues itself,
 * and the roadmap id travels in the body's hidden marker instead.
 */
export function renderIssueTitle(issue) {
  return issue.title.replace(/`/g, "");
}

/** Labels for an issue, derived from its phase, layer and complexity. */
export function labelsFor(issue) {
  const layer = layerOf(issue.filesAffected);
  const labels = [`phase-${issue.phase}`, complexityLabel(waveComplexityOf(issue.complexity))];

  const layerLabel = {
    "domain-entity": "domain",
    "domain-value-object": "domain",
    port: "use-case",
    "use-case": "use-case",
    adapter: "infrastructure",
    infrastructure: "infrastructure",
    http: "api",
    tests: "testing",
    ops: "ops",
    docs: "docs",
  }[layer];
  if (layerLabel) labels.push(layerLabel);

  if (
    /security|password|token|auth|crypto|rate.?limit|abuse/i.test(
      `${issue.title} ${issue.description}`,
    )
  ) {
    labels.push("security");
  }
  if (["XS", "S"].includes(issue.complexity) && issue.dependencies.length <= 1)
    labels.push("good first issue");
  if (/stellar|anchor|ledger|on-chain/i.test(`${issue.title} ${issue.description}`))
    labels.push("stellar");

  return [...new Set(labels)];
}

export { layerOf, packageOf };
