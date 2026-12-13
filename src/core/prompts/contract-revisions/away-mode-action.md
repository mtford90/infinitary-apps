# Away mode as a catalog action

From INFI-119: the captain asked for a mode that lets the crew use the first mate's own computer heavily while they are away, ending by itself when they are back.

- Home: the action catalog (`src/shared/actions.ts`), as `app_change`'s `away-mode` action and its `app_state` line.
- Change: `app_change` gains the action `away-mode` with value `{ on }`, tier `asked`: the first mate turns it on or off when the captain asks, such as from a phone while away from the computer.
  Its `app_state` line says that while it is on and nobody is at the first mate's own computer, that computer's heavy-run line keeps up to three busy runs going at once however busy its processors are, memory permitting, a long-lived idle run not counting, and that the mode ends by itself the first time someone is back after being away.
- Fixed context cost: a few tokens for one more name in `app_change`'s action list; the line itself is read through `app_state` on demand.
