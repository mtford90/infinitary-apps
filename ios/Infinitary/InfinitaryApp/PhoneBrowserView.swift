import InfinitaryKit
import SwiftUI
import UIKit

/// Who the words beside a task's page go to (docs/task-browser.md, "To"): the card the view opened from, the task's
/// crewmate, or the first mate, which hears the words and the places pointed at and never a picture of the page.
enum PhoneBrowserTo: Hashable { case card, crewmate, firstmate }

/// A note queued beside a task's page, with the picture it was marked on: the marks go out drawn on that picture, and
/// a send removes only the notes it carried.
struct PhoneQueuedNote: Identifiable {
    let id = UUID()
    let note: PhoneJSON
    let picture: UIImage
}

/// Which of the captain's input to a held page may still go: Return control and leaving the view end every input
/// queued before them, and none is taken while a Return is on its way. A class, so input already waiting reads the
/// view's latest word even after the view is gone.
@MainActor final class PhoneInputGate {
    var epoch = 0
    var returning = false
}

/// INFI-93's part 2 (docs/ios.md, "A task's page on the phone"): a task's page beside its card's thread. On an iPad the
/// page sits on the left and the column on the right; on an iPhone the page is full width and the column is a sheet over
/// its foot. The page is this phone's own copy when its address is https or an http address on Trusted web addresses,
/// and pictures of the computer's page otherwise, which the captain may take control of.
struct PhoneBrowserView: View {
    let session: ReadOnlySession
    let taskId: String
    /// The card the view opened from, which This card writes to; none from the task record's Browser line.
    let card: PhoneCard?
    /// The browser a card's door in control (`browser_control`) names: the view takes control of it once it reads that
    /// browser open, as the computer's press does. None for an ordinary door or the record's line, which open to watch.
    var takes: (session: String, generation: Int)? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var fact: PhoneBrowserFact?
    @State private var read = false
    @State private var showComputer = false
    @State private var picture: UIImage?
    @State private var frameSize: (width: Int, height: Int)?
    @State private var watching: Bool?
    /// The page area's last size, which the computer's page takes once a watch begins and again as the area changes.
    @State private var area: (width: Int, height: Int)?
    /// The captain's input to the held page, sent one after another so a press's release never passes the next press.
    @State private var inputChain: Task<Void, Never>?
    @State private var inputGate = PhoneInputGate()
    @State private var took = false
    @State private var direct = PhoneDirectPageModel()
    @State private var to: PhoneBrowserTo = .crewmate
    @State private var words = ""
    @State private var notes: [PhoneQueuedNote] = []
    @State private var pointAt = false
    @State private var held: UIImage?
    @State private var pick: PhoneJSON?
    @State private var comment = ""
    @State private var problem: String?
    @State private var sending = false
    @State private var typing = false
    @State private var crew: PhoneCrew?
    @State private var detent: PresentationDetent = .height(200)
    /// The stop the keyboard's ring is on (docs/keyboard.md, "A new feature"); none until a key moves it.
    @State private var ring: String?
    @FocusState private var fieldFocused: Bool

    private var computer: String { fact?.computer ?? session.mac.name }
    private var wide: Bool { sizeClass == .regular }
    /// The phone's own copy, when the rule allows it and the captain has not asked for the computer's page. A sign-in
    /// happens on the computer, so while one is asked for the view shows the computer's page and the copy takes nothing.
    private var directURL: URL? {
        guard let fact, fact.open, !showComputer, !fact.asksSignIn,
              case .direct(let url) = PhoneBrowserSource.of(fact.url, trusted: PhoneTrustedOrigins.saved(in: .standard),
                                                             tailnetReachable: false) else { return nil }
        return url
    }
    private var canDirect: Bool {
        guard let fact, fact.open, !fact.asksSignIn else { return false }
        if case .direct = PhoneBrowserSource.of(fact.url, trusted: PhoneTrustedOrigins.saved(in: .standard), tailnetReachable: false) { return true }
        return false
    }

