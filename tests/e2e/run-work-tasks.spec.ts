import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { FoundTools } from "@shared/connection";
import electronPath from "electron";
import type { BrowserFrameSink } from "../../src/core/browser/taskBrowsers";
import { CLAUDE_CONTROL_PROFILE } from "../../src/core/claude/claudeQueryCore";
import { DevicePairing } from "../../src/core/devices/pairing";
import { helperWords } from "../../src/core/helper/words";
import { writeLoginShellStub } from "../../src/core/loginShellStub";
import { crewmatePlacedDir, crewmateSessionsDir } from "../../src/core/paths";
import { PI_CONTROL_PROFILE } from "../../src/core/pi/controlProfile";
import { readPicture } from "../../src/core/pictureFormat";
import { PlacedBrowsers } from "../../src/core/placed/placedBrowsers";
import { couldNotStartOf, seedTask } from "../../src/core/tasks/seedTask";
import { git } from "../../src/core/workspace/git";
import { keptRefFor } from "../../src/core/workspace/workspaceService";
import { ENGINE_SWITCH } from "../../src/main/host/engineChoice";
import {
  type CardNote,
  PAGE_NOTE_KEY,
  PAGE_NOTE_KIND,
  POINTED_AT,
} from "../../src/shared/cardNotes";
import type { PageElement } from "../../src/shared/pageElement";
import type { TaskBrowserPlaces } from "../../src/shared/taskBrowser";
import { claimedPort } from "../helpers/claimedPort";
import { startPlacedHome } from "../helpers/placedHome";
import { scratchDir } from "../helpers/scratchDirs";
import {
  CLAUDE_CREW_PROMPT_MARKER,
  CLAUDE_STEER_MARKER,
  MOCK_CLAUDE_CARD_TITLE,
  MOCK_CLAUDE_HELD_PROGRESS,
  MOCK_CLAUDE_STEERED_REPORT,
} from "./crewScripts";
import { builtAppDir } from "./launch";
import { startMockProvider } from "./mockProvider";
import { messageText } from "./providerRequest";
import { endRunWork, homes, ME, pairings, providers, THIS_MAC, user, work } from "./runWork";
import {
  PLACED_CLAUDE_CONTROL_PROMPT,
  PLACED_CLAUDE_CONTROL_REPORT,
  placedClaudeBedrockFixture,
  placedClaudeControl,
} from "./scenarios/bedrock";
import { GIT_STATUS_PROMPT_MARKER, gitStatus, MOCK_GIT_REPORT_PREFIX } from "./scenarios/gitStatus";
import { TASK_BROWSER_WATCH_MARKER, taskBrowserJourneys } from "./scenarios/taskBrowserJourneys";
import { MAC_ONLY_TAG } from "./tags";

/**
 * A task the home places on a computer that runs work (docs/helper.md): a
 * crewmate's turn runs there on Claude's boxed client while the home's
 * record and crew hold it, and a task in a project works in a working copy
 * the app cloned there, its unmerged work brought home before that copy is
 * deleted, with the app's own git where the Mac has none.
 */

test.afterEach(endRunWork);

