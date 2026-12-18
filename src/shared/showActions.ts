import { z } from "zod";
import type { ActionLine } from "./actions";
import { englishOf, type Said, type SaidPart, said } from "./i18n/said";

/**
 * The built-in Settings sections by id, with the name the window shows each
 * (`src/renderer/src/plugins/builtin`), for the first mate's words. Observe
 * is a development and alpha build's own. What opens is decided where it
 * opens: a section the window offers now, the same check a panel's
 * `point.openSettings` meets, which opens nothing for one it does not offer.
 */
export const SETTINGS_SECTION_NAMES = {
  general: "General",
  appearance: "Appearance",
  panels: "Panels",
  keyboard: "Keyboard",
  projects: "Projects",
  subscriptions: "Intelligence",
  runbooks: "Runbooks",
  usage: "Usage",
  automation: "Automation",
  integrations: "Integrations",
  secrets: "Secrets",
  devices: "Devices",
  observe: "Observe",
} as const;

/** A Settings section by the id it was registered with, built in or a plugin's. */
export const settingsSectionSchema = z.string().trim().min(1).max(64);

/**
 * What a section shows on arrival, as a panel's `point.openSettings` names
 * it: one line of at most 128 characters.
 */
export const settingsItemSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^\r\n]*$/);

/**
 * The request that opens Settings in the captain's window, a section and
 * what it shows: one shape for a panel's `point.openSettings` and the first
 * mate's `show-settings`.
 */
export const settingsShowSchema = z.strictObject({
  section: settingsSectionSchema,
  item: settingsItemSchema.optional(),
});
export type SettingsShow = z.infer<typeof settingsShowSchema>;

/** The Activity line of the first mate's `open-browser`, in its reader's language. */
function browserOpenedSaid(lead: { who: string | SaidPart; computer?: string }): Said {
  return lead.computer === undefined
    ? said("feedBrowserOpened", { who: lead.who })
    : said("feedBrowserOpenedThere", { who: lead.who, computer: lead.computer });
}

/**
 * Pointing, as `show-card` points at a card (primitives/app-actions.md):
 * the first mate opens what a panel already can with `point.openTask` and
 * `point.openSettings`, and a browser the captain opens with Open browser.
 * Each leaves one feed line saying what it showed; only `open-browser`
 * files anything, the short task that holds the browser.
 */
export const showLines = {
  "show-task": {
    area: "general",
    tier: "asked",
    change: "inf:tasks:show",
    current: "inf:app:healthcheck",
    value: z.strictObject({ task: z.string().trim().min(1).max(64) }),
    line: "Open a task's record in the captain's window when they ask to see it: task is its key (INF-12) or id. It changes nothing and makes no card; show-card brings a card forward instead.",
    alwaysTrail: true,
    toRequest: (v) => [v.task],
    readValue: () => ({}),
    done: (v) => `opened the record of ${String(v.key || v.title)}`,
  },
  "show-settings": {
    area: "general",
    tier: "asked",
    change: "inf:settings:show",
    current: "inf:app:healthcheck",
    value: settingsShowSchema,
    line: `Open Settings in the captain's window on a section when they ask to see it: section is one of ${Object.keys(SETTINGS_SECTION_NAMES).join(", ")} (subscriptions is Intelligence; observe only on a build that has it). A window that does not offer that section opens nothing. item opens one thing there: a project's or repository's id in projects, a computer's id in devices, a page in secrets (decisions, phone, history, copy), an automation's id, or kept:<id> for a kept job, in automation, or reader:<account id> in subscriptions for that account's allowance reader sheet, or a row an open effect's item names, such as inbox in integrations, with its control ringed. It changes nothing; every control there stays the captain's.`,
    alwaysTrail: true,
    toRequest: (v) => [{ section: v.section, ...(v.item ? { item: v.item } : {}) }],
    readValue: () => ({}),
    done: (v) =>
      `asked the window to open Settings → ${SETTINGS_SECTION_NAMES[v.section as keyof typeof SETTINGS_SECTION_NAMES] ?? v.section}`,
  },
  "open-browser": {
    area: "general",
    tier: "asked",
    change: "inf:browser:launch-ask",
    current: "inf:app:healthcheck",
    value: z.strictObject({ address: z.string().trim().min(1).max(2_048).optional() }),
    line: "Open a browser of the captain's own in the window on your computer when they ask for one: address, optional, is a web address they gave you to open in it. It files a short task that holds the browser and starts no crewmate; the captain drives the page alone, and neither you nor any crewmate can read or drive it. Only the window on your own computer opens it, never a Mac that controls this one or a phone. A private or one-time link goes in the browser's address field, never in a message to you. You hear back a link or a note only when the captain writes it to you.",
    alwaysTrail: true,
    toRequest: (v) => [v.address ? { address: v.address } : {}],
    readValue: () => ({}),
    answers: (result) => ({ text: (result as { text: string }).text }),
    done: () => englishOf(browserOpenedSaid({ who: "" })),
    doneSaid: (_v, lead) => browserOpenedSaid(lead),
  },
} as const satisfies Record<string, ActionLine>;