    var body: some View {
        VStack(spacing: 0) {
            bar
            Divider()
            if wide {
                HStack(spacing: 0) {
                    page
                    Divider()
                    column.frame(width: 360)
                }
            } else {
                page.padding(.bottom, 200)
            }
        }
        .background(PhoneTheme.background)
        // Tab and the arrows walk the bar's controls, the To switch and the field; Return or Space presses the ringed
        // one, the left and right arrows step To, and Esc is Done's. The keys go to the page while the captain types
        // there, and to a field while it holds the keyboard.
        .background {
            PhoneBrowsingKeys(active: !typing, returnOpens: true, keys: [.left, .right, .up, .down, .next, .open],
                              yieldsToTextInput: true, handle: key)
                .frame(width: 0, height: 0).accessibilityHidden(true)
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("browser-view")
        .sheet(isPresented: .constant(!wide)) {
            column
                .presentationDetents([.height(200), .medium, .large], selection: $detent)
                .presentationBackgroundInteraction(.enabled(upThrough: .medium))
                .interactiveDismissDisabled()
        }
        .task {
            if card == nil { to = .crewmate } else { to = .card }
            if let card { try? await session.readThread(card.id) }
            crew = try? await session.readCrew(taskId, holding: nil)
        }
        .task {
            while !Task.isCancelled {
                await readFact()
                try? await Task.sleep(for: .seconds(2))
            }
        }
        // A drop ends every watch, so each welcome that names the view watches again.
        .task(id: "\(session.browserWelcomes)|\(directURL == nil)|\(fact?.open == true)") { await watch() }
        .onDisappear { inputGate.epoch += 1; session.unwatchBrowser(taskId) }
    }

    // MARK: The bar over the page

    private var bar: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            HStack(spacing: PhoneTheme.space3) {
                Button(PhoneMessages.phoneCommonDone()) { dismiss() }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize().accessibilityIdentifier("browser-done")
                    .keyboardShortcut(.cancelAction).phoneStop("browser-done", PhoneStopRing(at: ring), outset: 3)
                VStack(alignment: .leading, spacing: 2) {
                    Text(fact?.site ?? "").font(PhoneFont.mono).foregroundStyle(PhoneTheme.text).lineLimit(1)
                    Text(sourceWords).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary).lineLimit(2)
                        .accessibilityIdentifier("browser-source")
                }
                Spacer(minLength: 0)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: PhoneTheme.space2) { controls }
            }
        }
        .padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space2)
    }

    private var sourceWords: String {
        guard let fact else { return read ? PhoneMessages.phoneBrowserNone(computer: computer) : "" }
        if !fact.open { return PhoneMessages.phoneBrowserStopped() }
        return directURL != nil ? PhoneMessages.phoneBrowserOnPhone() : PhoneMessages.phoneBrowserPictures(computer: computer)
    }

    @ViewBuilder private var controls: some View {
        if let fact, fact.open {
            if directURL != nil {
                Button(PhoneMessages.phoneBrowserShowComputer(computer: computer)) { leavePointAt(); showComputer = true }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize().accessibilityIdentifier("browser-show-computer")
                    .phoneStop("browser-show-computer", PhoneStopRing(at: ring), outset: 3)
            } else {
                if canDirect && !fact.heldByCaptain {
                    Button(PhoneMessages.phoneBrowserShowPhone()) { leavePointAt(); showComputer = false }
                        .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize().accessibilityIdentifier("browser-show-phone")
                        .phoneStop("browser-show-phone", PhoneStopRing(at: ring), outset: 3)
                }
                if fact.heldByCaptain {
                    Button(PhoneMessages.phoneBrowserReturnControl()) { hand(.browserReturn) }
                        .buttonStyle(PhoneChoiceStyle(.primary)).fixedSize().accessibilityIdentifier("browser-return")
                        .phoneStop("browser-return", PhoneStopRing(at: ring), outset: 3)
                    if fact.takesInput {
                        Button(PhoneMessages.phoneBrowserKeyboard()) { typing.toggle() }
                            .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize().accessibilityIdentifier("browser-keyboard")
                            .phoneStop("browser-keyboard", PhoneStopRing(at: ring), outset: 3)
                    }
                } else if !fact.asksSignIn {
                    Button(PhoneMessages.phoneBrowserTakeControl()) { hand(.browserTake) }
                        .buttonStyle(PhoneChoiceStyle(.primary)).fixedSize().accessibilityIdentifier("browser-take")
                        .phoneStop("browser-take", PhoneStopRing(at: ring), outset: 3)
                }
            }
            if !fact.asksSignIn, directURL != nil || picture != nil {
                Toggle(PhoneMessages.phoneBrowserPointAt(), isOn: Binding(get: { pointAt }, set: { on in on ? startPointAt() : leavePointAt() }))
                    .toggleStyle(.button).tint(PhoneTheme.accent).fixedSize().accessibilityIdentifier("browser-point-at")
                    .phoneStop("browser-point-at", PhoneStopRing(at: ring), outset: 3)
            }
        }
    }

    // MARK: The page

    @ViewBuilder private var page: some View {
        ZStack(alignment: .top) {
            if let url = directURL {
                PhoneDirectPage(url: url, model: direct).accessibilityIdentifier("browser-direct-page")
            } else if let picture, let frameSize {
                PhoneWatchedPicture(picture: picture, pageSize: frameSize, live: fact?.takesInput == true && !pointAt,
                                    tap: { x, y in send(PhoneBrowserInput.tap(x: x, y: y)) },
                                    scroll: { x, y, dx, dy in send([PhoneBrowserInput.wheel(x: x, y: y, deltaX: dx, deltaY: dy)]) })
                    .accessibilityIdentifier("browser-pictures")
            } else {
                Text(fact?.open == true && watching != false ? PhoneMessages.phoneBrowserWaiting() : sourceWords)
                    .font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary).padding(PhoneTheme.space5)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            // A sign-in comes first: the held picture waits under it, with its marks and unsent notes kept.
            if pointAt, let held, fact?.asksSignIn != true {
                PhoneHeldPicture(picture: held, marks: marks(on: held), pick: pickSpot, mark: mark).accessibilityIdentifier("browser-held")
            }
            if typing, fact?.takesInput == true {
                PhoneBrowserTyping(active: typing) { keys in send(keys) }.frame(width: 1, height: 1).opacity(0.01)
            }
            if let line = pageLine {
                Text(line).font(PhoneFont.caption).foregroundStyle(PhoneTheme.text).padding(PhoneTheme.space2)
                    .background(PhoneTheme.surface, in: RoundedRectangle(cornerRadius: PhoneTheme.controlRadius))
                    .padding(PhoneTheme.space2).accessibilityIdentifier("browser-page-line")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size in sizeTo(size) }
    }

    /// What the page area says over the page: a refused download or address of the copy, how to mark, or what the
    /// captain's watching allows.
    private var pageLine: String? {
        // A sign-in happens on the computer whoever holds the page, so its line comes before any other.
        if let fact, fact.open, fact.asksSignIn { return PhoneMessages.phoneBrowserSignInOn(computer: computer) }
        if pointAt { return held == nil ? nil : PhoneMessages.phoneBrowserPointHint() }
        if directURL != nil { return direct.refusal }
        guard let fact, fact.open, picture != nil else { return nil }
        return fact.heldByCaptain ? nil : PhoneMessages.phoneBrowserWatching()
    }

    // MARK: The column beside the page

    private var column: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space3) {
            if let card { Text(card.title).font(PhoneFont.headline).foregroundStyle(PhoneTheme.text).lineLimit(2) }
            Picker(PhoneMessages.phoneBrowserTo(), selection: $to) {
                if card != nil { Text(PhoneMessages.phoneBrowserToCard()).tag(PhoneBrowserTo.card) }
                Text(PhoneMessages.phoneBrowserToCrewmate()).tag(PhoneBrowserTo.crewmate)
                Text(PhoneMessages.phoneBrowserToFirstmate()).tag(PhoneBrowserTo.firstmate)
            }.pickerStyle(.segmented).accessibilityIdentifier("browser-to")
                .phoneStop("browser-to", PhoneStopRing(at: ring), outset: 3)
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneTheme.space3) {
                    switch to {
                    case .card:
                        if let card { PhoneCardThread(messages: session.threads[card.id]?["messages"].list ?? [], working: false) }
                    case .crewmate:
                        Text(PhoneMessages.phoneBrowserCrewmateAbout()).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    case .firstmate:
                        Text(PhoneMessages.phoneBrowserFirstmateAbout()).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }.accessibilityIdentifier("browser-thread")
            queued
            if pick != nil { noteEditor }
            field
            if let problem {
                Text(problem).font(PhoneFont.caption).foregroundStyle(PhoneTheme.warning).accessibilityIdentifier("browser-problem")
            }
        }
        .padding(PhoneTheme.space4)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(PhoneTheme.background)
        .accessibilityElement(children: .contain).accessibilityIdentifier("browser-column")
    }

    @ViewBuilder private var queued: some View {
        ForEach(Array(notes.enumerated()), id: \.element.id) { index, queued in
            let note = queued.note
            HStack(alignment: .firstTextBaseline, spacing: PhoneTheme.space2) {
                Text("\(index + 1)").font(PhoneFont.mono).foregroundStyle(PhoneTheme.accent)
                VStack(alignment: .leading, spacing: 2) {
                    Text(PhoneCardNotes.label(note)).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary).lineLimit(1)
                    Text(note["comment"].text.flatMap { $0.isEmpty ? nil : $0 } ?? PhoneCardWords.emptyNote)
                        .font(PhoneFont.callout).foregroundStyle(PhoneTheme.text)
                }
                Spacer(minLength: 0)
                Button { notes.removeAll { $0.id == queued.id } } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(PhoneTheme.secondary)
                }.accessibilityLabel(PhoneMessages.phoneBrowserNoteRemove()).accessibilityIdentifier("browser-note-remove-\(index + 1)")
            }.accessibilityElement(children: .combine).accessibilityIdentifier("browser-note-\(index + 1)")
        }
    }

    private var noteEditor: some View {
        HStack(spacing: PhoneTheme.space2) {
            TextField(PhoneMessages.phoneBrowserNoteComment(), text: $comment)
                .textFieldStyle(.roundedBorder).font(PhoneFont.callout).onSubmit(queueNote)
                .accessibilityIdentifier("browser-note-comment")
            Button(PhoneMessages.phoneBrowserNoteAdd(), action: queueNote)
                .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize().accessibilityIdentifier("browser-note-add")
        }
    }

    private var field: some View {
        let empty = words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && notes.isEmpty
        return HStack(alignment: .bottom, spacing: PhoneTheme.space2) {
            TextField(fieldWords, text: $words, axis: .vertical)
                .lineLimit(1...4).font(PhoneFont.callout).focused($fieldFocused)
                .padding(.horizontal, PhoneTheme.space3).padding(.vertical, PhoneTheme.space2)
                .background(PhoneTheme.surface, in: RoundedRectangle(cornerRadius: PhoneTheme.controlRadius))
                .accessibilityIdentifier("browser-field")
                .phoneStop("browser-field", PhoneStopRing(at: ring), outset: 2)
            Button(sending ? PhoneMessages.phoneCommonSending() : PhoneMessages.phoneCommonSend(), action: sendWords)
                .buttonStyle(PhoneChoiceStyle(.primary)).fixedSize().disabled(sending || empty)
                .keyboardShortcut(.return, modifiers: .command).accessibilityIdentifier("browser-send")
        }
    }

    private var fieldWords: String {
        switch to {
        case .card: PhoneMessages.phoneBrowserFieldCard()
        case .crewmate: PhoneMessages.phoneBrowserFieldCrewmate()
        case .firstmate: PhoneMessages.phoneBrowserFieldFirstmate()
        }
    }

    // MARK: Keys

    /// The keyboard's stops, in the order they read: the bar's controls as they show, the To switch and the field.
    private var stops: [String] {
        var list = ["browser-done"]
        if let fact, fact.open {
            if directURL != nil { list.append("browser-show-computer") } else {
                if canDirect && !fact.heldByCaptain { list.append("browser-show-phone") }
                if fact.heldByCaptain { list += fact.takesInput ? ["browser-return", "browser-keyboard"] : ["browser-return"] }
                else if !fact.asksSignIn { list.append("browser-take") }
            }
            if !fact.asksSignIn, directURL != nil || picture != nil { list.append("browser-point-at") }
        }
        return list + ["browser-to", "browser-field"]
    }

    private var targets: [PhoneBrowserTo] { (card == nil ? [] : [.card]) + [.crewmate, .firstmate] }

    private func key(_ key: PhoneBrowsingKeys.Key) {
        let list = stops
        let at = ring.flatMap { list.firstIndex(of: $0) }
        switch key {
        case .up: ring = list[max((at ?? 1) - 1, 0)]
        case .down: ring = list[at.map { min($0 + 1, list.count - 1) } ?? 0]
        case .next: ring = list[at.map { ($0 + 1) % list.count } ?? 0]
        case .left, .right:
            guard ring == "browser-to", let now = targets.firstIndex(of: to) else { return }
            let step = (key == .right) == (UIApplication.shared.userInterfaceLayoutDirection == .leftToRight) ? 1 : -1
            to = targets[min(max(now + step, 0), targets.count - 1)]
        case .open: if let ring { press(ring) }
        case .stop: break
        }
    }

    private func press(_ stop: String) {
        switch stop {
        case "browser-done": dismiss()
        case "browser-show-computer": leavePointAt(); showComputer = true
        case "browser-show-phone": leavePointAt(); showComputer = false
        case "browser-take": hand(.browserTake)
        case "browser-return": hand(.browserReturn)
        case "browser-keyboard": typing.toggle()
        case "browser-point-at": if pointAt { leavePointAt() } else { startPointAt() }
        case "browser-field": fieldFocused = true
        default: break
        }
    }

    // MARK: Reading and watching

    private func readFact() async {
        guard let detail: PhoneJSON = try? await session.request(.detail, args: [taskId]) else { return }
        fact = PhoneBrowserFact(detail["browser"])
        read = true
        if fact?.takesInput != true { typing = false }
        // A door in control shows the computer's page it names, held already or not, and takes that browser once.
        if let takes, !took, let fact, fact.open, fact.session == takes.session, fact.generation == takes.generation {
            took = true
            showComputer = true
            if !fact.heldByCaptain, !fact.own, !fact.asksSignIn { hand(.browserTake) }
        }
    }

    private func watch() async {
        guard session.homeShowsBrowsers, fact?.open == true, directURL == nil else {
            session.unwatchBrowser(taskId); picture = nil; watching = nil
            return
        }
        do {
            watching = try await session.watchBrowser(taskId) { frame in
                guard let image = UIImage(data: frame.data) else { return }
                picture = image
                frameSize = (frame.width, frame.height)
            }
        } catch { watching = false }
        // The computer keeps a viewer's size only once it watches, so each watch sends the area's last size.
        if watching == true { sendSize() }
    }

    /// The computer's page takes the size of the phone's page area, in points, inside the browser's own limits.
    private func sizeTo(_ size: CGSize) {
        guard size.width > 0, size.height > 0 else { return }
        area = (Int(min(max(size.width.rounded(), 320), 3840)), Int(min(max(size.height.rounded(), 240), 2400)))
        if watching == true { sendSize() }
    }

    private func sendSize() {
        guard directURL == nil, let area else { return }
        Task { let _: PhoneAnswer? = try? await session.request(.browserSize, args: [taskId, ["width": area.width, "height": area.height]]) }
    }

    // MARK: Control

    private func hand(_ channel: PhoneRequest) {
        // Input still queued when the captain gives the page back goes nowhere, and none is taken until it is back; a
        // second press while one Return is on its way does nothing, so only that Return ends the wait.
        let returning = channel == .browserReturn
        guard let fact, !(returning && inputGate.returning) else { return }
        problem = nil
        if returning { inputGate.epoch += 1; inputGate.returning = true }
        Task {
            defer { if returning { inputGate.returning = false } }
            do {
                let answer: PhoneAnswer = try await session.request(channel, args: [taskId, fact.handle])
                try answer.accepted()
                await readFact()
            } catch { problem = error.localizedDescription }
        }
    }

    /// The captain's input, in order; the computer refuses it unless the captain holds the page, and the view sends
    /// none then.
    private func send(_ inputs: [[String: Any]]) {
        guard fact?.takesInput == true, !pointAt, !inputGate.returning else { return }
        let before = inputChain, gate = inputGate, epoch = gate.epoch
        inputChain = Task {
            await before?.value
            for input in inputs {
                // Control can end while earlier input waits: each input checks it again as it goes.
                guard gate.epoch == epoch, !gate.returning, fact?.takesInput == true, !pointAt else { return }
                do {
                    let answer: PhoneAnswer = try await session.request(.browserInput, args: [taskId, input])
                    try answer.accepted()
                } catch { problem = error.localizedDescription; return }
            }
        }
    }

    // MARK: Point at

    private func startPointAt() {
        problem = nil
        if directURL != nil {
            direct.snapshot { image in
                guard let image else { return }
                held = image; pointAt = true
            }
        } else if let picture {
            held = picture; pointAt = true
        }
    }

    private func leavePointAt() {
        pointAt = false; held = nil; pick = nil; comment = ""
    }

    /// The spot touched on the held picture, in its pixels, as a note being written.
    private func pickSpot(_ x: Double, _ y: Double) {
        guard let held, let fact else { return }
        let size = PhoneMarkedPicture.pixels(held)
        let url = directURL != nil ? (direct.address ?? fact.url) : fact.url
        let title = directURL != nil ? (direct.title ?? fact.title) : fact.title
        pick = PhoneBrowserNote.note(url: url, title: title, spot: (x, y), picture: size)
        comment = ""
        if !wide { detent = .medium }
    }

    private var mark: (x: Double, y: Double)? {
        guard let box = pick?["place"]["box"], let x = box["x"].numeric, let y = box["y"].numeric else { return nil }
        return (x, y)
    }

    private func queueNote() {
        guard let note = pick, let held else { return }
        notes.append(PhoneQueuedNote(note: PhoneBrowserNote.commented(note, comment), picture: held))
        pick = nil; comment = ""
    }

    /// The marks of `queue` on one held picture, numbered in that queue's order.
    private func marks(on image: UIImage, in queue: [PhoneQueuedNote]? = nil) -> [(number: Int, x: Double, y: Double)] {
        (queue ?? notes).enumerated().compactMap { index, queued in
            guard queued.picture === image, let x = queued.note["place"]["box"]["x"].numeric,
                  let y = queued.note["place"]["box"]["y"].numeric else { return nil }
            return (index + 1, x, y)
        }
    }

    // MARK: Sending

    private func sendWords() {
        let text = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sending, !text.isEmpty || !notes.isEmpty else { return }
        let taken = notes, queued = taken.map(\.note)
        sending = true; problem = nil
        Task {
            defer { sending = false }
            do {
                switch to {
                case .card:
                    guard let card else { return }
                    var payload: [String: PhoneJSON] = ["text": .string(text)]
                    if !queued.isEmpty { payload["notes"] = .array(queued) }
                    let photos = try markedPhotos(taken)
                    if !photos.isEmpty { payload["images"] = .array(photos.map { .object($0.wire.mapValues(PhoneJSON.string)) }) }
                    if let focus = session.projectFocus { payload["focusedProjectId"] = .string(focus) }
                    _ = try await session.change(.reply(card: card.id, text: PhoneCardNotes.sendingText(text, queued),
                                                        before: PhoneIntentLedger.captainMessages(session.threads[card.id])),
                                                 .reply, [.string(card.id), .object(payload)])
                case .crewmate:
                    var carried: [String: Any] = [:]
                    if !queued.isEmpty { carried["notes"] = try queued.map { try $0.foundation } }
                    let photos = try markedPhotos(taken)
                    if !photos.isEmpty { carried["images"] = photos.map(\.wire) }
                    var args: [Any] = [taskId, text]
                    if !carried.isEmpty { args.append(carried) }
                    try await session.change(.steer(task: taskId, text: text, before: PhoneIntentLedger.captainSteers(crew.map(session.shown))),
                                             .steer, args: args)
                case .firstmate:
                    // The marks go as their lines alone: no picture of the page goes to the first mate.
                    let lines = queued.isEmpty ? [] : [""] + PhoneBrowserNote.firstmateLines(queued, emptyNote: PhoneCardWords.emptyNote)
                    let message = ([text] + lines).joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
                    var payload: [String: Any] = ["text": message, "taskId": taskId]
                    if let focus = session.projectFocus { payload["focusedProjectId"] = focus }
                    try await session.change(.send(text: message, before: PhoneTurnMark(session.lastTurn)), .converse, args: [payload])
                }
                if words.trimmingCharacters(in: .whitespacesAndNewlines) == text { words = "" }
                // Only the notes this send carried go; one queued or removed meanwhile stays as the captain left it, and a
                // mark still being written keeps Point at open.
                notes.removeAll { note in taken.contains { $0.id == note.id } }
                if pick == nil { leavePointAt() }
            } catch { problem = (error as? LocalizedError)?.errorDescription ?? PhoneMessages.phoneBrowserNotSent() }
        }
    }

    /// One picture per held picture the sent notes were marked on, their marks drawn and numbered as they are sent.
    private func markedPhotos(_ taken: [PhoneQueuedNote]) throws -> [PhonePhoto] {
        var seen: [UIImage] = []
        for queued in taken where !seen.contains(where: { $0 === queued.picture }) { seen.append(queued.picture) }
        return try seen.map { try PhonePhoto(image: PhoneMarkedPicture.draw($0, marks: marks(on: $0, in: taken))) }
    }
}