test("a crewmate's turn runs on the app as a computer that runs work: the home holds it out of reach and catches up with nothing run twice", async () => {
  // The home is the home's own record, crew and connection, in this process;
  // the work is the built app as its own process, on Claude's client.
  const model = await startMockProvider({ scenarios: [gitStatus] });
  providers.push(model);
  const me = user(model);
  const userData = scratchDir("infinitary-run-work-home-");
  const port = await claimedPort();
  const pairing = new DevicePairing({
    dir: join(userData, "devices"),
    onProblem: () => {},
    ownUid: ME.uid + 1,
  });
  pairings.push(pairing);
  const home = startPlacedHome({
    userData,
    port,
    pairing: () => pairing,
    now: Date.now,
    binding: { backend: "claude", accountId: "claude" },
    profiles: { pi: PI_CONTROL_PROFILE, claude: CLAUDE_CONTROL_PROFILE },
  });
  homes.push(home);
  await home.listen();
  const { link } = pairing.invite({ kind: "work", at: `127.0.0.1:${port}` });
  await home.settled();
  expect(await work(["join", link], me.env, "yes\n").exited).toBe(0);
  const deviceId = pairing.list()[0]?.id ?? "";
  let running = work(["run"], me.env);
  await expect.poll(running.lines).toContain(helperWords.inReach(THIS_MAC, "MacBook Pro")[0]);
  await expect.poll(() => home.placed.ready(deviceId, "none")).toBe(true);
  const progress = () =>
    home.tasks.timeline("t-rivets").filter((event) => event.kind === "progress").length;

  await test.step("a task placed there runs its turn there, and its card is made here", async () => {
    seedTask(home.tasks, {
      id: "t-rivets",
      title: "website",
      prompt: `Count the rivets ${CLAUDE_CREW_PROMPT_MARKER}.`,
      status: "queued",
      deviceId,
    });
    await home.supervisor.starts.dispatchQueuedTask("t-rivets");
    expect(home.tasks.get("t-rivets")).toMatchObject({ status: "active", deviceId });
    // The model's next step is held open there: the turn is mid-way.
    await expect.poll(() => model.heldRequests(), { timeout: 30_000 }).toBe(1);
    expect(home.supervisor.cards.openCardsFor("t-rivets").map((card) => card.title)).toEqual([
      MOCK_CLAUDE_CARD_TITLE,
    ]);
  });

  await test.step("out of reach, the home holds the task and the turn goes on there", async () => {
    await home.drop();
    await expect.poll(() => home.devices.inReach(deviceId)).toBe(false);
    expect(
      await home.supervisor.steer.steerCrewmate("t-rivets", `Please ${CLAUDE_STEER_MARKER}.`),
    ).toBe("recorded-held");
    // The model goes on there; its progress note waits for the home.
    model.releaseHeldCrew();
    await expect.poll(() => model.heldRequests()).toBe(0);
    expect(progress()).toBe(0);
  });

  await test.step("back in reach, it catches up: each callback once, the held words into the running turn", async () => {
    await home.listen();
    // The progress note that waited is answered, and the held words reach
    // the running turn at a next step the model is let take.
    await expect
      .poll(
        () => {
          if (model.heldRequests() > 0) model.releaseHeldCrew();
          return home.tasks.get("t-rivets")?.outcome;
        },
        { timeout: 30_000 },
      )
      .toBe(MOCK_CLAUDE_STEERED_REPORT);
    expect(progress()).toBeGreaterThanOrEqual(1);
    for (const event of home.tasks.timeline("t-rivets").filter((each) => each.kind === "progress"))
      expect(event.text).toBe(MOCK_CLAUDE_HELD_PROGRESS);
    // One effect per callback: every answer the home kept, once.
    const calls = readFileSync(
      join(crewmatePlacedDir(home.paths, "t-rivets"), "calls.jsonl"),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { callId: string; channel: string });
    expect(new Set(calls.map((call) => call.callId)).size).toBe(calls.length);
    expect(calls.filter((call) => call.channel === "inf:work:progress")).toHaveLength(progress());
    await expect
      .poll(() =>
        readdirSync(crewmateSessionsDir(home.paths, "t-rivets")).some((name) =>
          name.endsWith(".jsonl"),
        ),
      )
      .toBe(true);
  });

  await test.step("stopped once its sign-ins loaded, the app there ends cleanly, restarts, and nothing runs twice", async () => {
    const asked = model.requests();
    const outcome = home.tasks.get("t-rivets")?.outcome;
    const noted = progress();
    // Its own sign-ins loaded there, as a task routed there loads them.
    expect(await home.signIns.signInsOf(deviceId)).not.toBeNull();
    running.child.kill("SIGTERM");
    expect(await running.exited).toBe(0);
    running = work(["run"], me.env);
    await expect.poll(running.lines).toContain(helperWords.inReach(THIS_MAC, "MacBook Pro")[0]);
    await expect.poll(() => home.placed.ready(deviceId, "t-rivets")).toBe(true);
    expect(model.requests()).toBe(asked);
    expect(home.tasks.get("t-rivets")?.outcome).toBe(outcome);
    expect(progress()).toBe(noted);
  });
});

