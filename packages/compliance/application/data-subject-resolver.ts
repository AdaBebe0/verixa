import { DomainError, ValidationError } from "@verixa/shared-kernel";

import type {
  DataSubjectContextManifest,
  DataSubjectManifest,
  DataSubjectModelManifest,
  DataSubjectRecord,
} from "../domain/data-subject-manifest.js";

import type {
  ClassifiedModelRegistry,
  ClassifiedModelSource,
} from "./ports/classified-model-source.js";

/**
 * Raised when a registered context cannot supply its part of the manifest.
 *
 * The error names the failing context and model so operators can repair the
 * adapter without a partially successful export or erasure being mistaken for
 * a complete one.
 */
export class DataSubjectResolutionError extends DomainError {
  readonly code = "DATA_SUBJECT_RESOLUTION_FAILED";
  readonly httpStatusHint = 503;

  constructor(
    readonly context: string,
    readonly model: string,
    cause: unknown,
  ) {
    super(
      `Could not resolve subject data from "${context}.${model}". No partial manifest was returned.`,
      { cause },
    );
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function freezeRecord(record: DataSubjectRecord): DataSubjectRecord {
  return Object.freeze({
    id: record.id,
    fields: Object.freeze({ ...record.fields }),
  });
}

function groupByContext(
  sources: readonly ClassifiedModelSource[],
): ReadonlyMap<string, readonly ClassifiedModelSource[]> {
  const grouped = new Map<string, ClassifiedModelSource[]>();
  const ordered = [...sources].sort(
    (left, right) =>
      compareText(left.context, right.context) || compareText(left.model, right.model),
  );

  for (const source of ordered) {
    const existing = grouped.get(source.context);
    if (existing === undefined) {
      grouped.set(source.context, [source]);
    } else {
      existing.push(source);
    }
  }

  return grouped;
}

/**
 * Resolves every classified row belonging to one data subject.
 *
 * The resolver has no compile-time knowledge of any bounded context. It reads
 * the registry's current list, groups the models by context, and invokes each
 * source's read-only method. Reads are sequential in a deterministic order so
 * one manifest cannot fan out an unbounded number of database connections and
 * a failure can be attributed to one context and model.
 *
 * A failed source fails the whole resolution. Returning a partial manifest
 * would let downstream export or erasure report success while silently
 * omitting a context's rows.
 */
export class DataSubjectResolver {
  constructor(private readonly registry: ClassifiedModelRegistry) {}

  async resolve(subjectId: string): Promise<DataSubjectManifest> {
    if (subjectId.trim().length === 0) {
      throw new ValidationError("A subject id is required to resolve subject data.", {
        subjectId: ["required"],
      });
    }

    const contexts: DataSubjectContextManifest[] = [];
    for (const [context, sources] of groupByContext(this.registry.list())) {
      const models: DataSubjectModelManifest[] = [];

      for (const source of sources) {
        let records: readonly DataSubjectRecord[];
        try {
          records = await source.readBySubjectId(subjectId);
        } catch (cause) {
          throw new DataSubjectResolutionError(context, source.model, cause);
        }

        models.push(
          Object.freeze({
            model: source.model,
            fields: Object.freeze(source.fields.map((field) => Object.freeze({ ...field }))),
            records: Object.freeze(records.map(freezeRecord)),
          }),
        );
      }

      contexts.push(Object.freeze({ context, models: Object.freeze(models) }));
    }

    return Object.freeze({ subjectId, contexts: Object.freeze(contexts) });
  }
}
