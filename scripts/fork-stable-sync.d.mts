type StableRelease = {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
};

export declare function parseStableVersion(tag: unknown): [bigint, bigint, bigint] | null;
export declare function compareStableVersions(left: string, right: string): number;
export declare function selectStableReleases(releases: readonly StableRelease[]): StableRelease[];
export declare function selectStableRelease(releases: readonly StableRelease[]): StableRelease | null;
export declare function findStableBaseline(
  releases: readonly StableRelease[],
  stableSha: string,
  resolveTagSha: (tag: string) => string | Promise<string>,
  isAncestor: (ancestor: string, descendant: string) => boolean | Promise<boolean>,
): Promise<{ tag: string; tagSha: string }>;
export declare function assertTagPinUnchanged(
  tag: string,
  observedSha: string,
  priorPins: readonly { tag: string; tagSha: string; baseSha?: string; source?: string }[],
): void;
export declare function assertTagUnmoved(expectedSha: string, observedSha: string): void;
export declare function assertStableBaseUnmoved(expectedSha: string, observedSha: string): void;
export declare function validateSyncAncestry(input: {
  baseTag: string;
  selectedTag: string;
  baseInStable: boolean;
  baseInSelected: boolean;
  selectedInStable: boolean;
}): "already-integrated" | "candidate";