test("a closed task with unreadable work history stays present and brings its work home after repair", async () => {
  // Where the project lives is a repository on this disk, and the home's
  // own clone of it is the project the home registered.
  const root = scratchDir("infinitary-run-work-project-");
  const origin = join(root, "origin.git");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const website = join(root, "website");
  await git(root, ["clone", "--quiet", origin, website]);
  writeFileSync(join(website, "README.md"), "# website\n");
  const identity = ["-c", "user.name=Crewmate", "-c", "user.email=crew@localhost"];
  await git(website, ["add", "-A"]);
  await git(website, [...identity, "commit", "-q", "-m", "chore: start the website"]);
  await git(website, ["push", "--quiet", "origin", "HEAD:main"]);
  const main = await git(website, ["rev-parse", "HEAD"]);

  const model = await startMockProvider({ scenarios: [gitStatus] });
  providers.push(model);
  const me = user(model);
  const userData = scratchDir("infinitary-run-work-home-");
  const port = await claimedPort();
  const pairing = new DevicePairing({
    dir: join(userData, "devices"),
    onProblem: () => {},
    ownUid: ME.uid + 1,
  });
  pairings.push(pairing);
  const home = startPlacedHome({
    userData,
    port,
    pairing: () => pairing,
    now: Date.now,
    binding: { backend: "claude", accountId: "claude" },
    profiles: { pi: PI_CONTROL_PROFILE, claude: CLAUDE_CONTROL_PROFILE },
  });
  homes.push(home);
  await home.listen();
  const { repo } = await home.repos.setup({ kind: "adopt", path: website });
  const { link } = pairing.invite({ kind: "work", at: `127.0.0.1:${port}` });
  await home.settled();
  expect(await work(["join", link], me.env, "yes\n").exited).toBe(0);
  const deviceId = pairing.list()[0]?.id ?? "";
  const running = work(["run"], me.env);
  await expect.poll(running.lines).toContain(helperWords.inReach(THIS_MAC, "MacBook Pro")[0]);
  await expect.poll(() => home.placed.ready(deviceId, "none")).toBe(true);
  const copy = join(me.dataDir, "worktrees", "t-tidy");

  await test.step("the app there clones the project, and the task's turn runs in its own working copy", async () => {
    seedTask(home.tasks, {
      id: "t-tidy",
      title: "website",
      prompt: "Tidy the readme.",
      status: "queued",
      repoId: repo.id,
      deviceId,
    });
    await home.supervisor.starts.dispatchQueuedTask("t-tidy");
    expect(home.tasks.get("t-tidy")).toMatchObject({
      status: "active",
      worktreeDir: "",
      workspaceState: "present",
    });
    const branch = home.tasks.get("t-tidy")?.branch ?? "";
    expect(branch).not.toBe("");
    expect(await git(copy, ["rev-parse", "HEAD"])).toBe(main);
    expect(await git(copy, ["symbolic-ref", "--short", "HEAD"])).toBe(branch);
    await expect.poll(() => home.tasks.get("t-tidy")?.activity, { timeout: 30_000 }).toBe("idle");
  });

  await test.step("unreadable work refuses retirement without changing the record, then recovers after repair", async () => {
    writeFileSync(join(copy, "only-copy.txt"), "unique work\n");
    const metadata = readFileSync(join(copy, ".git"), "utf8");
    writeFileSync(join(copy, ".git"), `gitdir: ${join(me.homeDir, "missing")}\n`);
    await home.supervisor.sessions.interruptCrewmate("t-tidy", "cancel");
    await expect(home.placed.bringHome(deviceId)).rejects.toThrow();
    expect(home.tasks.get("t-tidy")?.workspaceState).toBe("present");
    expect(readFileSync(join(copy, "only-copy.txt"), "utf8")).toBe("unique work\n");
    writeFileSync(join(copy, ".git"), metadata);
    await home.placed.bringHome(deviceId);
    expect(home.tasks.get("t-tidy")?.workspaceState).toBe("removed");
    const kept = await git(website, ["rev-parse", keptRefFor("t-tidy")]);
    const contents = await git(website, ["show", `${kept}:only-copy.txt`]);
    expect(contents).toBe("unique work");
    expect(existsSync(copy)).toBe(false);
    console.log(
      JSON.stringify({
        recovery: "work brought home after metadata repair",
        state: home.tasks.get("t-tidy")?.workspaceState,
        keptFile: contents,
      }),
    );
  });
});

