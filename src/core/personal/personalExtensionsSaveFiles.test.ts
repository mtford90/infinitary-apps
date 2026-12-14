import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disposeRuntimes, harness } from "../../../tests/helpers/personalExtensionsHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PersonalExtensions } from "./personalExtensions";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

afterEach(disposeRuntimes);

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();

// The approved Bots plan: a bot's memory is one folder of the personal
// workspace, and a run on any computer hands its changed files back to be
// saved there by the workspace's one writer (docs/bots.md, "Memory").
describe("PersonalExtensions.saveFiles", () => {
  it("writes a bot's memory file into the workspace and commits it alone, leaving other edits out", async () => {
    const h = await harness();
    const service = await PersonalExtensions.start({ ...h, watch: false });
    try {
      h.write("notes/draft.md", "a half-written note\n");
      await service.saveFiles(
        [
          {
            path: "bots/insights/findings.md",
            bytes: Buffer.from("Week 50: 3 learners stopped at the fractions quiz.\n"),
          },
        ],
        "Insights saved bots/insights/findings.md (INFI-9)",
        "bots/insights",
      );
      expect(readFileSync(join(h.workspaceDir, "bots/insights/findings.md"), "utf8")).toBe(
        "Week 50: 3 learners stopped at the fractions quiz.\n",
      );
      expect(git(h.workspaceDir, "show", "--name-only", "--format=", "HEAD")).toBe(
        "bots/insights/findings.md",
      );
      expect(git(h.workspaceDir, "log", "-1", "--format=%s")).toContain("Insights saved");
      expect(git(h.workspaceDir, "status", "--porcelain")).toContain("notes/");
    } finally {
      service.dispose();
    }
  });

  it("refuses a path that leaves the bot's memory folder and writes nothing", async () => {
    const h = await harness();
    const service = await PersonalExtensions.start({ ...h, watch: false });
    try {
      await expect(
        service.saveFiles(
          [{ path: "bots/escape.md", bytes: Buffer.from("out\n") }],
          "Escape",
          "bots/insights",
        ),
      ).rejects.toThrow("bots/escape.md is outside bots/insights; nothing was saved.");
      expect(existsSync(join(h.workspaceDir, "bots", "escape.md"))).toBe(false);
    } finally {
      service.dispose();
    }
  });

  // The approved plan's memory boundary: a bot writes only inside its own
  // folder, however the folders inside it are linked.
  it("refuses a file whose folder links out of the memory folder, writing nothing anywhere", async () => {
    const h = await harness();
    const service = await PersonalExtensions.start({ ...h, watch: false });
    const outside = scratchDir("infinitary-outside-memory-");
    h.write("bots/insights/findings.md", "kept\n");
    h.write("bots/releases/notes.md", "the other bot's\n");
    symlinkSync(outside, join(h.workspaceDir, "bots/insights/away"));
    symlinkSync(join(h.workspaceDir, "bots/releases"), join(h.workspaceDir, "bots/insights/next"));
    mkdirSync(join(h.workspaceDir, "linked"), { recursive: true });
    symlinkSync(outside, join(h.workspaceDir, "linked", "insights"));
    try {
      for (const [path, under] of [
        ["bots/insights/away/w50.md", "bots/insights"],
        ["bots/insights/next/notes.md", "bots/insights"],
        ["linked/insights/w50.md", "linked/insights"],
      ] as const)
        await expect(
          service.saveFiles([{ path, bytes: Buffer.from("week 50\n") }], "Escape", under),
        ).rejects.toThrow("nothing was saved.");
      expect(existsSync(join(outside, "w50.md"))).toBe(false);
      expect(readFileSync(join(h.workspaceDir, "bots/releases/notes.md"), "utf8")).toBe(
        "the other bot's\n",
      );
    } finally {
      service.dispose();
    }
  });

  // The approved plan saves a bot's memory in one commit at the paths it
  // names, and git stages no path beyond a link, even one inside the folder.
  it("refuses a file whose folder links elsewhere inside the memory folder, leaving the linked file and the commit as they were", async () => {
    const h = await harness();
    const service = await PersonalExtensions.start({ ...h, watch: false });
    h.write("bots/insights/reports/w50.md", "week 50 as kept\n");
    git(h.workspaceDir, "add", "-A");
    git(h.workspaceDir, "commit", "-qm", "seed");
    const head = git(h.workspaceDir, "rev-parse", "HEAD");
    symlinkSync(
      join(h.workspaceDir, "bots/insights/reports"),
      join(h.workspaceDir, "bots/insights/latest"),
    );
    try {
      await expect(
        service.saveFiles(
          [
            { path: "bots/insights/a-first.md", bytes: Buffer.from("first\n") },
            { path: "bots/insights/latest/w50.md", bytes: Buffer.from("week 50 rewritten\n") },
          ],
          "Through a link",
          "bots/insights",
        ),
      ).rejects.toThrow("bots/insights/latest is a link; nothing was saved.");
      expect(readFileSync(join(h.workspaceDir, "bots/insights/reports/w50.md"), "utf8")).toBe(
        "week 50 as kept\n",
      );
      expect(existsSync(join(h.workspaceDir, "bots/insights/a-first.md"))).toBe(false);
      expect(git(h.workspaceDir, "rev-parse", "HEAD")).toBe(head);
    } finally {
      service.dispose();
    }
  });

  // The approved plan keeps a bot's memory at the paths it names: a save
  // whose files would land on one another, or on a file where another needs
  // a folder, keeps none of them rather than half of them.
  it("refuses a save whose files clash with one another or with the folder, writing none of them", async () => {
    const h = await harness();
    const service = await PersonalExtensions.start({ ...h, watch: false });
    h.write("bots/insights/weekly", "a file, not a folder\n");
    git(h.workspaceDir, "add", "-A");
    git(h.workspaceDir, "commit", "-qm", "seed");
    const head = git(h.workspaceDir, "rev-parse", "HEAD");
    mkdirSync(join(h.workspaceDir, "bots/insights/reports"), { recursive: true });
    const week = Buffer.from("week 50\n");
    try {
      for (const paths of [
        ["bots/insights/a-first.md", "bots/insights/today", "bots/insights/today/w50.md"],
        ["bots/insights/a-first.md", "bots/insights/Findings.md", "bots/insights/findings.md"],
        ["bots/insights/a-first.md", "bots/insights/caf\u00e9.md", "bots/insights/cafe\u0301.md"],
        ["bots/insights/a-first.md", "bots/insights/weekly/w50.md"],
        ["bots/insights/a-first.md", "bots/insights/reports"],
      ])
        await expect(
          service.saveFiles(
            paths.map((path) => ({ path, bytes: week })),
            "Clash",
            "bots/insights",
          ),
        ).rejects.toThrow("nothing was saved.");
      expect(existsSync(join(h.workspaceDir, "bots/insights/a-first.md"))).toBe(false);
      expect(existsSync(join(h.workspaceDir, "bots/insights/today"))).toBe(false);
      expect(readFileSync(join(h.workspaceDir, "bots/insights/weekly"), "utf8")).toBe(
        "a file, not a folder\n",
      );
      expect(git(h.workspaceDir, "rev-parse", "HEAD")).toBe(head);
      await service.saveFiles(
        [
          { path: "bots/insights/Week 50.md", bytes: week },
          { path: "bots/insights/week 51.md", bytes: week },
          { path: "bots/insights/today/w50.md", bytes: week },
        ],
        "Kept",
        "bots/insights",
      );
      expect(
        git(h.workspaceDir, "show", "--name-only", "--format=", "HEAD").split("\n").sort(),
      ).toEqual([
        "bots/insights/Week 50.md",
        "bots/insights/today/w50.md",
        "bots/insights/week 51.md",
      ]);
    } finally {
      service.dispose();
    }
  });
});
