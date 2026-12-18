# The fork stable-tag sync

Repo rule: this page describes the fork-only update workflow; it changes no Infinitary app behavior.

The workflow `.github/workflows/fork-stable-sync.yml` runs only from `main` in `mtford90/infinitary-apps` and reads published bare stable tags from `infinitary-labs/infinitary-apps`.

Its selected candidate is the highest published, non-prerelease bare `vX.Y.Z`; its regression floor is the highest bare upstream tag already ancestral to fork `stable`, even if that tag is no longer a published release.

Manual `preview` checks the candidate without publishing a branch, pull request, check run, or stable ref update.

The read-only preview follows `LINUX_RUNNER` and falls back to hosted `ubuntu-24.04`; write-capable candidate, result, and merge jobs stay on hosted `ubuntu-24.04` to keep their workflow tokens there.

The scheduled and manual `publish` jobs remain disabled unless the repository variable `FORK_STABLE_SYNC_PUBLISH` is exactly `true`.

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
The fork update source-preparation command is `node scripts/prepare-fork-update.ts HANDOFF_JSON LOCAL_MIRROR SCRATCH_PARENT`.
It takes the saved successful producer output and a trusted local Git mirror, never a branch name or a remote URL.
It fetches only the recorded commit and checks that the tag name, stable base and peeled tag commit match the producer's provenance in that commit.
It verifies the stable base and peeled tag commit are its parents, then returns the detached scratch checkout and source pins as JSON.
If validation or checkout fails, it removes any incomplete checkout and returns no build source; the caller removes a successful checkout when finished.
The preparation command neither verifies a signed app nor stages or deploys one.
The packaged verifier is a separate consumer of the private artifact and its pinned version, digest and commit.
It stages an archive outside the running app, checks its digest, Developer ID team and bundle identifier, notarization, embedded source commit and universal executable, and discards a failed stage.
A packaged Mac fork reads its publisher from its own app metadata and its exact commit from the embedded source index.
The home and work processes both identify the fork by that publisher and commit, independently of the folder flavor.
A stamped fork never checks or offers the ordinary Mac release feed, even before its private driver or source identity is available.
It enables its private driver only after reading a valid embedded commit.
The fork checker offers Restart only after preparation and binds the verified artifact to the paired Mac identities and names shown beside it.
The local control echoes that token and the displayed names without refreshing the offer at the click; a stale pairing or changed list requires a new click.
A safe-save cancellation or timeout does not enter the activation trial; unlike an ordinary release, the fork checker never offers to cut running work to restart.
The status poll refreshes a fork offer on the installed update interval and keeps the version visible if a newer check fails.
A window beside a command asks that first mate to save without cutting at the deadline; if the first mate refuses the option, the window does not retry with an ordinary save.
The window saves and hands over that command's work only if the same service manager can restart the command.
If the owner stopped but the handoff failed, the driver disarms the trial before restarting that owner.
The packaged trial checks the exact bundle, version, embedded commit and profile format before running app startup.
It refuses a profile that already has an owner rather than launching beside that owner or restarting it.
The desktop trial holds boot work until the home connection opens and the launcher acknowledges a synced activation pointer.
The supervisor needs both the owner's exact release message and proof of exit before starting the trial; closing the release channel without that message cancels the trial.
The private artifact reader expects an owner-only `offer.json` with the version, commit and SHA-256 in the fork's update inbox.
The delivery side places the complete archive as an owner-only regular file named `<sha256>.zip` before renaming the receipt into place.
Only after durable home activation can the healthy home send those exact bytes to the paired Macs approved by the Restart click, even if a newer offer arrives.
An eligible Mac that missed that click can separately approve the retained build and its own restart in Devices; that approval never restarts the home or another Mac.
It does not publish the archive to a public feed or look up a newer source commit.
The installed fork starts the supervisor only after the verified Restart offer is accepted and work has saved.
Ordinary starts follow only the acknowledged bundle and recheck its signature and build identity before redirecting.
A pending trial holds ordinary starts while a recorded owner can still open or write the profile.
The launcher matches each owner's PID and kernel process birth time, so a later process using the same PID is not an owner.
After an abandoned trial, ordinary starts select the acknowledged bundle or use the hand-installed copy if no bundle was acknowledged.
The next profile owner replaces an abandoned ticket when arming another trial.
The packaged driver retains the acknowledged bundle and its immediate fallback and sweeps older stages when no trial is pending.
The disposable producer-to-preparation check advances local `stable` after saving the real merge command’s stdout and verifies the prepared checkout still contains the saved commit.
That check proves the local consumer contract, not live forge provenance or readiness to deploy.

No workflow changes branch protection or merge rules, and no automatic merge or upstream write is available; other stable updates retain the fork's existing host rules.

This stable-targeted change does not register the workflow.
A separate, narrowly scoped rollout must put this workflow, its selector, its required `ci.yml` and `journeys.yml` dispatch inputs, and their direct tests on `main`; do not enable unrelated workflows.

Verify registration in the fork's Actions workflow list: exactly one entry must match `.github/workflows/fork-stable-sync.yml` and its state must be active.
Then run manual `preview` from `main` and confirm it makes no writes; keep `FORK_STABLE_SYNC_PUBLISH` unset or false until that succeeds and the candidate route is separately approved.

The candidate pull request stays draft, and the guarded manual workflow rechecks the exact head, base, tree, and candidate validation before updating `stable`.
This workflow does not change branch protection: a person with merge access could deliberately mark the draft ready and merge it through GitHub's ordinary interface.
Keep publication disabled until the host makes the nightly-only guard unavoidable; using the guarded workflow remains the approved route, but code alone cannot enforce that choice.

## The alpha line

The fork's `alpha` branch holds the fork rebased onto an upstream alpha tag, one commit per fork feature or fix, each titled with its task key.
`stable` keeps the fork on the last stable tag and its rules; new fork changes still merge there.
Each rebase onto a newer alpha carries `stable`'s newer fork commits across and drops any commit upstream now covers.
`alpha` is pushed whole after the project's checks pass on it, since a rebase rewrites history that `stable`'s rules refuse.
The signed build of that line uses the alpha's version (`docs/fork-signed-build.md`).
