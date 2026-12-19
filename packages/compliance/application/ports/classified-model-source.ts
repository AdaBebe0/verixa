import type { ClassifiedField } from "../../domain/data-classification.js";
import type { DataSubjectRecord } from "../../domain/data-subject-manifest.js";

/**
 * One classified model's read-only slice of a cross-context subject manifest.
 *
 * The bounded context that owns the model registers the source. The compliance
 * package never imports that context's repositories or tables; the source is
 * the seam that keeps traversal possible without breaking context ownership.
 *
 * `readBySubjectId` must not mutate data. Manifest generation is a read
 * primitive shared by export and erasure; side effects belong to the use case
 * that initiates the export or erasure, never to resolution.
 */
export interface ClassifiedModelSource {
  readonly context: string;
  readonly model: string;
  readonly fields: readonly ClassifiedField[];
  readBySubjectId(subjectId: string): Promise<readonly DataSubjectRecord[]>;
}

/** Read-only view of the classified models registered for subject traversal. */
export interface ClassifiedModelRegistry {
  list(): readonly ClassifiedModelSource[];
}
