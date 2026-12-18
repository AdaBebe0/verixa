import type { ComplianceContext } from "./data-classification.js";

/**
 * One stored row returned by a `DataSubjectResolver`. `values` uses the Prisma
 * field names so the classification registry can decide which fields are
 * personal data and which must stay out of an export.
 */
export interface DataSubjectRecord {
  readonly model: string;
  readonly values: Readonly<Record<string, unknown>>;
}

/** Records resolved for one subject within a single bounded context. */
export interface DataSubjectContextRecords {
  readonly context: ComplianceContext;
  readonly records: readonly DataSubjectRecord[];
}

/**
 * Read-only snapshot of everything a resolver found for one data subject.
 * Building a manifest must never mutate the source records.
 */
export interface DataSubjectManifest {
  readonly subjectId: string;
  readonly contexts: readonly DataSubjectContextRecords[];
}
