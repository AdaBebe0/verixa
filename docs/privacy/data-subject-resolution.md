# Data Subject Resolution

How Verixa finds every classified row belonging to one person without letting
the compliance context reach into other contexts' tables or repositories.
Issue #417, roadmap issue 462.

## Why a shared traversal primitive

A GDPR access request and a right-to-erasure request ask the same first
question: **what records does this person have, and where do they live?** If
export and erasure each walk the contexts independently, they drift. A model
added to sessions or verification gets included in one path and forgotten in
the other, and nobody notices until a regulator or a data subject does.

`DataSubjectResolver` answers that question once. It returns a complete,
typed manifest that later use cases can read, filter by classification, export,
or erase.

## The boundary problem

The obvious implementation is for `packages/compliance` to import every
context's repository and query its tables directly. That breaks the bounded
context boundary the rest of the repository enforces: compliance would need to
know credentials' hashing columns, sessions' refresh-token rotation fields, and
governance's case history shape, and every schema change would become a
compliance change.

The implementation takes the opposite approach. Each context owns a
`ClassifiedModelSource` and registers it in a shared
`InMemoryClassifiedModelRegistry` at composition time. The resolver knows only
the registry port, so adding a context needs no resolver change at all.

```text
identity ───────┐
credentials ────┤
sessions ───────┤   register()   ┌───────────────────────────┐
verification ───┼──────────────▶ │ ClassifiedModelRegistry   │
governance ─────┤                └─────────────┬─────────────┘
audit ──────────┘                              │ list()
                                               ▼
                                    ┌───────────────────────┐
                                    │ DataSubjectResolver   │
                                    └───────────┬───────────┘
                                                │ readBySubjectId()
                                                ▼
                                    DataSubjectManifest
```

## Registering a classified model

A source declares the context, the model name, the classification of each
field, and a read-only lookup by subject id:

```ts
registry.register({
  context: "credentials",
  model: "Credential",
  fields: [
    { name: "passwordHash", classification: "restricted" },
    { name: "updatedAt", classification: "internal" },
  ],
  readBySubjectId: (subjectId) => credentialReader.readBySubjectId(subjectId),
});
```

`readBySubjectId` must only read. It must not record an audit event, update a
last-accessed timestamp, lazy-create a row, or otherwise change state. The
resolver is deliberately the read-only half of export and erasure; the
initiating use case owns any audit record or mutation.

## The manifest

`resolve(subjectId)` returns one section per registered context and one section
per registered model:

```json
{
  "subjectId": "usr_42",
  "contexts": [
    {
      "context": "identity",
      "models": [
        {
          "model": "User",
          "fields": [{ "name": "email", "classification": "restricted" }],
          "records": [{ "id": "user_42", "fields": { "email": "ada@example.com" } }]
        }
      ]
    }
  ]
}
```

Contexts and models are ordered by name so repeated runs have a stable shape.
Records keep the order returned by their source, which preserves meaningful
ordering for histories such as the audit chain. Contexts and models with no
rows for the subject are still present with an empty `records` array; absence
of records is different from absence of a registered source.

The returned object and its arrays and records are frozen. A caller cannot
accidentally rewrite a manifest before export or erasure consumes it.

## Failure semantics

If any source throws, `DataSubjectResolver` raises
`DataSubjectResolutionError` naming the failing context and model, and no
partial manifest is returned. This is a deliberate fail-closed choice: an
export that silently omits sessions or audit metadata looks successful but is
not complete, and an erasure that misses one context leaves personal data
behind while reporting completion.

The error carries the original failure as `cause` so the caller can log it
without parsing a message string.

## Why reads are sequential

The resolver reads contexts one model at a time in sorted order rather than
firing every query concurrently. A subject may have rows in six or more
contexts; an `access` request is rare, but firing all of those queries at once
on every request would create a burst against the database while doing nothing
for the person's perceived latency. Sequential reads keep the load predictable
and make the failing context unambiguous. If a measured need for concurrency
appears later, it can be added as an explicit bounded option instead of an
implicit fan-out.

## Rejected alternatives

- **Compliance imports every context's repository.** It avoids a registry, but
  makes compliance depend on every schema and lets a context change break a
  legally significant workflow without anyone reviewing that path.
- **Table introspection from Prisma metadata.** It finds columns, but it cannot
  know which context owns invariants, joins, or soft-delete rules, and it turns
  every database migration into an implicit compliance change.
- **Returning a partial manifest when a reader fails.** It gives callers
  something to inspect, but both export and erasure treat the manifest as the
  completeness proof. A partial answer is worse than an honest error.
- **Overwriting a duplicate registration.** Startup wiring is deterministic,
  so a duplicate `context + model` is almost certainly a bug. Replacing one
  source with another could silently remove records from every future
  manifest.

## Verification

The tests in
[`packages/compliance/application/data-subject-resolver.spec.ts`](../../packages/compliance/application/data-subject-resolver.spec.ts)
seed rows for one subject across identity, credentials, sessions,
verification, governance, and audit sources; assert that another subject's
rows are not included; register a new context after constructing the resolver;
check that empty models remain visible; check the frozen snapshot; and prove
that a failing reader produces a named error rather than a partial manifest.
The registry validation rules are covered in
[`packages/compliance/application/classified-model-registry.spec.ts`](../../packages/compliance/application/classified-model-registry.spec.ts).
The Postgres-backed integration suite in
[`tests/integration/data-subject-resolution.spec.ts`](../../tests/integration/data-subject-resolution.spec.ts)
seeds real identity, membership, credential, session, refresh-token,
verification, governance, and audit rows for one subject, resolves the
manifest through context-owned readers, and asserts that another subject's
rows never appear and that resolving leaves row counts unchanged.

This issue supplies the resolver seam. The field-level taxonomy and Prisma
completeness check belong to roadmap issue 461; export and erasure consume the
manifest in roadmap issues 463 and 466.
