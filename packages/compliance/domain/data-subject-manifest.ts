import type { ClassifiedField } from "./data-classification.js";

/** One row returned by a context's subject-scoped reader. */
export interface DataSubjectRecord {
  readonly id: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

/** Every row the subject has in one classified model. */
export interface DataSubjectModelManifest {
  readonly model: string;
  readonly fields: readonly ClassifiedField[];
  readonly records: readonly DataSubjectRecord[];
}

/** All classified models one bounded context contributes to the manifest. */
export interface DataSubjectContextManifest {
  readonly context: string;
  readonly models: readonly DataSubjectModelManifest[];
}

/**
 * Complete, read-only snapshot of one person's records across every registered
 * context.
 *
 * Contexts and models are ordered by name so successive runs over the same
 * data have the same shape. Records keep the ordering supplied by their source
 * adapter, which is meaningful for append-only histories such as audit rows.
 */
export interface DataSubjectManifest {
  readonly subjectId: string;
  readonly contexts: readonly DataSubjectContextManifest[];
}
