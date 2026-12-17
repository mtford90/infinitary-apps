import { join } from "node:path";
import type { Bot } from "@shared/bots";

/**
 * The words a bot's conversations are briefed with (docs/bots.md, "What a
 * bot is told"), served to its crewmate's model and never shown to a
 * person, so they stay English and speak for every bot.
 */

/** The file a report hands back beside its memory files, naming where each one goes (`Bots.takeBack`). */
export const MEMORY_LIST_FILE = "memory.json";

/**
 * Who the bot is, where its rules and memory are, and how its report
 * travels: every conversation's rules. `skills` are the runbook's skills
 * as this conversation is served them, by name.
 */
export function botRules(bot: Bot, workspaceDir: string, skills: readonly string[]): string {
  const folder = join(workspaceDir, bot.memory);
  // i18n-exempt: served to the bot's model in its brief, which stays English
  return [
    `You are ${bot.name}, a bot: a standing agent the captain keeps for this purpose: ${bot.purpose}`,
    `Your rules are the runbook ${bot.runbook}: open its ${skills.length === 1 ? "skill" : "skills"} ${skills.join(", ")} before anything else and follow ${skills.length === 1 ? "it" : "them"}. Where it and these lines differ on what you do, it wins; on how your report and memory travel, these lines win.`,
    `Your memory is the folder ${bot.memory} in the personal workspace, at ${folder} on the computer where the first mate lives. Read what you need of it before you start: in place when you run there, or with infinitary-files-axi ls home:${folder} and get home:<path> from any other computer.`,
    `Never edit the memory folder in place. To change files of it, write each whole new file in your temporary folder, and beside them a file named ${MEMORY_LIST_FILE} saying where each goes, such as [{"path": "reports/today.md", "file": "today.md"}]: path inside the memory folder with / between folders, file the name of the file you hand for it. Name ${MEMORY_LIST_FILE} and every file it lists in your report's files; the app saves each at exactly its path and commits them together, or refuses the report saying what to fix. Only text files inside the folder are saved.`,
    "Your report is your result: the app posts it to your chat, where the captain reads it, and wakes nobody. Put up a card only when the captain must choose or consent. Work for anyone else goes through the first mate: report with needs_firstmate, or file a follow-up, and a change to a project reaches the captain as that work's own merge card. To hand something to another bot, name that bot in needs_firstmate and the first mate passes it on.",
  ].join("\n\n");
}

/** The goal of a bot's standing chat, opened by its first words. */
export function chatGoal(bot: Bot): string {
  // i18n-exempt: served to the bot's model in its brief
  return `Hold ${bot.name}'s chat: answer each message sent to you with a report, and keep the conversation open for the next one.`;
}

/**
 * The goal of one run an Automation rule started for a bot: `came` is the
 * run as the first mate would have been told it, its rule, project, events
 * and prompt.
 */
export function runGoal(bot: Bot, came: string): string {
  // i18n-exempt: served to the bot's model in its brief
  return `As ${bot.name}, do one run of an automation that came due, ${came}`;
}

/** The first mate's words passed on into a bot's chat, as the conversation reads them. */
export function firstmateWords(text: string): string {
  // i18n-exempt: served to the bot's model as a steer
  return `The first mate passes this on to you: ${text}`;
}
