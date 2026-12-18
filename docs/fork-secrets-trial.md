# Trying standing Secrets approvals on a Mac

This fork offers a separate local trial of standing Secrets approvals in Infinitary Dev.
Use a disposable credential and a disposable project; a standing approval gives an eligible program the selected credential and a project is not a sandbox.
Keep the release app and its data separate from the trial.

1. In the fork checkout, install its pinned Node and pnpm tooling, then run `pnpm install`.
2. Run `pnpm package:mac` yourself and open the resulting Infinitary Dev app.
   This command uses local signing material and may ask macOS for access; it does not use the release packaging configuration.
   See [Local code signing](local-code-signing.md) for its requirements and effects.
3. In Infinitary Dev, add an invented secret in Settings → Secrets, and turn on its suggestion preference.
4. In a disposable project, make an eligible request for that secret.
   Check that the card recommends the project choice without selecting it, then explicitly select it and confirm with macOS.
5. Submit a new request from that project and check that it runs without another secret approval.
   A request from another project still asks.
6. Remove the saved decision in Settings and check that a new request asks again.
   Alternatively, replace the credential and check that its saved grant and suggestion do not carry over.

Use the packaged Dev app for this trial rather than an isolated source launch: the isolated launcher is useful for disposable automated checks but does not exercise native Secrets custody.
Do not put a real credential into the disposable trial.
