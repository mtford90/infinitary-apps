# Bots

A bot is a standing agent the captain keeps: a name, a purpose, one runbook whose rules it follows, one memory folder in the personal workspace, the computer it lives on and, when chosen, a model.
It has one chat the captain reads and writes in, and Automation rules may run it.
It is not a second crew: every conversation of a bot is an ordinary task on its computer, and the work it hands on goes through the first mate.

## One owner

`Bots` (`src/core/bots/bots.ts`) over `BotStore` (`src/core/bots/botStore.ts`) is the only writer, built once on the home at start (`startHomeBots`, `src/core/bots/homeBots.ts`).
Its retry timer starts with the home's boot work, so a desktop update trial holds deliveries and retired chats until activation, and a home stopped mid-move starts none (`docs/fork-stable-sync.md`, `docs/devices.md`, "The stop").
The store keeps `bots/bots.json` under the profile, every bot with the task of its chat, the rules whose runs go to it, its open runs and the words still waiting for its chat, and one `bots/<id>/chat.jsonl` per bot, one chat line per row.
It needs no database migration ("Saved data" below).
A `bots.json` that cannot be read stays as it is: the list reads empty, and every change refuses with words saying so instead of writing over it.
A home move carries `bots/` with the rest of the first mate's record, and a computer that keeps a copy receives it (`RECORD_ROOTS`, `docs/devices.md`).

The `inf:bots:*` channels (`src/shared/channels/bots.ts`, reach `views`) are the door, here and on a computer or phone that controls this one.
`bots.list` and `bots.page` (`src/shared/reads.ts`) read them, and a change goes through one of three app action catalog lines (`src/shared/botActions.ts`), run by the dispatcher like every line (`docs/orchestrator-contract.md`, "App action catalog"):

- `bot-edit` adds or changes a bot, the first mate's when the captain asks for one, the same way as `automation-edit`.
  It refuses a computer the app does not know and a rule that does not exist, and naming a rule takes it from any other bot.
- `bot-delete` removes a bot and its chat on the captain's own words; its tasks stay on the record.
- `bot-message` sends words to a bot's chat, from the bot's page as the captain's, or from the first mate as its judgment of where the captain's words belong (`botMessageFrom` sets who sent them by the actor the dispatcher heard).

The first mate's prompt names no bot: it finds them through the catalog's lines and their current value.

## A bot's chat

A bot's chat is one task, filed when the first words reach a bot with no open chat: a read-only, when-ready task with no project, marked `internal_step` and `ongoing`, run on the bot's computer (`runs_on_ask`) and with the bot's model when it has one.
The captain's words are its user words; the first mate's arrive as its constraint, worded as passed on.
Later words go into the same conversation: the captain's as the Crewmate tab sends them, the first mate's as an internal steer.
Words sent before the chat's task has started wait in the bot's record and go out on the next try (`WAITING_RETRY_MS`), so a message is never lost to a queued start.
One delivery runs per bot at a time, and each message leaves the record only once the conversation took it, so none is told twice.
A chat closed for any reason is replaced by a new one on the next message, and words still waiting go to the new one.
A change to a bot's settings replaces its open chat, so the next words start one briefed with the settings as they are now.
The replaced chat stays the bot's, its reports still posting to the chat, until it is at rest - no turn running, nothing it already took left to read, no card awaiting a choice and no wait on anyone - then it closes (`Bots.retire`), so words it accepted are answered and a question it asked keeps its card, never dropped.
A chat's or a run's title is cut to a task title's room (`shortTaskTitle`); the bot's page and its brief keep the full names.

Every report of a bot's task becomes a chat line from the bot (`Bots.heard`), whatever its sort.

## Runs from a rule

A bot names the Automation rules whose runs go to it (`rules`).
When one runs, the Scheduler hands the run to the bot (`docs/automation.md`, "A rule that runs a bot"): `Bots.take` files it as a fresh when-ready task on the bot's computer, with the rule as its origin, so it is briefed with the rule's notes like any run's task, and takes no first mate turn.
Its goal carries the run as the first mate's scheduled wake words it (`NOTICE_WORDS.scheduled`): the rule's name, project, prompt, the events that set it off and their Only if, so handing a rule to a bot does not change what it asks.
A bot's runs go one at a time: every firing files a run of its own, which waits for the last one still open (`blockedBy`).
The run adds a line from the rule to the chat, and its report adds the bot's.
A run closes as answered once its report sorts as the bot row and leaves nothing for anyone: no check-back, no work still running, nobody waiting on it, no recovery under way, no card up and no wait on other work, even work the captain stopped (`ReportSortFacts`).
A report the sort holds on another row - one that asks the first mate, waits on work nobody started, owes a card or has a put-off card - keeps its run open, so the next run waits behind it.
A run waiting only on work the captain stopped stays open the same way, on the bot row, so it asks no one to start that work.
One that asks the first mate or the captain for something, or still has work running, stays open; the run stays the bot's until its close has gone through.

## What a bot is told

Every conversation of a bot, chat or run, carries the bot's rules as constraints (`botRules`, `src/core/bots/botBrief.ts`):

