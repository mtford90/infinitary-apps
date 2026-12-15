Adds `inf:work:try-fork-update` so a paired home can order a signed fork worker to trial a private archive with a pinned digest, publisher, commit and version.
The worker fetches the ZIP at `/infinitary-fork-archive` with its paired TLS identity and the offer as the request body; only the armed device and exact offer get the archive.
Adds `inf:work:accept-fork-update` so the home can acknowledge the exact attempt and installed build.
The worker reports `forkTrialPending` in its hello while it needs acknowledgment. It keeps its prior copy on a welcome alone and takes no new work until the trial is acknowledged.
