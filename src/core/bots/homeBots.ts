import { join } from "node:path";
import type { FmEvent } from "@shared/events";
import type { EffectivePolicy } from "@shared/managedPolicy";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { Scheduler } from "../orchestrator/scheduler";
import type { PersonalExtensions } from "../personal/personalExtensions";
import type { Runbooks } from "../runbooks/runbooks";
import type { TaskService } from "../tasks/taskService";
import { BotStore } from "./botStore";
import { Bots } from "./bots";
import { type WebhookComputers, Webhooks } from "./webhooks";

/**
 * Home wiring for Bots (docs/bots.md): the one store in the app's folder,
 * the service over it, bound to the crew (its chats and runs), to the
 * Scheduler (rules whose runs go to a bot) and to the personal workspace
 * (its memory folders). The caller starts the retry timer (`Bots.start`)
 * with the home's boot work, which an update trial holds, since a delivery
 * or a retired chat writes saved records.
 */
export function startHomeBots({
  port,
  userData,
  now,
  broadcastEvent,
  computers,
  homeName,
  tasks,
  supervisor,
  scheduler,
  personal,
  runbooks,
  policyOf,
}: {
  port?: () => WebhookComputers;
  userData: string;
  now: () => number;
  broadcastEvent: (event: FmEvent) => void;
  computers: { list(): readonly { id: string; name: string }[] };
  homeName: () => string;
  tasks: Pick<TaskService, "get" | "capture">;
  supervisor: Pick<
    CrewSupervisor,
    "intake" | "steer" | "settling" | "cards" | "bindBots" | "watch" | "waits"
  >;
  scheduler: Pick<Scheduler, "rules" | "bindBots" | "create" | "cancel" | "update" | "placed">;
  personal: Pick<PersonalExtensions, "workspaceDir" | "saveFiles">;
  runbooks: Pick<Runbooks, "crewSkillsOf">;
  /** A computer's policy, by device id, or the home's for null (`policyOnComputer`). */
  policyOf: (deviceId: string | null) => Pick<EffectivePolicy, "disablePersonalResources">;
}): Bots {
  const device = (computer: string) => (computer === RUNS_ON_THIS_MAC ? null : computer);
  const store = new BotStore(join(userData, "bots"));
  const bots = new Bots({
    store,
    ...(port
      ? { webhooks: new Webhooks(store, scheduler, (computer) => port().at(device(computer))) }
      : {}),
    now,
    broadcastEvent,
    computers: () => [{ id: RUNS_ON_THIS_MAC, name: homeName() }, ...computers.list()],
    tasks,
    // A run has no lead task, so plan() saves no origin of its own. It is
    // saved before the sweep can start the run and mint its brief, which
    // reads it for the rule's notes; a run is filed inside the Scheduler's
    // write, so no atomic of the plan's own can hold it.
    plan: (input) => {
      const record = supervisor.intake.plan(input, undefined, true);
      if (input.origin) tasks.capture.saveOrigin(record.id, input.origin, true);
      supervisor.intake.announcePlanned([record]);
      void supervisor.watch.sweepGates(now());
      return tasks.get(record.id) ?? record;
    },
    tellAsCaptain: (taskId, text) => supervisor.steer.steerFromCrewmateTab(taskId, text),
    tellAsFirstmate: (taskId, text) =>
      supervisor.steer.steerInternal(taskId, text, {
        actor: "firstmate",
        via: "tool",
        decision: null,
        cardId: null,
      }),
    close: (taskId, why) =>
      supervisor.settling.closing.closeTask(
        taskId,
        why === "answered"
          ? {
              status: "done",
              reason: "answered",
              actor: "host",
              // i18n-exempt: the record's closing line, in the words the crew's closes use
              text: "answered - its report posted to its bot's chat",
            }
          : {
              status: "done",
              reason: "finished",
              actor: "host",
              // i18n-exempt: the record's closing line, in the words the crew's closes use
              text: "finished - its bot's settings changed, so its next words start a new chat",
            },
      ),
    // As the crew's session stages them (`CrewSessions`): a task with no
    // project, with the person's own runbooks unless the computer's policy
    // turns them off there.
    runbookSkills: (runbook, computer) =>
      runbooks.crewSkillsOf(runbook, {
        personal: !policyOf(device(computer)).disablePersonalResources,
      }),
    witnesses: (taskId) => supervisor.waits.witnesses(taskId, now()),
    openCards: (taskId) => supervisor.cards.openCardsFor(taskId),
    rules: () => scheduler.rules(),
    memory: {
      dir: () => personal.workspaceDir,
      save: (files, message, under) => personal.saveFiles(files, message, under),
    },
  });
  supervisor.bindBots(bots);
  scheduler.bindBots(bots);
  return bots;
}
