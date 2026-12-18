import type { Result } from "@verixa/shared-kernel";

import type { DataSubjectManifest } from "../../domain/data-subject.js";
import type { DataSubjectNotFoundError } from "../../domain/errors/data-subject-not-found-error.js";

/**
 * Read-only traversal port implemented by the cross-context data subject
 * resolver. Keeping this as a port lets the export use case be built and tested
 * before the concrete database traversal lands.
 */
export interface DataSubjectResolver {
  resolve(subjectId: string): Promise<Result<DataSubjectManifest, DataSubjectNotFoundError>>;
}
