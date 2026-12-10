import InfinitaryKit
import SwiftUI

/// Reach <name> at another address, inside the computer's own row on Settings' Your computer page while it is out of
/// reach (docs/ios.md, "Moving the first mate"), under the out-of-reach line it answers. As a computer's window offers it
/// under its Controlling row, a link opens a field and Try it in the row: the typed address is dialed once, pinned to
/// the kept key, and kept first only when that computer answered there. Escape or Cancel closes the field and gives
/// focus back to the link.
struct PhoneReachAnother: View {
    let session: ReadOnlySession
    /// The page's keyboard focus, so the arrows reach the link as they reach the page's other rows.
    var focus: FocusState<String?>.Binding
    /// Moves the page's focus by one row from the link, down for 1 and up for -1.
    var step: (Int) -> Void = { _ in }
    @State private var open = false
    @State private var typed = ""
    @State private var trying = false
    @State private var said: (text: String, reached: Bool)?
    @FocusState private var typing: Bool
    /// How many more times the link asks for the focus back after the field closed: zero once focus moves elsewhere.
    @State private var linkTakesFocus = 0

    static let row = "reach-another-open" // i18n-exempt: a focus name, not shown

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            if open { form } else { opener }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("reach-another")
        // Words about an address typed before go once the text changes.
        .onChange(of: typed) { said = nil }
        // The field closing resigns its keyboard around the link's ask for focus, and the sheet can then clear it: the
        // link asks again once the field is gone and whenever the focus is cleared, a bounded number of times so a
        // device that never gives a link focus does not ask forever.
        .onChange(of: focus.wrappedValue) { _, now in
            guard linkTakesFocus > 0, !open else { return }
            if now == nil { takeFocus() } else if now != Self.row { linkTakesFocus = 0 }
        }
    }

    private var opener: some View {
        Button(PhoneMessages.phoneReachHeading(name: session.mac.name), action: show)
            .buttonStyle(.plain).font(PhoneFont.callout.weight(.semibold)).foregroundStyle(PhoneTheme.accent)
            .multilineTextAlignment(.leading)
            .frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
            .accessibilityIdentifier("reach-another-open")
            .focusable().focused(focus, equals: Self.row)
            .onPlainKey(.return, show).onPlainKey(.space, show)
            .onPlainKey(.downArrow) { step(1) }.onPlainKey(.upArrow) { step(-1) }
            // This Settings sheet can drop focus set in the same update that draws its target (PhoneSettingsSheet's
            // general links), so the link and the field each take focus once they are drawn.
            .onAppear { if linkTakesFocus > 0 { takeFocus() } }
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            // The field keeps the keyboard's focus after a try, so Escape still closes it and another address can be
            // typed at once: a simulator shows the software keyboard even beside a hardware one, so no keyboard-up test
            // can tell when dropping focus would be safe.
            if let said {
                Text(said.text).font(PhoneFont.caption)
                    .foregroundStyle(said.reached ? PhoneTheme.text : PhoneTheme.warning)
                    .accessibilityIdentifier("reach-another-said")
            }
            TextField(PhoneMessages.phoneReachPlaceholder(), text: $typed)
                .textFieldStyle(.phone).keyboardType(.URL)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(.go).onSubmit(tryIt)
                .focused($typing)
                .onAppear { Task { @MainActor in typing = true } }
                .onDisappear { if linkTakesFocus > 0 { takeFocus() } }
                .onKeyPress(.escape) { close(); return .handled }
                .accessibilityLabel(PhoneMessages.phoneReachLabel(name: session.mac.name))
                .accessibilityIdentifier("reach-another-address")
            Text(PhoneMessages.phoneReachHint(name: session.mac.name, port: String(PhoneContract.connectionPort)))
                .font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
            PhoneChoiceRow {
                Button(PhoneMessages.phoneCommonCancel(), action: close)
                    .buttonStyle(PhoneChoiceStyle(.secondary)).disabled(trying)
                    .accessibilityIdentifier("reach-another-cancel")
                Button(trying ? PhoneMessages.phoneReachTrying() : PhoneMessages.phoneReachTry(), action: tryIt)
                    .buttonStyle(PhoneChoiceStyle(.primary))
                    .disabled(trying || typed.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("reach-another-try")
            }
        }
    }

    private func show() {
        said = nil; open = true
    }

    private func close() {
        guard !trying else { return }
        open = false; said = nil; typing = false
        linkTakesFocus = 3
    }

    private func takeFocus() {
        linkTakesFocus -= 1
        Task { @MainActor in focus.wrappedValue = Self.row }
    }

    private func tryIt() {
        guard !trying, !typed.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        trying = true; said = nil
        let name = session.mac.name
        Task {
            let outcome = await session.reachAt(typed)
            trying = false
            switch outcome {
            case .notAnAddress: said = (PhoneMessages.phoneReachNotAddress(), false)
            case .reached(let at): said = (PhoneMessages.phoneReachReached(address: at, name: name), true)
            case .otherKey(let at): said = (PhoneMessages.phoneReachOtherKey(address: at, name: name), false)
            case .noAnswer(let at): said = (PhoneMessages.phoneReachNoAnswer(address: at), false)
            }
            // Return submits the field, and SwiftUI takes the field's focus away on submit, so Escape would close
            // the Settings sheet instead; once the try ends the field takes its focus back.
            typing = true
        }
    }
}