/// The computer's page as its pictures show it, fitted to the width at the top. While the captain holds it a tap clicks
/// there and a drag scrolls it; otherwise a touch sends nothing.
struct PhoneWatchedPicture: View {
    let picture: UIImage
    let pageSize: (width: Int, height: Int)
    let live: Bool
    let tap: (Double, Double) -> Void
    let scroll: (Double, Double, Double, Double) -> Void
    @State private var dragged: CGSize = .zero

    var body: some View {
        GeometryReader { geometry in
            let shown = Self.shown(pageSize, in: geometry.size)
            // The touches belong to the fitted picture alone, so the margins beside it never reach the page's edges.
            Image(uiImage: picture).resizable().interpolation(.medium)
                .frame(width: shown.width, height: shown.height)
                .contentShape(Rectangle())
                .gesture(SpatialTapGesture().onEnded { value in
                    guard live else { return }
                    let point = pagePoint(value.location, shown: shown)
                    tap(point.x, point.y)
                }, including: live ? .all : .subviews)
                .simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { value in
                    guard live else { return }
                    let step = CGSize(width: value.translation.width - dragged.width, height: value.translation.height - dragged.height)
                    dragged = value.translation
                    let point = pagePoint(value.startLocation, shown: shown)
                    let scale = Double(pageSize.width) / max(shown.width, 1)
                    scroll(point.x, point.y, -step.width * scale, -step.height * scale)
                }.onEnded { _ in dragged = .zero }, including: live ? .all : .subviews)
                .frame(maxWidth: .infinity, alignment: .center)
        }
    }

    static func shown(_ page: (width: Int, height: Int), in area: CGSize) -> CGSize {
        let scale = min(area.width / CGFloat(max(page.width, 1)), area.height / CGFloat(max(page.height, 1)))
        return CGSize(width: CGFloat(page.width) * scale, height: CGFloat(page.height) * scale)
    }

    private func pagePoint(_ location: CGPoint, shown: CGSize) -> (x: Double, y: Double) {
        PhoneBrowserInput.pagePoint(x: location.x, y: location.y, shown: (shown.width, shown.height), page: pageSize)
    }
}

