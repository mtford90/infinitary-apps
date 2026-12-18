import { offeringKey } from "@shared/modelSlots";
import { expect, it, vi } from "vitest";
import { intentOf, type SetupExtras, tick } from "../../../tests/helpers/crewHarness";
import {
  APPROVED,
  approved,
  kept,
  REPAIRED,
  repair,
  repairTurn,
} from "../../../tests/helpers/crewHarnessGit";
import { fakeClockEachTest, setup, toolsOf } from "../../../tests/helpers/firstmateHarness";
import { opus, realRouting, sol } from "../../../tests/helpers/leftModelWorld";
import { KnowledgeService } from "../knowledge/knowledgeService";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeClockEachTest();

// The approved design-work rule covers the work itself, its reviews and automatic repair checks.
const goal = "Redesign the meter's progress bar and labels for small screens";
const ui = {
  id: "design-work",
  text: "Use Claude Opus for UI design, its reviews and repair checks, ahead of general review rules.",
};
const general = { id: "review-cost", text: "Use Codex for reviews." };
const shape = {
  override_model_id: offeringKey(opus),
  direction: `d:${ui.id}`,
  include_reviews: true,
};
function directions(service: KnowledgeService) {
  for (const rule of [ui, general])
    service.directions.change({
      op: "add",
      ...rule,
      scope: "captain",
      reason: "Choose a model for design and review work",
    });
}

function project() {
  const routing = realRouting([opus, sol]);
  let service: KnowledgeService;
  const knowledge: NonNullable<SetupExtras["knowledge"]> = (repos) => {
    service = new KnowledgeService({
      projects: { get: (id) => repos.get(id), list: () => repos.list() },
    });
    directions(service);
    return service;
  };
  return {
    options: { knowledge, realRouter: routing.make, builder: { goal, shape } },
    retire: () =>
      service.directions.change({
        op: "retire",
        id: ui.id,
        reason: "Return to ordinary placement",
      }),
  };
}

it.each([true, false])(
  "places the independent repair on the builder's model only while its direction stands (%s)",
  async (active) => {
    const world = project();
    const h = await kept(world.options);
    try {
      expect(h.sessionSpecs[0]?.model).toEqual(opus);
      if (!active) world.retire();
      await repairTurn(h, async () => {
        h.forge.headSha = REPAIRED;
        await h.declare(repair("unknown"));
      });
      await vi.waitFor(() => expect(h.reviewer.promptCalls).toHaveLength(1));
      expect(h.sessionSpecs.at(-1)?.model).toEqual(active ? opus : sol);
    } finally {
      await h.supervisor.disposeAll();
    }
  },
);

it.each([true, false])(
  "puts a task-specific name ahead of the design rule, but not a general review direction (explicit: %s)",
  async (explicit) => {
    const h = await approved(project().options);
    try {
      vi.mocked(h.workspace.branchHead).mockResolvedValue(APPROVED);
      const review = await h.supervisor.intake.commission({
        title: "Review the meter",
        intent: intentOf("Check the meter design"),
        shape: {
          review_of: h.taskId,
          override_model_id: offeringKey(sol),
          ...(explicit ? {} : { direction: `d:${general.id}` }),
        },
      });
      await tick();
      expect(h.tasks.get(review.taskId)?.shape?.override_model_id).toBe(
        offeringKey(explicit ? sol : opus),
      );
      expect(h.sessionSpecs.at(-1)?.model).toEqual(explicit ? sol : opus);
    } finally {
      await h.supervisor.disposeAll();
    }
  },
);

it("applies a design rule to a filed task without replacing a model named for that task", async () => {
  const h = setup({ crewKnowledge: true });
  if (!h.knowledge) throw new Error("Expected the first mate's directions");
  directions(h.knowledge);
  await h.agent.converse("Use Codex just for the second layout.");
  const tools = toolsOf(h.specs);
  const create = tools.get("create_task");
  const update = tools.get("update_task");
  if (!create || !update) throw new Error("Missing task tools");
  for (const title of ["First layout", "Second layout"])
    await create.execute(title, { title, goal, user_words: goal });
  await update.execute("name", { task: "SCR-2", override_model_id: offeringKey(sol) });
  for (const task of ["SCR-1", "SCR-2"]) await update.execute(task, { task, ...shape });
  expect(h.tasks.byKey("SCR-1")?.shape?.model_direction).toMatchObject({
    model: offeringKey(opus),
    includeReviews: true,
  });
  expect(h.tasks.byKey("SCR-2")?.shape?.override_model_id).toBe(offeringKey(sol));
});
