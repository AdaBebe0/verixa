/**
 * Sensitivity assigned to a field that can appear in a data-subject manifest.
 *
 * Kept as a closed union so context adapters, export filters, and erasure
 * policies agree on one vocabulary. The field-by-field taxonomy for each
 * Prisma model is owned by the classification registry (roadmap Issue 461);
 * this package consumes the tag shape rather than re-declaring the schema.
 */
export const DATA_CLASSIFICATIONS = ["public", "internal", "sensitive", "restricted"] as const;

export type DataClassification = (typeof DATA_CLASSIFICATIONS)[number];

/** One classified field exposed by a context-owned model. */
export interface ClassifiedField {
  readonly name: string;
  readonly classification: DataClassification;
}

/** Runtime guard used when adapters register models at startup. */
export function isDataClassification(value: unknown): value is DataClassification {
  return DATA_CLASSIFICATIONS.some((classification) => classification === value);
}