/// The picture Point at holds, over the page, with the queued marks and the one being written; a tap marks a spot.
struct PhoneHeldPicture: View {
    let picture: UIImage
    let marks: [(number: Int, x: Double, y: Double)]
    let pick: (Double, Double) -> Void
    let mark: (x: Double, y: Double)?

    var body: some View {
        GeometryReader { geometry in
            let pixels = PhoneMarkedPicture.pixels(picture)
            let shown = PhoneWatchedPicture.shown(pixels, in: geometry.size)
            let left = (geometry.size.width - shown.width) / 2
            let scale = shown.width / CGFloat(max(pixels.width, 1))
            ZStack(alignment: .topLeading) {
                Image(uiImage: picture).resizable().frame(width: shown.width, height: shown.height)
                ForEach(marks, id: \.number) { item in
                    PhoneMarkDot(number: "\(item.number)").position(x: item.x * scale, y: item.y * scale)
                }
                if let mark { PhoneMarkDot(number: "").position(x: mark.x * scale, y: mark.y * scale) }
            }
            .frame(width: shown.width, height: shown.height)
            .contentShape(Rectangle())
            .onTapGesture(coordinateSpace: .local) { location in pick(location.x / scale, location.y / scale) }
            .offset(x: left)
            .accessibilityElement(children: .contain).accessibilityIdentifier("browser-held-picture")
        }
        .background(PhoneTheme.background)
    }
}

