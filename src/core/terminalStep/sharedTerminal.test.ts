import { newRequiredActionsSchema } from "@shared/requiredActions";
import { expect, it } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();

// SCR-940 part 2: the sign-in on a merged build belongs in a shared terminal,
// never the local opener, and the release must still wait for its result.
it.each(["this-mac", "build-box"])(
  "hands a ready terminal step to one operation on %s",
  (computer) => {
    const { tasks, supervisor, cardStore } = setup(fakeCrewmate());
    const source = seedTask(tasks, {
      id: "store-build",
      title: "Prepare the store build",
      status: "completed",
    });
    const prerequisite = seedTask(tasks, {
      id: "publish",
      title: "Publish the build profile",
      status: "completed",
    });
    const terminal = {
      command: "eas build --platform ios",
      folder: "/work/app",
      version: "a793b2fa7828c5f5f4e9f90415679d6da85e039a",
      on: [computer],
    };
    const actions = newRequiredActionsSchema.parse([
      {
        id: "sign-in",
        sharedId: "apple-code",
        target: "the iOS build",
        title: "Sign in to start the iOS build",
        consequence: "The build waits for sign-in.",
        whyOnlyYou: "Your Apple account needs a verification code.",
        instructions: ["Enter the verification code in the build session."],
        criterion: "The signed build completes.",
        prerequisites: [prerequisite.id],
        completion: { kind: "terminal", session: true },
        terminal,
      },
    ]);
    tasks.delivery.declareRequiredActions(source.id, {
      cardId: "card-build",
      offerId: "offer-build",
      actions,
    });
    expect(tasks.listOpen()).toHaveLength(0);
    tasks.close(source.id, { status: "done", reason: "merged", actor: "host" });
    const step = tasks.listOpen().find((row) => row.delivery?.captainAction);
    if (!step) throw new Error("Merge did not file the sign-in");
    expect(() =>
      tasks.delivery.validateRequiredActions(
        prerequisite.id,
        actions.map((action) => ({
          ...action,
          prerequisites: [],
          completion: { kind: "terminal" },
        })),
      ),
    ).toThrow("same target and completion mode");
    const release = seedTask(tasks, {
      id: "release",
      title: "Submit the build",
      status: "queued",
      startPolicy: "on-request",
      blockedBy: [step.id],
    });
    supervisor.cards.presentRequiredAction(step.id);
    expect(tasks.graph.blockers(release.id).map((row) => row.id)).toEqual([step.id]);
    tasks.close(prerequisite.id, { status: "done", reason: "merged", actor: "host" });
    supervisor.cards.presentRequiredAction(step.id);
    tasks.delivery.activateRequiredActions(source.id);
    supervisor.cards.presentRequiredAction(step.id);
    expect(cardStore.listOpen()).toEqual([]);
    const workers = tasks.listOpen().filter((row) => row.id !== release.id);
    expect(workers).toMatchObject([
      {
        kind: "work",
        startPolicy: "when-ready",
        shape: { runs_on_ask: computer, deliverable: "operation" },
      },
    ]);
    expect(tasks.graph.blockers(release.id).map((row) => row.id)).toEqual([workers[0]?.id]);
    for (const value of [
      terminal.command,
      terminal.folder,
      terminal.version,
      actions[0]?.whyOnlyYou,
    ])
      expect(workers[0]?.prompt).toContain(value);
  },
);
