import { mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { placedSecretUseAnswerSchema, placedSecretUseInputSchema } from "@shared/workSecrets";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { runTaskAxiCli } from "../axi/cli";
import { type SecretsConnection, secretsAxi } from "../axi/secretsCommands";
import { SecretUsesThere } from "../helper/secretUses";
import { hostEnv } from "../hostEnv";
import { renderWake } from "../orchestrator/wakes";
import { checkedFacts, secretApprovalBody, secretAskOf } from "./approvalCard";
import type { FreshAuthentication } from "./approvals";
import { SecretUsesElsewhere } from "./elsewhere";
import { ProtectedSecrets } from "./protected";
import { receiptView } from "./receiptView";
import { UseRequesters } from "./requesters";
import { type Injection, SecretRequests } from "./requests";
import {
  DEFAULT_RESULT_MAX_BYTES,
  MAX_RESULT_MAX_BYTES,
  parseBoundedJsonResult,
  validResultSpec,
} from "./result";

// Intent: INFI-12 (grounded in SCR-214) - a Secrets-protected command can return a
// typed, bounded JSON result through an explicitly approved channel while keeping
// default output and stderr private, binding the result channel into saved decisions,
// task allowances, approval cards, wakes and work-computer handoffs.
const API_KEY = "invented-analytics-api-key-7Q2xV9mK4tR8wL1nB6cZ3";

const presentPerson: FreshAuthentication = {
  available: async () => true,
  confirm: async () => true,
};

const environment = () => hostEnv({});

function must<T>(value: T | null | undefined, label = "value"): T {
  if (value === null || value === undefined) throw new Error(`Expected ${label} to be present.`);
  return value;
}

function makeProject(): string {
  const dir = realpathSync(scratchDir("secrets-result-project-"));
  mkdirSync(join(dir, "scripts"));
  writeFileSync(
    join(dir, "scripts", "query-posthog.sh"),
    `#!/bin/sh
echo "stderr diagnostic: key=$POSTHOG_PERSONAL_API_KEY" >&2
case "$POSTHOG_PERSONAL_API_KEY" in
  invented-analytics*) printf '{"results":[[1]],"columns":["1"]}\n' ;;
  *) exit 1 ;;
esac
`,
  );
  writeFileSync(
    join(dir, "scripts", "fail-with-json.sh"),
    `#!/bin/sh
printf '{"results":[[1]]}\n'
exit 2
`,
  );
  writeFileSync(
    join(dir, "scripts", "too-large.sh"),
    `#!/bin/sh
printf '{"padding":"%0200d"}\n' 0
`,
  );
  writeFileSync(
    join(dir, "scripts", "plain-text.sh"),
    `#!/bin/sh
printf 'not valid json\n'
`,
  );
  writeFileSync(
    join(dir, "scripts", "echo-secret.sh"),
    `#!/bin/sh
printf '{"leaked":"%s"}\n' "$POSTHOG_PERSONAL_API_KEY"
`,
  );
  return dir;
}

async function openOwner() {
  const dir = scratchDir("secrets-result-home-");
  const custody = disposableCustody();
  const owner = await ProtectedSecrets.open({
    dir,
    custody,
    authentication: presentPerson,
    environment,
    initialize: true,
  });
  await owner.putSecret("posthog-key", "PostHog personal API key", Buffer.from(API_KEY), {
    discoverable: true,
    environment: "eu",
  });
  const requests = new SecretRequests(owner);
  return { dir, owner, requests };
}

describe("Secrets bounded JSON result channel", () => {
  it("validates ResultSpec bounds and rejects invalid specs", () => {
    expect(validResultSpec({ format: "json", maxBytes: DEFAULT_RESULT_MAX_BYTES })).toBe(true);
    expect(validResultSpec({ format: "json", maxBytes: MAX_RESULT_MAX_BYTES })).toBe(true);
    expect(validResultSpec({ format: "json", maxBytes: 1 })).toBe(true);
    expect(validResultSpec({ format: "json", maxBytes: 0 })).toBe(false);
    expect(validResultSpec({ format: "json", maxBytes: MAX_RESULT_MAX_BYTES + 1 })).toBe(false);
    expect(validResultSpec({ format: "json", maxBytes: 10.5 })).toBe(false);
    expect(validResultSpec({ format: "text", maxBytes: 1024 })).toBe(false);
    expect(validResultSpec({ format: "json", maxBytes: 1024, extra: true })).toBe(false);
  });

  it("parses valid JSON, rejects malformed/non-UTF8/deeply nested JSON, and blocks leaked secrets", () => {
    const secret = Buffer.from(API_KEY, "utf8");
    expect(
      parseBoundedJsonResult(Buffer.from('{"results":[[1]],"columns":["1"]}\n'), [secret]),
    ).toEqual({
      output: { results: [[1]], columns: ["1"] },
    });
    expect(parseBoundedJsonResult(Buffer.from(""), [secret])).toEqual({
      outputError: "invalid-json",
    });
    expect(parseBoundedJsonResult(Buffer.from("{bad"), [secret])).toEqual({
      outputError: "invalid-json",
    });
    expect(parseBoundedJsonResult(Buffer.from([0xff, 0xfe]), [secret])).toEqual({
      outputError: "invalid-json",
    });

    // Exceeds MAX_RESULT_JSON_DEPTH (32)
    const deep = `${"[".repeat(40)}1${"]".repeat(40)}`;
    expect(parseBoundedJsonResult(Buffer.from(deep), [secret])).toEqual({
      outputError: "invalid-json",
    });

    // Defense-in-depth secret containment (raw and base64)
    expect(parseBoundedJsonResult(Buffer.from(JSON.stringify({ k: API_KEY })), [secret])).toEqual({
      outputError: "secret-detected",
    });
    const b64 = secret.toString("base64");
    expect(parseBoundedJsonResult(Buffer.from(JSON.stringify({ k: b64 })), [secret])).toEqual({
      outputError: "secret-detected",
    });

    // Short secrets (< 8 bytes) do not cause false positives
    expect(parseBoundedJsonResult(Buffer.from('{"ok":true}'), [Buffer.from("true")])).toEqual({
      output: { ok: true },
    });
  });

  it("returns bounded JSON after approval, discloses it on the approval card, and binds saved decisions and task allowances", async () => {
    const { dir, owner, requests } = await openOwner();
    const cwd = makeProject();
    const baseInput: Injection = {
      id: "ph-probe-result",
      reason: "Run the PostHog direct API probe",
      env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
      argv: ["/bin/sh", "scripts/query-posthog.sh"],
      cwd,
      result: { format: "json", maxBytes: 4096 },
    };

    const waiting = await requests.inject(baseInput, { task: "task-1" });
    expect(waiting.state).toBe("waiting");

    // Approval card and checked facts explicitly disclose the bounded JSON return channel
    // and never offer Allow for this task on result-returning runs.
    const described = must(owner.describe(waiting.request), "described use");
    expect(described.facts.result).toEqual({ format: "json", maxBytes: 4096 });
    expect(described.forTask).toBeUndefined();
    const facts = checkedFacts(described.facts, described.secrets);
    expect(facts.find((fact) => fact.name === "Output")?.value).toContain(
      "Bounded JSON from standard output (up to 4 KB)",
    );
    const ask = secretAskOf(owner, waiting.request, "PostHog insights");
    const use = receiptView({ protected: owner, requests }, waiting, new Map());
    const cardHtml = secretApprovalBody(
      use,
      ask,
      [{ ref: "posthog-key", label: "PostHog personal API key", environment: "eu" }],
      undefined,
      true,
    );
    expect(cardHtml).toContain("Returns");
    expect(cardHtml).toContain("Bounded JSON output (up to 4 KB)");

    // Approve locally and verify parsed JSON result is returned while stderr and runs dir are discarded
    const pending = must(requests.pending(waiting.request), "pending use");
    const proof = await owner.confirmUse(
      waiting.request,
      pending.digest,
      pending.expires,
      "Run query-posthog.sh",
    );
    const completed = await requests.approve(waiting.request, proof);
    expect(completed).toEqual({
      request: waiting.request,
      state: "completed",
      exitCode: 0,
      result: { results: [[1]], columns: ["1"] },
    });
    expect(requests.status(waiting.request)).toEqual(completed);
    // list() (receipts()) returns metadata only, stripping result payloads
    expect(requests.receipts().find((r) => r.request === waiting.request)).toEqual({
      request: waiting.request,
      state: "completed",
      exitCode: 0,
    });
    expect(readdirSync(join(dir, "runs"))).toEqual([]);

    // Default run (no result spec) returns exit code only
    const defaultRun = await requests.inject(
      {
        id: "ph-probe-default",
        reason: "Run without result channel",
        env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
        argv: ["/bin/sh", "scripts/query-posthog.sh"],
        cwd,
      },
      { task: "task-1" },
    );
    const defaultPending = must(requests.pending(defaultRun.request), "default pending");
    // Save Always allow for the NO-result run
    const noResultOp = must(owner.describe(defaultRun.request), "default described").operation;
    const defaultProof = await owner.confirmUse(
      defaultRun.request,
      defaultPending.digest,
      defaultPending.expires,
      "Run default query-posthog.sh",
    );
    const defaultDone = await requests.approve(defaultRun.request, defaultProof);
    expect(defaultDone).toEqual({
      request: defaultRun.request,
      state: "completed",
      exitCode: 0,
    });
    expect(defaultDone?.result).toBeUndefined();

    // Saving an Always allow for the NO-result run must NOT allow the result-returning run
    const proposal = must(
      owner.proposeAuthority(
        {
          rules: [
            {
              id: "allow-no-result",
              effect: "allow",
              secret: "posthog-key",
              operation: noResultOp,
            },
          ],
          devices: owner.authority()?.devices ?? [],
        },
        owner.authority(),
      ),
      "authority proposal",
    );
    const ruleProof = await owner.confirmAuthority(
      proposal.digest,
      Date.now() + 300_000,
      "Save rule",
    );
    expect(await owner.saveAuthority(proposal.authority, ruleProof)).toBe("stored");
    const checkNoResult = await requests.check(
      {
        env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
        argv: ["/bin/sh", "scripts/query-posthog.sh"],
        cwd,
      },
      { task: "task-1" },
    );
    expect(checkNoResult).toMatchObject({ decision: "allow" });

    const checkWithResult = await requests.check(
      {
        env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
        argv: ["/bin/sh", "scripts/query-posthog.sh"],
        cwd,
        result: { format: "json", maxBytes: 4096 },
      },
      { task: "task-1" },
    );
    expect(checkWithResult).toMatchObject({ decision: "ask" });

    // A task allowance granted WITHOUT result must NOT cover a run WITH result
    const taskGrantRun = await requests.inject(
      {
        id: "ph-task-no-result",
        reason: "Grant task allowance without result",
        env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
        argv: ["/bin/sh", "scripts/plain-text.sh"],
        cwd,
      },
      { task: "task-2" },
    );
    const taskPending = must(requests.pending(taskGrantRun.request), "task pending");
    const taskProof = await owner.confirmTaskUse(
      taskGrantRun.request,
      taskPending.digest,
      taskPending.expires,
      "Allow for this task",
    );
    await requests.approve(taskGrantRun.request, taskProof);

    const checkTaskWithoutResult = await requests.check(
      {
        env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
        argv: ["/bin/sh", "scripts/query-posthog.sh"],
        cwd,
      },
      { task: "task-2" },
    );
    expect(checkTaskWithoutResult).toMatchObject({ decision: "allow" });

    const checkTaskWithResult = await requests.check(
      {
        env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
        argv: ["/bin/sh", "scripts/query-posthog.sh"],
        cwd,
        result: { format: "json", maxBytes: 4096 },
      },
      { task: "task-2" },
    );
    expect(checkTaskWithResult).toMatchObject({ decision: "ask" });
  });

  it("withholds output on non-zero exit, oversized output, invalid JSON, or leaked secret", async () => {
    const { owner, requests } = await openOwner();
    const cwd = makeProject();

    async function runScript(id: string, script: string, maxBytes = 4096) {
      const waiting = await requests.inject({
        id,
        reason: `Test ${script}`,
        env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
        argv: ["/bin/sh", `scripts/${script}`],
        cwd,
        result: { format: "json", maxBytes },
      });
      const pending = must(requests.pending(waiting.request), "script pending");
      const proof = await owner.confirmUse(
        waiting.request,
        pending.digest,
        pending.expires,
        `Test ${script}`,
      );
      return must(await requests.approve(waiting.request, proof), "script receipt");
    }

    const nonZero = await runScript("non-zero", "fail-with-json.sh");
    expect(nonZero).toEqual({ request: nonZero.request, state: "completed", exitCode: 2 });

    const tooLarge = await runScript("too-large", "too-large.sh", 64);
    expect(tooLarge).toEqual({
      request: tooLarge.request,
      state: "completed",
      exitCode: 0,
      resultError: "too-large",
    });

    const invalidJson = await runScript("invalid-json", "plain-text.sh");
    expect(invalidJson).toEqual({
      request: invalidJson.request,
      state: "completed",
      exitCode: 0,
      resultError: "invalid-json",
    });

    const leaked = await runScript("leaked-secret", "echo-secret.sh");
    expect(leaked).toEqual({
      request: leaked.request,
      state: "completed",
      exitCode: 0,
      resultError: "secret-detected",
    });
  });

  it("carries bounded JSON results across a computer that runs work", async () => {
    const { owner, requests } = await openOwner();
    const cwd = makeProject();
    const requesters = new UseRequesters();
    const computer = { id: "mill", label: "mill", inPlace: true as const };
    const elsewhere = new SecretUsesElsewhere({
      ready: async () => ({ protected: owner, requests }),
      now: Date.now,
      owner: () => ({ protected: owner, requests }),
      track: () => {},
      offerUse: async () => {},
      revisable: () => undefined,
      requesters,
    });
    const runsDir = scratchDir("secrets-result-elsewhere-");
    const there = new SecretUsesThere({
      home: {
        list: () => requests.list(),
        use: async (input) => {
          const parsed = placedSecretUseInputSchema.parse(structuredClone(input));
          const answer = await elsewhere.elsewhere({ task: "task-remote", computer }, parsed);
          return placedSecretUseAnswerSchema.parse(structuredClone(answer));
        },
        take: (request) => elsewhere.take({ task: "task-remote", computer }, request, "call-1"),
      },
      runsDir,
      environment,
    });

    // Older homes that do not list secret-bounded-result are never sent facts.result
    expect(
      await there.check({
        env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
        argv: ["/bin/sh", "scripts/query-posthog.sh"],
        cwd,
        result: { format: "json", maxBytes: 4096 },
      }),
    ).toEqual({ problem: "unavailable" });
    expect(
      await there.inject({
        id: "remote-older-home",
        reason: "Should refuse before sending to older home",
        env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
        argv: ["/bin/sh", "scripts/query-posthog.sh"],
        cwd,
        result: { format: "json", maxBytes: 4096 },
      }),
    ).toEqual({ request: "remote-older-home", state: "unavailable" });

    there.offerResult(true);

    const waiting = await there.inject({
      id: "remote-posthog-probe",
      reason: "Run PostHog probe on work computer",
      env: { POSTHOG_PERSONAL_API_KEY: "posthog-key" },
      argv: ["/bin/sh", "scripts/query-posthog.sh"],
      cwd,
      result: { format: "json", maxBytes: 4096 },
    });
    expect(waiting.state).toBe("waiting");

    const pending = must(requests.pending(waiting.request), "remote pending");
    const proof = await owner.confirmUse(
      waiting.request,
      pending.digest,
      pending.expires,
      "Run remote probe",
    );
    const completed = await requests.approve(waiting.request, proof);
    expect(completed).toEqual({
      request: waiting.request,
      state: "completed",
      exitCode: 0,
      result: { results: [[1]], columns: ["1"] },
    });
    const remoteStatus = await there.status(waiting.request);
    expect(remoteStatus).toEqual(completed);
    expect(there.receipts().find((r) => r.request === waiting.request)).toEqual({
      request: waiting.request,
      state: "completed",
      exitCode: 0,
    });
  });

  it("parses --result and --max-bytes in secretsAxi and renders results in secrets-use-ended wakes", async () => {
    const calls: { command: string; op: string; input: unknown }[] = [];
    const connection: SecretsConnection = {
      call: async (command, op, input) => {
        calls.push({ command, op, input });
        return { kind: "answer", answer: { receipt: { request: "req-1", state: "waiting" } } };
      },
    };
    const cli = secretsAxi("1.0.0", async () => connection);
    const run = async (argv: string[]) => {
      const saved = process.exitCode;
      process.exitCode = 0;
      try {
        let out = "";
        await runTaskAxiCli(cli, argv, {
          write: (chunk) => {
            out += chunk;
            return true;
          },
        });
        return { out, exitCode: Number(process.exitCode ?? 0) };
      } finally {
        process.exitCode = saved;
      }
    };

    const ok = await run([
      "inject",
      "--env",
      '{"POSTHOG_PERSONAL_API_KEY":"s1"}',
      "--result",
      "json",
      "--max-bytes",
      "8192",
      "--reason",
      "Query PostHog",
      "--id",
      "ph-1",
      "--",
      "/bin/sh",
      "scripts/query.sh",
    ]);
    expect(ok.exitCode).toBe(0);
    expect(calls[0]?.input).toMatchObject({
      result: { format: "json", maxBytes: 8192 },
    });

    // Default maxBytes when --max-bytes is omitted
    const defaultMax = await run([
      "check",
      "--env",
      '{"POSTHOG_PERSONAL_API_KEY":"s1"}',
      "--result",
      "json",
      "--",
      "/bin/sh",
      "scripts/query.sh",
    ]);
    expect(defaultMax.exitCode).toBe(0);
    expect(calls[1]?.input).toMatchObject({
      result: { format: "json", maxBytes: DEFAULT_RESULT_MAX_BYTES },
    });

    // Invalid combinations rejected
    const maxWithoutResult = await run([
      "check",
      "--env",
      '{"POSTHOG_PERSONAL_API_KEY":"s1"}',
      "--max-bytes",
      "1024",
      "--",
      "/bin/sh",
      "scripts/query.sh",
    ]);
    expect(maxWithoutResult.exitCode).toBe(2);

    const badFormat = await run([
      "check",
      "--env",
      '{"POSTHOG_PERSONAL_API_KEY":"s1"}',
      "--result",
      "raw",
      "--",
      "/bin/sh",
      "scripts/query.sh",
    ]);
    expect(badFormat.exitCode).toBe(2);

    // Wake rendering
    const withResult = renderWake({
      facts: {
        kind: "secrets-use-ended",
        receipt: {
          request: "req-1",
          state: "completed",
          exitCode: 0,
          result: { results: [[1]] },
        },
      },
    });
    expect(withResult).toContain("Approved JSON result:");
    expect(withResult).toContain('{"results":[[1]]}');

    const largeWake = renderWake({
      facts: {
        kind: "secrets-use-ended",
        receipt: {
          request: "req-large",
          state: "completed",
          exitCode: 0,
          result: { rows: "x".repeat(5000) },
        },
      },
    });
    expect(largeWake).not.toContain("x".repeat(5000));
    expect(largeWake).toContain("infinitary-secrets-axi status req-large");

    const withTooLarge = renderWake({
      facts: {
        kind: "secrets-use-ended",
        receipt: {
          request: "req-2",
          state: "completed",
          exitCode: 0,
          resultError: "too-large",
        },
      },
    });
    expect(withTooLarge).toContain("exceeded the approved byte limit");
  });
});
