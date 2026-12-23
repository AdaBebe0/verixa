# Architecture Decision Records

An ADR records one decision, the constraints behind it and the options that lost. Read the relevant record before reopening a settled question.

## Index

| ADR                                       | Decision                                                                  | Status   |
| ----------------------------------------- | ------------------------------------------------------------------------- | -------- |
| [0000](./0000-adr-process.md)             | Record non-trivial architectural decisions as immutable, numbered ADRs.   | Accepted |
| [0001](./0001-monorepo-and-stack.md)      | pnpm monorepo, strict TypeScript, Fastify, PostgreSQL via Prisma, Vitest. | Accepted |
| [0002](./0002-multi-tenancy-model.md)     | Isolate tenants with a row-level `organizationId` and Postgres RLS.       | Accepted |
| [0003](./0003-stellar-audit-anchoring.md) | Anchor audit-log hashes on Stellar to give external tamper evidence.      | Accepted |
| [0012](./0012-api-versioning.md)          | Version the REST API by URI path, with deprecation and sunset headers.    | Accepted |

No ADR has been superseded yet. Add your record to this table in the same pull request that adds the file; a record missing from the index is easy to miss.

## When to write one

Write an ADR when reversing the decision later would be expensive, or when a reasonable person could have chosen differently: a dependency that shapes how code is written, a cross-cutting pattern, a layering rule, or a choice between protocols or data stores. Naming and file layout inside an already-decided pattern do not need one. [ADR-0000](./0000-adr-process.md) is the authority on this.

## How to write one

1. Copy [`template.md`](./template.md) to `NNNN-short-title.md`. Use one more than the highest existing number. Gaps are left as they are, and numbers are never reused.
2. Fill in every required section:
   - **Context**: the problem and constraints that forced a decision.
   - **Decision**: what was chosen, stated plainly.
   - **Consequences**: what gets easier, what gets harder and what is now ruled out.
   - **Alternatives considered**: each option and the specific reason it was rejected.
3. Set the status to `Proposed`, and change it to `Accepted` when the pull request is agreed.
4. Add the row to the index above.

Write it when you make the decision. Reasoning reconstructed later tends to justify what was built rather than record what was weighed.

### Changing a decision

Accepted records are not rewritten. Write a new ADR stating `Supersedes ADR-NNNN`, and edit only the old record's status to `Superseded by ADR-MMMM`, here and in its file. Keeping the old reasoning shows why the answer changed.

## Backlog

Undecided questions are listed under [Open Questions in the architecture document](../../planning/ARCHITECTURE.md#8-open-questions-tracked-as-adrs-once-decided). That section is the ADR backlog: when you settle one, write the ADR and mark the question decided there. A separate backlog file was rejected because two lists would drift apart.