test("a task in a project works in a working copy the app that runs work cloned, and its unmerged work comes home before that copy is deleted", async () => {
  // Where the project lives is a repository on this disk, and the home's
  // own clone of it is the project the home registered.
  const root = scratchDir("infinitary-run-work-project-");
  const origin = join(root, "origin.git");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const website = join(root, "website");
  await git(root, ["clone", "--quiet", origin, website]);
  writeFileSync(join(website, "README.md"), "# website\n");
  const identity = ["-c", "user.name=Crewmate", "-c", "user.email=crew@localhost"];
  await git(website, ["add", "-A"]);
  await git(website, [...identity, "commit", "-q", "-m", "chore: start the website"]);
  await git(website, ["push", "--quiet", "origin", "HEAD:main"]);
  const main = await git(website, ["rev-parse", "HEAD"]);

  const model = await startMockProvider({ scenarios: [gitStatus] });
  providers.push(model);
  const me = user(model);
  const userData = scratchDir("infinitary-run-work-home-");
  const port = await claimedPort();
  const pairing = new DevicePairing({
    dir: join(userData, "devices"),
    onProblem: () => {},
    ownUid: ME.uid + 1,
  });
  pairings.push(pairing);
  const home = startPlacedHome({
    userData,
    port,
    pairing: () => pairing,
    now: Date.now,
    binding: { backend: "claude", accountId: "claude" },
    profiles: { pi: PI_CONTROL_PROFILE, claude: CLAUDE_CONTROL_PROFILE },
  });
  homes.push(home);
  await home.listen();
  const { repo } = await home.repos.setup({ kind: "adopt", path: website });
  const { link } = pairing.invite({ kind: "work", at: `127.0.0.1:${port}` });
  await home.settled();
  expect(await work(["join", link], me.env, "yes\n").exited).toBe(0);
  const deviceId = pairing.list()[0]?.id ?? "";
  const running = work(["run"], me.env);
  await expect.poll(running.lines).toContain(helperWords.inReach(THIS_MAC, "MacBook Pro")[0]);
  await expect.poll(() => home.placed.ready(deviceId, "none")).toBe(true);
  const copy = join(me.dataDir, "worktrees", "t-tidy");

  await test.step("the app there clones the project, and the task's turn runs in its own working copy", async () => {
    seedTask(home.tasks, {
      id: "t-tidy",
      title: "website",
      prompt: "Tidy the readme.",
      status: "queued",
      repoId: repo.id,
      deviceId,
    });
    await home.supervisor.starts.dispatchQueuedTask("t-tidy");
    expect(home.tasks.get("t-tidy")).toMatchObject({
      status: "active",
      worktreeDir: "",
      workspaceState: "present",
    });
    const branch = home.tasks.get("t-tidy")?.branch ?? "";
    expect(branch).not.toBe("");
    expect(await git(copy, ["rev-parse", "HEAD"])).toBe(main);
    expect(await git(copy, ["symbolic-ref", "--short", "HEAD"])).toBe(branch);
    await expect.poll(() => home.tasks.get("t-tidy")?.activity, { timeout: 30_000 }).toBe("idle");
  });

  await test.step("closed, its work is kept there, comes home, and only then is the copy there deleted", async () => {
    writeFileSync(join(copy, "README.md"), "# website\n\nTidy.\n");
    await git(copy, ["add", "-A"]);
    await git(copy, [...identity, "commit", "-q", "-m", "docs: tidy the readme"]);
    writeFileSync(join(copy, "notes.txt"), "still thinking\n");
    await home.supervisor.sessions.interruptCrewmate("t-tidy", "cancel");
    await expect
      .poll(() => home.tasks.get("t-tidy")?.workspaceState, { timeout: 30_000 })
      .toBe("removed");
    expect(existsSync(copy)).toBe(false);
    const kept = await git(website, ["rev-parse", keptRefFor("t-tidy")]);
    expect(await git(website, ["show", `${kept}:notes.txt`])).toBe("still thinking");
    expect(await git(website, ["show", `${kept}:README.md`])).toContain("Tidy.");
  });
});