private struct PhoneMarkDot: View {
    let number: String
    var body: some View {
        Text(number).font(PhoneFont.micro).foregroundStyle(.white)
            .frame(width: 22, height: 22).background(PhoneTheme.accent, in: Circle())
            .overlay { Circle().strokeBorder(.white, lineWidth: 2) }
    }
}

/// A held picture with its marks drawn on it, the copy that goes to the crewmate or the card: each spot a numbered
/// ring, the number in the queue's order, as the computer's marked pictures read.
enum PhoneMarkedPicture {
    static func pixels(_ image: UIImage) -> (width: Int, height: Int) {
        if let cg = image.cgImage { return (cg.width, cg.height) }
        return (Int(image.size.width * image.scale), Int(image.size.height * image.scale))
    }

    static func draw(_ image: UIImage, marks: [(number: Int, x: Double, y: Double)]) -> UIImage {
        let size = pixels(image)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let side = max(28, Double(min(size.width, size.height)) / 18)
        return UIGraphicsImageRenderer(size: CGSize(width: size.width, height: size.height), format: format).image { context in
            image.draw(in: CGRect(x: 0, y: 0, width: size.width, height: size.height))
            for mark in marks {
                let ring = CGRect(x: mark.x - side / 2, y: mark.y - side / 2, width: side, height: side)
                UIColor(PhoneTheme.accent).setFill()
                context.cgContext.fillEllipse(in: ring)
                UIColor.white.setStroke()
                context.cgContext.setLineWidth(side / 10)
                context.cgContext.strokeEllipse(in: ring.insetBy(dx: side / 20, dy: side / 20))
                let words = NSAttributedString(string: "\(mark.number)", attributes: [
                    .font: UIFont.systemFont(ofSize: side * 0.55, weight: .bold), .foregroundColor: UIColor.white,
                ])
                let fits = words.size()
                words.draw(at: CGPoint(x: mark.x - fits.width / 2, y: mark.y - fits.height / 2))
            }
        }
    }
}

