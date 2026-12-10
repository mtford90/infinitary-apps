# The fork stable-tag sync

Repo rule: this page describes the fork-only update workflow; it changes no Infinitary app behavior.

The workflow `.github/workflows/fork-stable-sync.yml` runs only from `main` in `mtford90/infinitary-apps` and reads published bare stable tags from `infinitary-labs/infinitary-apps`.

Its selected candidate is the highest published, non-prerelease bare `vX.Y.Z`; its regression floor is the highest bare upstream tag already ancestral to fork `stable`, even if that tag is no longer a published release.

Manual `preview` checks the candidate without publishing a branch, pull request, check run, or stable ref update.

The read-only preview follows `LINUX_RUNNER` and falls back to hosted `ubuntu-24.04`; write-capable candidate, result, and merge jobs stay on hosted `ubuntu-24.04` to keep their workflow tokens there.

The scheduled and manual `publish` jobs remain disabled unless the repository variable `FORK_STABLE_SYNC_PUBLISH` is exactly `true`.

Before setting that variable, confirm that the fork's Actions token policy permits the scoped `contents:write`, `pull-requests:write`, `actions:write`, and `checks:write` permissions, and run the read-only preview from `main`; the first publish run itself creates the bot-owned candidate PR.
The PR-creation permission is separate from dispatching the two named check workflows.

The publish job opens or reuses only a draft PR from a bot-owned `fork-stable-sync/` branch into `stable`; the PR records the full base, tag, peeled tag commit, and candidate commit SHAs.

After opening or reusing the draft PR, the publish job dispatches only `ci.yml` and `journeys.yml` on the candidate branch and pinned stable base, with a unique run key in each workflow title.
The result job waits for those keyed runs on the exact candidate SHA and branch, confirms the CI run completed its Linux build job, then records one PR-visible check with links to both runs; it reports success only when both workflows and that build pass and the current base, tag, ancestry, and PR merge tree still match.

The manual `merge` workflow requires the user to supply the exact candidate and stable-base SHAs; it checks bot ownership, draft state, tag pin, ancestry, the candidate result check, both pinned workflow-run identities, and the current PR merge tree before a compare-and-swap stable update.

The merge route writes the candidate merge commit itself, preserving the exact upstream tag as a parent; it records the landed stable SHA in the workflow result and never creates a public release artifact.

No workflow changes branch protection or merge rules, and no automatic merge or upstream write is available; other stable updates retain the fork's existing host rules.

This stable-targeted change does not register the workflow. A separate, narrowly scoped rollout must put this workflow, its selector, its required `ci.yml` and `journeys.yml` dispatch inputs, and their direct tests on `main`; do not enable unrelated workflows.

Verify registration in the fork's Actions workflow list: exactly one entry must match `.github/workflows/fork-stable-sync.yml` and its state must be active. Then run manual `preview` from `main` and confirm it makes no writes; keep `FORK_STABLE_SYNC_PUBLISH` unset or false until that succeeds and the candidate route is separately approved.

The candidate pull request stays draft, and the guarded manual workflow rechecks the exact head, base, tree, and candidate validation before updating `stable`. This workflow does not change branch protection: a person with merge access could deliberately mark the draft ready and merge it through GitHub's ordinary interface, so only the guarded workflow is an approved promotion route.
