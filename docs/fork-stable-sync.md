# The fork stable-tag sync

Repo rule: this page describes the fork-only update workflow; it changes no Infinitary app behavior.

The workflow `.github/workflows/fork-stable-sync.yml` runs only from `main` in `mtford90/infinitary-apps` and reads published bare stable tags from `infinitary-labs/infinitary-apps`.

Its selected candidate is the highest published, non-prerelease bare `vX.Y.Z`; its regression floor is the highest bare upstream tag already ancestral to fork `stable`, even if that tag is no longer a published release.

Manual `preview` checks the candidate without publishing a branch, pull request, check run, or stable ref update.
Given `expected_base_sha`, it also runs the source-handoff rechecks below without writing anything.

The read-only preview follows `LINUX_RUNNER` and falls back to hosted `ubuntu-24.04`; write-capable candidate, result, and merge jobs stay on hosted `ubuntu-24.04` to keep their workflow tokens there.

The copy on `main` has no schedule, so nothing starts a nightly candidate.
The `publish` and `merge` modes run for every eligible tag only when the repository variable `FORK_STABLE_SYNC_PUBLISH` is exactly `true`.

## The manual source handoff

While `FORK_STABLE_SYNC_PUBLISH` is unset or false, a manual dispatch from `main` can still publish and merge one candidate: the upstream tag pinned in the workflow's `FORK_SOURCE_HANDOFF_TAG`.
A `publish` dispatch takes the exact fork `stable` SHA in `expected_base_sha` and refuses before any write if `stable` is elsewhere.
It also refuses if the highest published bare release is not the pinned tag, so a newer release needs a reviewed change to the pin before launch.
Candidate dispatch and the `merge` mode refuse a candidate for any other tag; every other candidate, check and merge guard on this page still applies.
The `merge` job writes the `--merge-candidate` stdout to a file, prints it, exits with the script's status, and keeps the file as the run's `merge-candidate-stdout-<attempt>` artifact.
Update preparation reads that artifact rather than a copy rebuilt from the log.

### A conflicted source handoff

When Git cannot merge the pinned tag onto fork `stable` by itself, the publish job stops with a merge conflict unless the workflow's `FORK_SOURCE_HANDOFF_RESOLUTION` names a commit that resolves it.
That commit is a person's resolution of the same merge, made once in a task branch the fork keeps, so the publish job can fetch it by its SHA.
Its parents must be exactly the stable base and the tag commit, in that order, and its message must be the one the job writes itself: `chore(fork-sync): merge upstream <tag>` with the tag, tag commit and stable base lines.
The job adopts it as the candidate only for a conflicted merge of that tag onto that base; any other tag, base, parent list or message refuses before a write, and a merge Git makes alone ignores the pin.
An adopted resolution appends its full commit SHA to the candidate branch name, so a corrected resolution opens a separate draft without changing the earlier draft or branch.
The previous tag-and-base branch name remains valid for earlier drafts and merges Git makes without a resolution.
Every candidate takes the same route: the draft pull request, the candidate checks, the result check and the guarded merge, which keeps the true merge commit as `stable`'s new tip.
A newer tag or a moved `stable` needs a new resolution and a reviewed change to the pin.

Before setting that variable, confirm that the fork's Actions token policy permits the scoped `contents:write`, `pull-requests:write`, `actions:write`, and `checks:write` permissions, and run the read-only preview from `main`; the first publish run itself creates the bot-owned candidate PR.
GitHub also requires the separate Workflows permission when a pushed commit changes workflow files.
Include a published upstream tag that changes a file under `.github/workflows/` in the scoped hosted validation, and confirm the existing job tokens can publish the candidate branch and complete the guarded stable write.
If either push is refused, leave publication disabled; do not add credentials to work around the refusal.

Until a host-enforced rule prevents ordinary merging of a candidate without the exact-base and passing-build guard, leave `FORK_STABLE_SYNC_PUBLISH` unset or false; draft status alone does not enforce that guard.
This workflow cannot prevent someone with merge access from using GitHub's ordinary merge route, so its manual guard is not an enforceable safeguard by itself.
The PR-creation permission is separate from dispatching the two named check workflows.

The publish job opens or reuses only a draft PR from a bot-owned `fork-stable-sync/` branch into `stable`; the PR records the full base, tag, peeled tag commit, and candidate commit SHAs.