test("a Mac with no git of its own runs a project's work with the app's own git, and tells the home it has git", {
  tag: MAC_ONLY_TAG,
}, async () => {
  // Only the Mac app brings its own git (docs/forge.md, "The app's own git").
  test.skip(process.platform !== "darwin", "the app's own git is the Mac's");
  // A search path that holds no git at all - the system folders without
  // /usr/bin, whose `git` is Apple's prompt to install the developer tools -
  // and a login shell that adds nothing, as on a Mac that never had them.
  const NO_GIT_PATH = "/bin:/usr/sbin:/sbin";
  for (const dir of NO_GIT_PATH.split(":")) expect(existsSync(join(dir, "git"))).toBe(false);
  // The tree `pnpm install` vendored for this Mac (scripts/ensure-bundled-git.ts).
  const vendoredVersion = execFileSync(
    join(builtAppDir(), "vendor", "git", `darwin-${process.arch}`, "bin", "git"),
    ["--version"],
    { encoding: "utf8" },
  ).trim();
  const root = scratchDir("infinitary-run-work-project-");
  const origin = join(root, "origin.git");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const website = join(root, "website");
  await git(root, ["clone", "--quiet", origin, website]);
  writeFileSync(join(website, "README.md"), "# website\n");
  const identity = ["-c", "user.name=Crewmate", "-c", "user.email=crew@localhost"];
  await git(website, ["add", "-A"]);
  await git(website, [...identity, "commit", "-q", "-m", "chore: start the website"]);
  await git(website, ["push", "--quiet", "origin", "HEAD:main"]);
  const main = await git(website, ["rev-parse", "HEAD"]);

  const model = await startMockProvider({ scenarios: [gitStatus] });
  providers.push(model);
  const me = user(model);
  const { shell } = writeLoginShellStub(scratchDir("infinitary-login-shell-"), {});
  const env = { ...me.env, PATH: NO_GIT_PATH, SHELL: shell };
  const userData = scratchDir("infinitary-run-work-home-");
  const port = await claimedPort();
  const found: (FoundTools | undefined)[] = [];
  const pairing = new DevicePairing({
    dir: join(userData, "devices"),
    onProblem: () => {},
    onJoined: (_device, tools) => found.push(tools),
    ownUid: ME.uid + 1,
  });
  pairings.push(pairing);
  const home = startPlacedHome({
    userData,
    port,
    pairing: () => pairing,
    now: Date.now,
    binding: { backend: "claude", accountId: "claude" },
    profiles: { pi: PI_CONTROL_PROFILE, claude: CLAUDE_CONTROL_PROFILE },
  });
  homes.push(home);
  await home.listen();
  const { repo } = await home.repos.setup({ kind: "adopt", path: website });

  await test.step("it joins and tells the home it has git", async () => {
    const { link } = pairing.invite({ kind: "work", at: `127.0.0.1:${port}` });
    await home.settled();
    expect(await work(["join", link], env, "yes\n").exited).toBe(0);
    expect(found).toEqual([expect.objectContaining({ git: true })]);
  });

  const deviceId = pairing.list()[0]?.id ?? "";
  const running = work(["run"], env);
  await expect.poll(running.lines).toContain(helperWords.inReach(THIS_MAC, "MacBook Pro")[0]);
  await expect.poll(() => home.placed.ready(deviceId, "none")).toBe(true);

  await test.step("it clones the project with its own git, and the crewmate's shell runs that git", async () => {
    seedTask(home.tasks, {
      id: "t-git",
      title: "website",
      prompt: `${GIT_STATUS_PROMPT_MARKER} in website.`,
      status: "queued",
      repoId: repo.id,
      deviceId,
    });
    await home.supervisor.starts.dispatchQueuedTask("t-git");
    expect(home.tasks.get("t-git")).toMatchObject({ status: "active" });
    const branch = home.tasks.get("t-git")?.branch ?? "";
    expect(branch).not.toBe("");
    const copy = join(me.dataDir, "worktrees", "t-git");
    expect(await git(copy, ["rev-parse", "HEAD"])).toBe(main);
    await expect
      .poll(() => home.tasks.get("t-git")?.outcome, { timeout: 45_000 })
      .toMatch(new RegExp(`^${MOCK_GIT_REPORT_PREFIX} ${vendoredVersion} on ## ${branch}`));
  });

  await test.step("closed, its unmerged work comes home through its own git", async () => {
    const copy = join(me.dataDir, "worktrees", "t-git");
    writeFileSync(join(copy, "README.md"), "# website\n\nWhich git.\n");
    await git(copy, ["add", "-A"]);
    await git(copy, [...identity, "commit", "-q", "-m", "docs: say which git"]);
    await home.supervisor.sessions.interruptCrewmate("t-git", "cancel");
    await expect
      .poll(() => home.tasks.get("t-git")?.workspaceState, { timeout: 30_000 })
      .toBe("removed");
    expect(existsSync(copy)).toBe(false);
    const kept = await git(website, ["rev-parse", keptRefFor("t-git")]);
    expect(await git(website, ["show", `${kept}:README.md`])).toContain("Which git.");
  });
});

