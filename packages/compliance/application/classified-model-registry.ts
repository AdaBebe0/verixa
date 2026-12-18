import { ConflictError, ValidationError } from "@verixa/shared-kernel";

import { isDataClassification } from "../domain/data-classification.js";

import type {
  ClassifiedModelRegistry,
  ClassifiedModelSource,
} from "./ports/classified-model-source.js";

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function validateSource(source: ClassifiedModelSource): void {
  if (source.context.trim().length === 0) {
    throw new ValidationError("A classified model source requires a non-empty context.", {
      context: ["required"],
    });
  }
  if (source.model.trim().length === 0) {
    throw new ValidationError("A classified model source requires a non-empty model name.", {
      model: ["required"],
    });
  }
  if (source.fields.length === 0) {
    throw new ValidationError(
      `Classified model "${source.context}.${source.model}" must declare at least one field.`,
      { fields: ["required"] },
    );
  }

  const seenFields = new Set<string>();
  for (const field of source.fields) {
    const name = field.name.trim();
    if (name.length === 0) {
      throw new ValidationError(
        `Classified model "${source.context}.${source.model}" has a field with an empty name.`,
        { fields: ["empty"] },
      );
    }
    if (seenFields.has(name)) {
      throw new ValidationError(
        `Classified model "${source.context}.${source.model}" declares field "${name}" more than once.`,
        { fields: ["duplicate"] },
      );
    }
    if (!isDataClassification(field.classification)) {
      throw new ValidationError(
        `Classified field "${source.context}.${source.model}.${name}" has an unknown classification.`,
        { classification: ["invalid"] },
      );
    }
    seenFields.add(name);
  }
}

/**
 * In-process registry of classified model sources.
 *
 * One registry instance is shared by the composition root and the resolver.
 * Registering a context's models is all that is required for the next
 * manifest to include them; the resolver reads the current list on every call
 * instead of caching a snapshot at construction.
 *
 * Duplicate `context + model` registrations fail instead of replacing each
 * other. A replacement could silently drop records from a manifest that a
 * GDPR export or erasure depends on being complete.
 */
export class InMemoryClassifiedModelRegistry implements ClassifiedModelRegistry {
  private readonly sourcesByKey = new Map<string, ClassifiedModelSource>();

  register(source: ClassifiedModelSource): void {
    validateSource(source);

    const key = `${source.context}\u0000${source.model}`;
    if (this.sourcesByKey.has(key)) {
      throw new ConflictError(
        `A classified model source is already registered for "${source.context}.${source.model}".`,
      );
    }
    this.sourcesByKey.set(key, source);
  }

  list(): readonly ClassifiedModelSource[] {
    return Object.freeze(
      [...this.sourcesByKey.values()].sort(
        (left, right) =>
          compareText(left.context, right.context) || compareText(left.model, right.model),
      ),
    );
  }
}