Before creating the PR-visible in-progress check, each publish attempt records its run ID and attempt in the candidate PR marker.
The merge gate orders matching publisher attempts by GitHub's `run_started_at`, not by run ID or original creation time, and requires the PR marker to identify the latest non-skipped attempt, whose publish job must have succeeded.
A conclusively completed skipped publish job is ignored even when GitHub omits its start time; missing times on non-skipped attempts or tied non-skipped attempts refuse the merge.
If the branch-filtered workflow search reaches GitHub's 1,000-result cap, the gate refuses potentially truncated history instead of treating a later empty page as complete.
A newer failed or incomplete attempt blocks merging even if neither its PR marker nor candidate check was saved, and an older passing check cannot authorize a reused PR.
The publish job then creates a check bound to that attempt, candidate head, stable base, and branch before dispatching only `ci.yml` and `journeys.yml` on the candidate branch and pinned stable base.
It asks GitHub to return each exact workflow run ID and stores those IDs with the candidate result instead of searching by title.
Both the starting and completed checks keep the full attempt JSON in `output.text` and its SHA-256 digest prefixed with `sha256:` in `external_id` (71 characters within GitHub's 255-character limit).
The publisher and recorder verify the write response and then read the check back by ID, refusing any change to its identity, state or attempt data.
Before completing a check, the recorder matches its starting record to the current publisher run, attempt and candidate pins.
The merge guard verifies the digest before reading the completed record and checking its pins; it rejects missing, truncated or inconsistent records.
The result job waits for those exact runs, checks their canonical workflow paths, `@ref`, head, branch, attempt, and conclusion, then reads the Linux build jobs for that exact CI attempt.
It completes the same check with links to both runs; a dispatch failure records failure on that attempt, and a cancelled or missing result leaves the newest check in progress.
The result passes only when both workflows and the named build step pass and the current base, tag, ancestry, candidate state, and PR merge tree still match.

The manual `merge` workflow requires the user to supply the exact candidate and stable-base SHAs; it checks bot ownership, draft state, tag pin, ancestry, the newest completed candidate result check, both pinned workflow-run identities, and the current PR merge tree before a compare-and-swap stable update.

The merge route re-reads the candidate result, exact workflow attempts, and build, then checks draft state, head, provenance, base, and merge ref again after its final publish-history lookup.
It rechecks the upstream tag immediately before the stable write.
It writes the candidate merge commit itself, preserving the exact upstream tag as a parent.
Afterward it reports the exact stable ref, observed SHA, tag SHA, and ancestry separately from the write outcome.
A failed push with the expected ref is reported as unknown and is never retried; any post-write provenance failure exits unsuccessfully and sets `source_handoff_eligible` to false.
A confirmed update or confirmed no-op with the unchanged tag pin and verified ancestry sets `source_handoff_eligible` to true; failures set it to false.
The successful `--merge-candidate` command emits one JSON result on stdout, and `scripts/fork-stable-sync-output.schema.json` defines its source-handoff fields.
Update preparation accepts only a result with `source_handoff_eligible: true`, then reads `landed_stable_sha`, `tag`, `tag_sha`, `tag_ref_matches`, and `tag_ancestry_verified`; both provenance fields must be true, and the updater must not resolve a later `stable` tip.
This result identifies a source commit only; signed-artifact and startup-health checks still gate deployment-pointer changes, and this workflow never creates a public release artifact.
The local fixture checks the producer's JSON contract; it does not run the actual updater or prove that it consumes the recorded SHA after `stable` advances.
The downstream update work must validate its real update-preparation entry point against a later disposable stable tip before staging or deployment.

No workflow changes branch protection or merge rules, and no automatic merge or upstream write is available; other stable updates retain the fork's existing host rules.

The workflow, its selector, the `ci.yml` and `journeys.yml` dispatch inputs it needs, and their direct tests live on `main`, where GitHub registers manual workflows.
After they land, confirm in the fork's Actions workflow list that exactly one entry matches `.github/workflows/fork-stable-sync.yml` and that it is active.
Then run manual `preview` from `main` and confirm it makes no writes; keep `FORK_STABLE_SYNC_PUBLISH` unset or false until the nightly route is separately approved.

The candidate pull request stays draft, and the guarded manual workflow rechecks the exact head, base, tree, and candidate validation before updating `stable`.
This workflow does not change branch protection: a person with merge access could deliberately mark the draft ready and merge it through GitHub's ordinary interface.
Keep publication disabled until the host makes the nightly-only guard unavoidable; using the guarded workflow remains the approved route, but code alone cannot enforce that choice.
