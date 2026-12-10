import { describe, expect, it } from "vitest";
import {
  assertStableBaseUnmoved,
  assertTagUnmoved,
  compareStableVersions,
  parseStableVersion,
  selectStableRelease,
  validateSyncAncestry,
} from "../scripts/fork-stable-sync.mjs";
import { loadYamlFile } from "./helpers/releaseWorkflows";

// This test exercises the approved INFI-14 stable-tag selection and fork-only workflow contract.
describe("the fork stable-tag sync", () => {
  it("selects the highest published bare stable tag by numeric version", () => {
    const releases = [
      { tag_name: "v0.9.9", draft: false, prerelease: false, published_at: "2026-01-01T00:00:00Z" },
      {
        tag_name: "v0.10.0",
        draft: false,
        prerelease: false,
        published_at: "2026-02-01T00:00:00Z",
      },
      {
        tag_name: "v9.0.0-rc.1",
        draft: false,
        prerelease: true,
        published_at: "2026-03-01T00:00:00Z",
      },
      { tag_name: "v10.0.0", draft: true, prerelease: false, published_at: null },
      { tag_name: "v0.11.0", draft: false, prerelease: false, published_at: null },
      {
        tag_name: "v2.4.1-7-g1234567",
        draft: false,
        prerelease: false,
        published_at: "2026-04-01T00:00:00Z",
      },
    ];

    expect(selectStableRelease(releases)).toBe(releases[1]);
  });

  it("accepts only canonical bare versions and compares numeric components", () => {
    expect(parseStableVersion("v0.8.17")).toEqual([0n, 8n, 17n]);
    expect(parseStableVersion("v01.8.17")).toBeNull();
    expect(parseStableVersion("v0.8.17-alpha.1")).toBeNull();
    expect(parseStableVersion("v0.8.17-4-gabcd")).toBeNull();
    expect(parseStableVersion(undefined)).toBeNull();
    expect(compareStableVersions("v0.10.0", "v0.9.99")).toBeGreaterThan(0);
    expect(compareStableVersions("v100000000000000000000.0.0", "v9.9.9")).toBeGreaterThan(0);
  });

  it("refuses moved refs, stale stable tips, broken ancestry, and version regressions", () => {
    const baseSha = "a".repeat(40);
    const tagSha = "b".repeat(40);
    expect(() => assertTagUnmoved(tagSha, "c".repeat(40))).toThrow(/moved/);
    expect(() => assertStableBaseUnmoved(baseSha, "c".repeat(40))).toThrow(/moved/);
    expect(
      validateSyncAncestry({
        baseTag: "v0.9.0",
        selectedTag: "v0.10.0",
        baseInStable: true,
        baseInSelected: true,
        selectedInStable: false,
      }),
    ).toBe("candidate");
    expect(
      validateSyncAncestry({
        baseTag: "v0.9.0",
        selectedTag: "v0.10.0",
        baseInStable: true,
        baseInSelected: true,
        selectedInStable: true,
      }),
    ).toBe("already-integrated");
    expect(() =>
      validateSyncAncestry({
        baseTag: "v0.9.0",
        selectedTag: "v0.8.9",
        baseInStable: true,
        baseInSelected: true,
        selectedInStable: false,
      }),
    ).toThrow(/regresses/);
    expect(() =>
      validateSyncAncestry({
        baseTag: "v0.9.0",
        selectedTag: "v0.10.0",
        baseInStable: false,
        baseInSelected: true,
        selectedInStable: false,
      }),
    ).toThrow(/ancestry/);
  });

  it("keeps the nightly workflow on main, opens only stable candidates, and dispatches checks without merging", () => {
    type Workflow = {
      on: Record<string, unknown>;
      permissions: Record<string, string>;
      jobs: Record<
        string,
        {
          if?: string;
          outputs?: Record<string, string>;
          permissions?: Record<string, string>;
          steps?: Array<{ env?: Record<string, string> }>;
        }
      >;
    };
    const workflow = loadYamlFile(".github/workflows/fork-stable-sync.yml") as Workflow;
    const dispatch = workflow.on.workflow_dispatch as { inputs: { dry_run: { default: boolean } } };
    const prepare = workflow.jobs.prepare!;
    const checks = workflow.jobs.checks!;

    expect(workflow.on.schedule).toEqual([{ cron: "17 3 * * *" }]);
    expect(dispatch.inputs.dry_run.default).toBe(true);
    expect(prepare.if).toContain("mtford90/infinitary-apps");
    expect(prepare.if).toContain("refs/heads/main");
    expect(prepare.permissions).toEqual({ contents: "write", "pull-requests": "write" });
    expect(prepare.outputs).toMatchObject({
      tag: "${{ steps.sync.outputs.tag }}",
      tag_sha: "${{ steps.sync.outputs.tag_sha }}",
    });
    expect(checks.steps?.[0]?.env).toMatchObject({
      UPSTREAM_TAG: "${{ needs.prepare.outputs.tag }}",
      UPSTREAM_TAG_SHA: "${{ needs.prepare.outputs.tag_sha }}",
    });
    expect(checks.permissions).toEqual({
      actions: "write",
      contents: "read",
      "pull-requests": "read",
    });
    expect(workflow.on).not.toHaveProperty("push");
    expect(workflow.on).not.toHaveProperty("pull_request");
  });
});