test("placed Claude strips ambient AWS settings and refuses managed Bedrock (INF-3451)", async () => {
  const model = await startMockProvider({ scenarios: [placedClaudeControl] });
  providers.push(model);
  const me = user(model);
  const client = me.env.INFINITARY_CLAUDE_CLI;
  if (!client) throw new Error("Claude stand-in was not configured");
  const fixture = placedClaudeBedrockFixture(client);
  const env = { ...me.env, ...fixture.env };
  const userData = scratchDir("placed-bedrock-home-");
  const port = await claimedPort();
  const pairing = new DevicePairing({
    dir: join(userData, "devices"),
    onProblem: () => {},
    ownUid: ME.uid + 1,
  });
  pairings.push(pairing);
  const home = startPlacedHome({
    userData,
    port,
    pairing: () => pairing,
    now: Date.now,
    binding: { backend: "claude", accountId: "claude" },
    profiles: { pi: PI_CONTROL_PROFILE, claude: CLAUDE_CONTROL_PROFILE },
  });
  homes.push(home);
  await home.listen();
  const { link } = pairing.invite({ kind: "work", at: `127.0.0.1:${port}` });
  await home.settled();
  expect(await work(["join", link], env, "yes\n").exited).toBe(0);
  const deviceId = pairing.list()[0]?.id ?? "";
  const withWork = async (run: () => Promise<void>) => {
    const running = work(["run"], env);
    try {
      await expect.poll(running.lines).toContain(helperWords.inReach(THIS_MAC, "MacBook Pro")[0]);
      await expect.poll(() => home.placed.ready(deviceId, "none")).toBe(true);
      await run();
    } finally {
      model.releaseHeldCrew();
      running.child.kill("SIGTERM");
      expect(await running.exited).toBe(0);
    }
    await expect.poll(() => home.devices.inReach(deviceId)).toBe(false);
  };
  const start = async (id: string) => {
    seedTask(home.tasks, {
      id,
      title: id,
      prompt: PLACED_CLAUDE_CONTROL_PROMPT,
      status: "queued",
      deviceId,
    });
    await home.supervisor.starts.dispatchQueuedTask(id);
  };
  await withWork(async () => {
    await start("ambient-aws");
    await expect.poll(fixture.launches).toEqual([[]]);
    await expect
      .poll(() => home.tasks.get("ambient-aws")?.outcome)
      .toBe(PLACED_CLAUDE_CONTROL_REPORT);
    await expect.poll(() => home.tasks.get("ambient-aws")?.activity).toBe("idle");
  });
  for (const [mode, reason] of [
    ["bedrock", "send work to Amazon Bedrock"],
    ["unreadable-helper", "could not confirm"],
  ] as const) {
    fixture.setManaged(mode);
    await withWork(async () => {
      const requests = model.requests();
      const id = `managed-${mode}`;
      await start(id);
      await expect.poll(() => couldNotStartOf(home.tasks.get(id))).toContain(reason);
      expect(home.tasks.get(id)).toMatchObject({ status: "open", startedAt: null });
      expect(fixture.launches()).toEqual([[]]);
      expect(model.requests()).toBe(requests);
    });
  }
});

/** The name the crewmate types into the page there, which no note may carry. */
const TYPED_NAME = "Sam4471";
/**
 * A sign-up page whose parts sit where its own style puts them, so the home points at each by
 * the page's own pixels: the Name field's middle at 200,52 and the Send button's at 100,120.
 * It tells its server what its Name field holds as it is typed, and asks whether the crewmate
 * may go on, which it never may here.
 */
const PICK_PAGE = `<!doctype html><title>Sign up</title>
<style>body { margin: 0; font: 16px sans-serif } * { box-sizing: border-box }</style>
<form id="sign-up">
<label for="name" style="position: absolute; left: 40px; top: 44px">Name</label>
<input id="name" name="name" style="position: absolute; left: 100px; top: 40px; width: 200px; height: 24px">
<button id="send" type="button" style="position: absolute; left: 40px; top: 100px; width: 120px; height: 40px">Send</button>
</form>
<p id="ready" style="position: absolute; left: 40px; top: 160px"></p>
<script>document.getElementById("name").addEventListener("input", (event) => {
  fetch("/typed", { method: "POST", body: event.target.value });
});
const send = document.getElementById("send");
send.addEventListener("pointerdown", event => send.setPointerCapture(event.pointerId));
for (const event of ["gotpointercapture", "lostpointercapture", "pointerup", "click"]) {
  send.addEventListener(event, () => fetch("/press/" + event, { method: "POST" }));
}
setInterval(async () => {
  document.getElementById("ready").textContent = await (await fetch("/ready")).text();
}, 200);</script>`;

