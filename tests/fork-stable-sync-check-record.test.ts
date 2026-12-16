import { describe, expect, it, vi } from "vitest";
import {
  CANDIDATE_CHECK,
  createFixture,
  publish,
  recordCandidateDispatchFailure,
} from "./helpers/forkStableSync";

// These tests drive the CLI through local Git and API processes; the default five seconds can expire during that work.
vi.setConfig({ testTimeout: 15_000 });

describe("the fork stable-sync candidate check record refusal", () => {
  // Publish run 49776409041 refused check 153349356989 with no field named, though a later read matched.
  it("names the read-back and each field a stale completed check differs in", async () => {
    const fixture = await createFixture();
    const { output } = await publish(fixture);
    fixture.api.onCheckResponse = (verb, check) => {
      if (verb === "GET" && check.status === "completed") {
        check.status = "in_progress";
        check.conclusion = null;
      }
    };
    const result = await recordCandidateDispatchFailure(fixture, output);
    expect(result.status).not.toBe(0);
    expect(result.stderr.trim()).toBe(
      `GitHub's read-back after the write did not return the exact completed candidate check ${output.candidate_check_id}: ` +
        'status expected "completed", observed "in_progress"; conclusion expected "failure", observed null.',
    );
    expect(result.stdout).not.toContain("candidate-dispatch-failure-recorded");
  });

  it("names the write response and omits arbitrary text it returned", async () => {
    const fixture = await createFixture();
    const { output } = await publish(fixture);
    const returnedName = "Injected\nlog line";
    fixture.api.onCheckResponse = (verb, check) => {
      if (verb === "PATCH") check.name = returnedName;
    };
    const result = await recordCandidateDispatchFailure(fixture, output);
    expect(result.status).not.toBe(0);
    expect(result.stderr.trim()).toBe(
      `GitHub's PATCH response did not return the exact completed candidate check ${output.candidate_check_id}: ` +
        `name expected "${CANDIDATE_CHECK}", observed [17-character string omitted].`,
    );
  });
});
