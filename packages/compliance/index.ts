// Curated public surface of @verixa/compliance. Consumers import from the
// package root rather than reaching into domain or infrastructure modules.

export {
  COMPLIANCE_CONTEXTS,
  DATA_CLASSIFICATIONS,
  SUBJECT_SCOPES,
  isDataClassification,
} from "./domain/data-classification.js";
export type {
  ClassificationLookup,
  ComplianceContext,
  DataClassification,
  FieldClassification,
  SubjectScope,
} from "./domain/data-classification.js";
export type {
  DataSubjectContextRecords,
  DataSubjectManifest,
  DataSubjectRecord,
} from "./domain/data-subject.js";
export { DataSubjectNotFoundError } from "./domain/errors/data-subject-not-found-error.js";
export {
  USER_DATA_EXPORT_SCHEMA,
  USER_DATA_EXPORT_SCHEMA_VERSION,
  buildUserDataExport,
  serializeUserDataExport,
} from "./domain/user-data-export.js";
export type {
  BuildUserDataExportInput,
  ExportFieldReference,
  UserDataExport,
  UserDataExportContext,
  UserDataExportModel,
} from "./domain/user-data-export.js";

export type { DataSubjectResolver } from "./application/ports/data-subject-resolver.js";
export { ExportUserData } from "./application/use-cases/export-user-data.js";
export type {
  ExportUserDataCommand,
  ExportUserDataError,
} from "./application/use-cases/export-user-data.js";

export {
  ClassificationRegistry,
  ClassificationRegistryError,
  assertClassificationRegistryComplete,
  classificationRegistry,
  collectPrismaScalarFields,
  createDefaultClassificationRegistry,
} from "./infrastructure/classification-registry.js";