test("a part of a page picked from the home in a task's built-in browser on a computer that runs work reaches its crewmate there as what the part is, with nothing typed", async () => {
  // The task's browser there is the app's own engine; the home reads it over the connection
  // as Point at does, and sends the picks to the crewmate there as the Crewmate column does.
  const model = await startMockProvider({ scenarios: [taskBrowserJourneys] });
  providers.push(model);
  const me = user(model);
  // The work there opens a task's page on the app's own engine whatever this run's own choice.
  const workEnv = { ...me.env, [ENGINE_SWITCH]: "built-in" };
  // The engine's own Chromium, which names its whole version where an installed Chrome names
  // only its major one.
  const engineChrome = execFileSync(
    electronPath as unknown as string,
    ["-p", "process.versions.chrome"],
    {
      env: { ...workEnv, ELECTRON_RUN_AS_NODE: "1" },
    },
  )
    .toString()
    .trim();
  const userData = scratchDir("infinitary-run-work-home-");
  const port = await claimedPort();
  const pairing = new DevicePairing({
    dir: join(userData, "devices"),
    onProblem: () => {},
    ownUid: ME.uid + 1,
  });
  pairings.push(pairing);
  let there: PlacedBrowsers | undefined;
  const browsersThere = (): PlacedBrowsers => {
    if (!there) throw new Error("The home's browsers of tasks there are not made yet");
    return there;
  };
  const home = startPlacedHome({
    userData,
    port,
    pairing: () => pairing,
    now: Date.now,
    binding: { backend: "claude", accountId: "claude" },
    profiles: { pi: PI_CONTROL_PROFILE, claude: CLAUDE_CONTROL_PROFILE },
    browsers: () => there,
    // The crew reads a task's browser through the home's, so a task placed there gets its own.
    crewBrowsers: {
      forTask: (task) => browsersThere().forTask(task),
      fact: (task) => there?.fact(task),
      withCaptain: (task) => there?.withCaptain(task) ?? false,
      requestHelp: (task, request) => browsersThere().requestHelp(task, request),
      takeControl: (task, handle) => browsersThere().takeControl(task, handle),
      turn: (task, running) => there?.turn(task, running),
    },
  });
  homes.push(home);
  there = new PlacedBrowsers({
    devices: {
      version: (id) => home.devices.version(id),
      ask: (id, channel, args) => home.devices.ask(id, channel, args),
      onWorkDevice: () => () => {},
    },
    computers: () => pairing.list().map((device) => device.id),
    deviceOf: (task) => home.tasks.get(task)?.deviceId,
    nameOf: () => "Studio Mac",
    note: () => {},
    onChange: () => {},
    onReturned: () => {},
    log: () => {},
  });
  let typed = "";
  const press: string[] = [];
  let agent = "";
  const server = createServer((request, response) => {
    if (request.url?.startsWith("/press/")) {
      press.push(request.url.slice("/press/".length));
      response.end();
      return;
    }
    if (request.url === "/typed") {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        typed = body;
        response.end();
      });
      return;
    }
    const ready = request.url === "/ready";
    if (!ready) agent = request.headers["user-agent"] ?? "";
    response.setHeader("content-type", ready ? "text/plain" : "text/html");
    response.end(ready ? "" : PICK_PAGE);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    await home.listen();
    const { link } = pairing.invite({ kind: "work", at: `127.0.0.1:${port}` });
    await home.settled();
    expect(await work(["join", link], workEnv, "yes\n").exited).toBe(0);
    const deviceId = pairing.list()[0]?.id ?? "";
    const running = work(["run"], workEnv);
    await expect.poll(running.lines).toContain(helperWords.inReach(THIS_MAC, "MacBook Pro")[0]);
    await expect.poll(() => home.placed.ready(deviceId, "none")).toBe(true);

    await test.step("the task's crewmate opens the page in its browser there and types a name into it", async () => {
      seedTask(home.tasks, {
        id: "t-sign-up",
        title: "sign-up page",
        prompt: `Please ${TASK_BROWSER_WATCH_MARKER}${url} as ${TYPED_NAME}.`,
        status: "queued",
        deviceId,
      });
      await home.supervisor.starts.dispatchQueuedTask("t-sign-up");
      await expect
        .poll(() => there?.fact("t-sign-up")?.state ?? "", { timeout: 60_000 })
        .toBe("open");
      // The page there is the app's own engine's, and its Name field holds what was typed.
      expect(agent).toContain(`Chrome/${engineChrome} `);
      await expect.poll(() => typed, { timeout: 60_000 }).toBe(TYPED_NAME);
    });

    await test.step("the home picks the Send button and the typed field there, and its crewmate reads what each is in its next request", async () => {
      const places = (await browsersThere().places("t-sign-up")) as Extract<
        TaskBrowserPlaces,
        { ok: true }
      >;
      expect(places).toMatchObject({ ok: true, elements: true });
      const document = places.document ?? "";
      const pick = async (at: { x: number; y: number }, label: string): Promise<PageElement> => {
        const lit = await browsersThere().element("t-sign-up", { at, document });
        expect(lit).toMatchObject({ ok: true, label });
        if (!lit.ok || !lit.ref) throw new Error(`nothing lit at ${at.x},${at.y}`);
        const picked = await browsersThere().element("t-sign-up", { pick: lit.ref, document });
        if (!picked.ok || !picked.element) throw new Error(`${label} was not picked`);
        return picked.element;
      };
      const send = await pick({ x: 100, y: 120 }, "button#send");
      const name = await pick({ x: 200, y: 52 }, "input#name");
      const noteOf = (element: PageElement, comment: string): CardNote => ({
        kind: PAGE_NOTE_KIND,
        key: PAGE_NOTE_KEY,
        start: 0,
        line: 1,
        excerpt: places.title,
        comment,
        place: { width: places.width, height: places.height, box: element.box },
        page: {
          url: places.url,
          title: places.title,
          ...(element.role ? { under: { role: element.role, name: element.name } } : {}),
          element,
        },
      });
      const words = "Two parts of the sign-up page there.";
      expect(
        await home.supervisor.steer.steerFromCrewmateTab("t-sign-up", words, {
          notes: [noteOf(send, "Send should say what it sends"), noteOf(name, "Name needs a hint")],
        }),
      ).toEqual({ ok: true });
      // A line typed while the crewmate's command runs joins its turn there, and its client sends
      // it beside that command's answer as a message of the system's, not the user's.
      const told = () =>
        model
          .requestBodies()
          .filter((body) => body.trimStart().startsWith("{"))
          .flatMap(
            (body) => (JSON.parse(body) as { messages?: { content?: unknown }[] }).messages ?? [],
          )
          .map((message) => messageText(message.content))
          .find((text) => text.includes(words));
      await expect.poll(told, { timeout: 60_000 }).toBeTruthy();
      const said = told() ?? "";
      expect(said).toContain(`${POINTED_AT}:`);
      expect(said).toContain('element <button>, selector "button#send"');
      expect(said).toContain('on button "Send"');
      expect(said).toContain('element <input>, selector "input#name"');
      expect(said).not.toContain(TYPED_NAME);
    });

    await test.step("#928: the home gets a denser frame and controls the resized page on the worker", async () => {
      const placed = browsersThere();
      const task = "t-sign-up";
      let frame: Parameters<BrowserFrameSink>[0] | undefined;
      const receive: BrowserFrameSink = (picture) => {
        frame = picture;
      };
      let density: { width: number; height: number } | undefined;
      receive.display = () => density;
      const unwatch = placed.watch(task, receive);
      try {
        await expect.poll(() => frame?.width ?? 0).toBeGreaterThan(0);
        if (!frame) throw new Error("The helper sent no ordinary JPEG");
        const layout = { width: frame.width, height: frame.height };
        density = { width: 2 * layout.width, height: 2 * layout.height };
        placed.displayChanged(task);
        const jpegSize = () => {
          if (!frame?.resting) return;
          const picture = readPicture(Buffer.from(frame.data, "base64"));
          if (picture?.format.extension === "jpg") return picture.size;
        };
        await expect.poll(jpegSize).toEqual(density);
        expect(frame).toMatchObject(layout);
        const previous = frame?.viewScope;
        expect(previous).toEqual(expect.any(String));
        expect(await placed.takeControl(task)).toEqual({ ok: true });
        await expect.poll(() => frame?.viewScope).not.toEqual(previous);
        const taken = frame?.viewScope;
        expect(taken).toEqual(expect.any(String));
        const drag = {
          kind: "pointer",
          button: "left",
          x: 100,
          y: 120,
          clickCount: 1,
          modifiers: 0,
        } as const;
        expect(
          await placed.captainInput(task, { ...drag, type: "down", viewScope: taken }),
        ).toMatchObject({ ok: true });
        expect(
          await placed.captainInput(task, { ...drag, x: 102, type: "move", viewScope: taken }),
        ).toMatchObject({ ok: true });
        await expect.poll(() => press).toEqual(["gotpointercapture"]);
        const room = { width: 960, height: 600 };
        placed.sizeView(task, receive, room);
        await expect
          .poll(() => frame && { width: frame.width, height: frame.height })
          .toEqual(room);
        const viewScope = frame?.viewScope;
        expect(viewScope).toEqual(expect.any(String));
        expect(viewScope).not.toEqual(taken);
        expect(
          await placed.captainInput(task, { ...drag, type: "up", viewScope: taken }),
        ).toMatchObject({ ok: false });
        await expect.poll(() => press).toEqual(["gotpointercapture", "lostpointercapture"]);

        const pointer = {
          kind: "pointer",
          button: "left",
          x: 294,
          y: 52,
          clickCount: 1,
          modifiers: 0,
        } as const;
        for (const retired of [previous, taken]) {
          expect(
            await placed.captainInput(task, { ...pointer, type: "down", viewScope: retired }),
          ).toMatchObject({ ok: false });
        }
        for (const type of ["down", "up"] as const)
          expect(await placed.captainInput(task, { ...pointer, type, viewScope })).toMatchObject({
            ok: true,
          });
        for (const type of ["down", "up"] as const)
          expect(
            await placed.captainInput(task, {
              kind: "key",
              type,
              key: "7",
              code: "Digit7",
              keyCode: 55,
              modifiers: 0,
              text: "7",
              viewScope,
            }),
          ).toMatchObject({ ok: true });
        await expect.poll(() => typed).toBe(`${TYPED_NAME}7`);
        expect(press).toEqual(["gotpointercapture", "lostpointercapture"]);
      } finally {
        unwatch();
      }
    });
  } finally {
    there?.dispose();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
