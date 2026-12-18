# A terminal session for just the captain's part

The captain chose a standing terminal direction over the local opener on merge and plan steps, but only when the command needs their involvement.
The fleet-work text tells both personas to keep crew-only commands in crew shells and mark a directed handoff with `completion: { kind: "terminal", session: true }`.
The `emit_card` parameter `required_actions` owns the fields and the effect of the flag.
The operation's brief owns the preparation, consent and continuation checks, including how to link a Rex session on a saved Tailscale host.
The prompt grows by about 43 tokens and the field description shrinks by about 47 tokens per copy.

Served sentences altered (`node scripts/served-sentences.ts`, both personas):

1. Prompt, administrator step. Mark: dropped the unconditional “which the captain runs in their own terminal” and “never open a terminal” in favour of the directed session exception, retaining the local default, the ban on opening a local terminal or raising an administrator prompt from a crew shell, project rules, the unprivileged alternative and command and version pins.
2. `emit_card` · `required_actions`, fields. Mark: dropped the unconditional “which the card shows whole with Copy and Run in Terminal”; “completion.session true starts a crewmate instead of Copy and Run in Terminal.” The other fields and exit status stay.
3. `emit_card` · `required_actions`, merge. Mark: dropped “only the captain can” for the preparation and follow-through, not their input. “Merge grants no execution permission.”
4. Crewmate command `infinitary-card-axi emit` · `--required-actions`, fields and merge. Marks: dropped the same clauses as 2 and 3, from that same description.