/// Keys typed while the captain holds the page, from the on-screen keyboard or one attached: each character goes to
/// the page as it is typed, and the delete key as Backspace.
struct PhoneBrowserTyping: UIViewRepresentable {
    let active: Bool
    let keys: ([[String: Any]]) -> Void

    final class Field: UIView, UIKeyInput {
        var keys: (([[String: Any]]) -> Void)?
        override var canBecomeFirstResponder: Bool { true }
        var hasText: Bool { false }
        var autocorrectionType: UITextAutocorrectionType = .no
        var autocapitalizationType: UITextAutocapitalizationType = .none
        var spellCheckingType: UITextSpellCheckingType = .no
        func insertText(_ text: String) { keys?(PhoneBrowserInput.typed(text)) }
        func deleteBackward() { keys?(PhoneBrowserInput.backspace) }
    }

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.accessibilityIdentifier = "browser-typing"
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        field.keys = keys
        DispatchQueue.main.async {
            if active, !field.isFirstResponder { field.becomeFirstResponder() }
            if !active, field.isFirstResponder { field.resignFirstResponder() }
        }
    }

    static func dismantleUIView(_ field: Field, coordinator: ()) { field.resignFirstResponder() }
}

/// INFI-93's part 2: the task record's Browser line, as the Mac's record draws it: the page's site, who is driving,
/// and Open, which shows the Browser view with no card beside it. The record presents that view from its own root:
/// this line sits in the record's lazy stack, which rebuilds its rows while the view's keyboard comes up, and a view
/// presented from a rebuilt row starts over, dropping the picture held for Point at and the mark being written.
struct PhoneRecordBrowserLine: View {
    let session: ReadOnlySession
    let task: PhoneTask
    let open: () -> Void
    @State private var line: (site: String?, words: String)?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: PhoneTheme.space2) {
            if let line {
                Text("\(Text(line.site ?? "").font(PhoneFont.mono).foregroundStyle(PhoneTheme.text))\(line.site == nil ? "" : " · ")\(line.words)")
                    .lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
            } else { Spacer(minLength: 0) }
            Button(PhoneMessages.phoneRecordBrowserOpen(), action: open)
                .font(PhoneFont.callout).foregroundStyle(PhoneTheme.accent).frame(minHeight: 44)
                .accessibilityIdentifier("task-record-browser-open")
        }
        .task(id: PhoneRecord.browserLineRead(task)) {
            guard let detail: PhoneJSON = try? await session.request(.detail, args: [task.id]), detail["browser"] != .null else { return }
            line = PhoneBrowserStrip.line(detail)
        }
    }
}
