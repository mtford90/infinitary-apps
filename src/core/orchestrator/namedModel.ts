import { namesOffering, offeringKey, parseOfferingKey } from "@shared/modelSlots";
import type { WorkShape } from "@shared/routingPolicy";
import type { KnowledgeService } from "../knowledge/knowledgeService";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskGraphRefusal } from "../tasks/taskGraph";

/**
 * The model a task's user named (`override_model_id`) beside the model that
 * took it (FI3-444). A start never falls back to another model: it waits for
 * a computer that serves the named model (`evaluatePlacement`).
 * The Firstmate still hears which model took a started task, so it never
 * reports the named model on its own word. `took` is the record's dispatched
 * model, `provider/id`, or null when none is recorded. `served` is routing's
 * own answer when it is read: whether `took` is the offering routing
 * resolved the name to and chose (`Router.servedChoice`).
 */
export type NamedModel = { named: string; took: string | null; served?: boolean };

/** The task's newest routing choice, as `Router.servedChoice` reads it. */
type RoutedChoice = { model: { provider: string; id: string }; named: boolean };

/** Read after a start: absent when no model was named or nothing has started. */
export function namedModelOf(
  record: Pick<TaskRecord, "model" | "shape">,
  routed?: RoutedChoice,
): NamedModel | undefined {
  const named = record.shape?.override_model_id?.trim();
  return named ? namedModelFor(named, record.model, routed) : undefined;
}

/** `namedModelOf`, read with the task's routing choice from `router`. */
export function namedModelServed(
  record: Pick<TaskRecord, "id" | "model" | "shape">,
  router?: { servedChoice(taskId: string): RoutedChoice | undefined },
): NamedModel | undefined {
  return namedModelOf(record, router?.servedChoice(record.id));
}

/** The named model beside the one that took the task, with routing's answer when it is read. */
export function namedModelFor(
  named: string,
  took: string | null,
  routed?: RoutedChoice,
): NamedModel {
  return {
    named,
    took,
    ...(routed ? { served: routed.named && offeringKey(routed.model) === took } : {}),
  };
}

/**
 * Whether the model that took it is the one named: routing's answer when it
 * was read, since one name can be a whole key on one provider and an own id
 * on another; otherwise its whole `provider/model` key or its own id.
 */
function servedNamed({ named, took, served }: NamedModel): boolean {
  if (!took) return false;
  return served ?? namesOffering(named, parseOfferingKey(took));
}

/**
 * Whether a start has news about its model: the model that took it is not
 * the one named, or no model is recorded to confirm it. A start on the named
 * model says nothing the first mate's own call did not, so it wakes no one;
 * the crew list carries the model instead (INF-5123).
 */
export function namedModelDiffers(model: NamedModel): boolean {
  return !servedNamed(model);
}

/**
 * The words for it, to follow a start: `on X`, `on X: Y was not available`,
 * or that no model is recorded, so the named one is not confirmed.
 */
export function namedModelWords(model: NamedModel): string {
  if (!model.took) return `with no model recorded, so ${model.named} is not confirmed`;
  return servedNamed(model)
    ? `on ${model.took}`
    : `on ${model.took}: ${model.named} was not available`;
}

/** Only the first mate judges what work a direction covers. Keep the exact revision it applied. */
export function modelDirectionFor(
  knowledge: KnowledgeService | undefined,
  repoId: string | null | undefined,
  model?: string,
  direction?: string,
  includeReviews = false,
): WorkShape["model_direction"] {
  if (!model?.trim() || !direction) {
    if (includeReviews)
      throw new TaskGraphRefusal(
        // i18n-exempt: a tool refusal only the first mate reads
        "include_reviews needs override_model_id and its standing direction id.",
      );
    return undefined;
  }
  const row = knowledge?.directions
    .applying(repoId ?? "")
    .find((each) => `d:${each.id}` === direction && each.authority === "instruction");
  if (!row)
    throw new TaskGraphRefusal(
      // i18n-exempt: a tool refusal only the first mate reads
      "For a model from a standing direction, cite the full d: id of a current captain instruction for this work.",
    );
  return { id: row.id, revision: row.revision, model: model.trim(), includeReviews };
}

/** No private words cross into the review. A revision or retirement sends it back to ordinary placement. */
export function directedReviewModel(
  knowledge: KnowledgeService | undefined,
  builder: Pick<TaskRecord, "shape" | "repoId">,
): string | undefined {
  const bound = builder.shape?.model_direction;
  if (!bound?.includeReviews) return undefined;
  const stands = knowledge?.directions
    .applying(builder.repoId ?? "")
    .some((row) => row.id === bound.id && row.revision === bound.revision);
  return stands ? bound.model : undefined;
}