- who it is and its purpose;
- its runbook's skills by name, opened before anything else, which win on what it does;
- where its memory folder is, read in place on the home or through `infinitary-files-axi` from any other computer, since the personal workspace lives only where the first mate does;
- that it never edits the folder in place, and hands changed files back in its report's files beside `memory.json`, a list naming each file's path inside the folder;
- that its report posts to its chat and wakes nobody, that a card is only for the captain's choice or consent, that other work goes to the first mate through `needs_firstmate` or a follow-up, and that it names another bot in `needs_firstmate` to hand that bot something, since bots never write to each other.

The skills are the ones the crew's session stages for a task with no project on the bot's computer (`Runbooks.crewSkillsOf`, with personal runbooks unless that computer's policy turns them off); an on copy that replaces the runbook answers for it, and a skill whose name another on runbook's folder wins is not the runbook's.
Each task keeps the runbook and skills it was briefed with, and its session opens only while the crew still stages those skills as that runbook's (`Bots.checkServed`); otherwise its start is refused with words naming the runbook and skills.
A bot whose runbook serves no skill there is refused with words naming the runbook and computer, and a rule's run goes to the first mate as before while its bot's runbook serves none.

## Memory

The memory folder is a folder of the personal workspace, named relative to it.
A report that hands `memory.json` among its files has each file that list names written into the folder by the workspace's one writer and committed in one commit naming the bot and its task (`PersonalExtensions.saveFiles`).
The list carries each path as the bot wrote it, since a handed file's kept name is reduced to a safe name; each entry's file is matched to a handed file by that kept name.
The report is refused whole, with words the bot acts on, for a path that is empty, has a `.` or `..` part or is named twice, a listed file not handed, two handed files of one name, or a file that is not UTF-8 text; files the list does not name are left to their reader.
A run saves into the folder it was filed with, so a run under way keeps it when the bot's folder changes.
The save follows links on disk before it writes: the folder must resolve inside the workspace, each file's folder inside the memory folder, and a file that is itself a link, or whose path passes through a link even to somewhere inside the folder, is refused, since git stages no path beyond a link.
It also refuses the whole save before writing when two of its paths name one file, compared without case or Unicode form as a Mac's disk may, when one path needs another as a folder, or when a path lands on a folder or under a file already there.
The bot's page shows a memory folder that resolves outside the workspace as missing, reads a shown file only up to `BOT_MEMORY_SHOWN_BYTES`, and reads the chat's newest lines from the end of `chat.jsonl`.

## Whose turn

A bot's report sorts as `rule:bot` (`docs/report-sort.md`): it posted to the chat and wakes nobody, unless it declared `needs_firstmate`, filed follow-ups, or an earlier row holds it.
The idle ladder leaves a bot's tasks alone (`bypassesSupervision`), since a chat is meant to wait for the captain's next words.

## The Bots panel

`src/panels/bots/` is an app panel folder right under Tasks on the right rail, registered while a bot is saved (the `bots` gate, `appPanelGates`, `startGatedPanels`).
A row shows the bot's state (idle, working, or waiting for the captain), its name, its computer and how many cards wait for the captain; a click or Enter puts up the bot's page as a card on the stack.
The rows are one Tab stop with ↑ ↓ Home End inside it, and F6 brings focus to the panel.

## A bot's page

The bot's page (`cards/bot.tsx`) has three tabs, moved between with ← →:

- **Chat**: the chat's lines, oldest first, with the cards that wait for the captain under **Needs you**, each opening its task, and a message box whose Enter sends through `bot-message` (Shift+Enter is a new line).
- **Memory**: the memory folder's files and the one chosen, read-only, cut after `BOT_MEMORY_SHOWN_BYTES`.
- **Triggers**: the rules whose runs go to the bot, each opening its sheet in Settings → Automation, its webhook addresses with Copy address, Add webhook address, and Open Automation.

The tab and the file shown are the card's kept place.

## Webhook addresses

Under **Triggers**, Add webhook address opens the trusted Automation sheet for this bot. Turn on creates a dedicated rule, then Copy address and Revoke address are available there. The panel can point to this sheet but cannot activate a receiver or read the secret. Each address is independent. Revoke it before moving or removing its bot, or reassigning or deleting its rule.

`Webhooks` keeps the rule id and a random address id with the bot before asking its computer to open the address. `ComputerPort.at` reaches the same `WebhookDoor` here or through the paired helper's credential order. The computer generates the 32-byte key and serves HTTPS POST at `/hooks/<id>/<key>` over Tailscale Funnel on port 8443. Settings → Devices shows the helper's permission, not whether an address is live. No other port, private service or pairing listener is exposed. The last revocation closes the listener.

The receiver returns an empty 404 for an unknown address or incorrect key, 429 after 200 accepted calls in the preceding hour, and 202 only after saving the call. It keeps the initial 4,096 bytes of the body as UTF-8, dropping an incomplete final character. `Webhooks.look` fences the text as outside data before it reaches Automation. One call starts one run, never a first mate turn.

The home checks each enabled rule every minute. The receiver keeps calls while disconnected for at most 24 hours and returns them oldest first, one per look. A nonempty answer prompts another look at once. The next committed cursor acknowledges a call: its text is erased and only the timestamp and ids count towards the hourly limit. A first look on activation or resume starts at the current end. A paused rule is not a revocation: its address still accepts calls, but a resume skips them.

## Saved data

`bots/bots.json` is versioned (`v: 1`) and `bots/<id>/chat.jsonl` is append-only; an older build never reads either, so a profile that has them opens in an older build without bots (`docs/saved-data-compatibility.md`, "Bots").
