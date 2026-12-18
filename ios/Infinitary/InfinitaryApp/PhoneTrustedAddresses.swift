import InfinitaryKit
import SwiftUI

/// INFI-93's part 2: Settings → General → Trusted web addresses (docs/ios.md, "A task's page on the phone"). A task's
/// page at one of these http addresses opens on this phone itself rather than as pictures of the computer's page. The
/// list starts empty, stays on this phone, and keeps each address's scheme, name and port exactly, as the computer's
/// own list does.
struct PhoneTrustedAddressesSection: View {
    /// Where the General page's keys stand, which rings the field or a row's Remove.
    let ring: String?
    var focused: FocusState<Bool>.Binding
    @Binding var saved: [String]
    @State private var entry = ""
    @State private var refused = false

    static func removeStop(_ origin: String) -> String { "trusted-address-remove-\(origin)" }
    static let fieldStop = "trusted-address-field"

    var body: some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            Text(PhoneMessages.phoneSettingsTrustedTitle()).font(PhoneFont.headline)
            Text(PhoneMessages.phoneSettingsTrustedAbout()).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if saved.isEmpty {
                Text(PhoneMessages.phoneSettingsTrustedNone()).font(PhoneFont.callout).foregroundStyle(PhoneTheme.muted)
                    .accessibilityIdentifier("trusted-addresses-none")
            }
            ForEach(saved, id: \.self) { origin in
                HStack(spacing: PhoneTheme.space3) {
                    Text(origin).font(PhoneFont.mono).foregroundStyle(PhoneTheme.text).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    Button(PhoneMessages.phoneSettingsTrustedRemove()) { remove(origin) }
                        .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize()
                        .accessibilityLabel(PhoneMessages.phoneSettingsTrustedRemoveOne(address: origin))
                        .accessibilityIdentifier(Self.removeStop(origin))
                        .phoneStop(Self.removeStop(origin), PhoneStopRing(at: ring), outset: 4)
                }.frame(minHeight: 44).accessibilityElement(children: .contain).accessibilityIdentifier("trusted-address-\(origin)")
            }
            HStack(spacing: PhoneTheme.space2) {
                TextField(PhoneMessages.phoneSettingsTrustedField(), text: $entry)
                    .textFieldStyle(.roundedBorder).font(PhoneFont.mono).keyboardType(.URL)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .focused(focused).onSubmit(add)
                    .accessibilityIdentifier(Self.fieldStop)
                    .phoneStop(Self.fieldStop, PhoneStopRing(at: ring), outset: 4)
                Button(PhoneMessages.phoneSettingsTrustedAdd(), action: add)
                    .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize()
                    .disabled(entry.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("trusted-address-add")
            }
            if refused {
                Text(PhoneMessages.phoneSettingsTrustedRefused()).font(PhoneFont.caption).foregroundStyle(PhoneTheme.warning)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("trusted-address-refused")
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("trusted-addresses")
        .onChange(of: entry) { refused = false }
    }

    private func add() {
        guard let list = PhoneTrustedOrigins.add(entry, in: .standard) else { refused = true; return }
        saved = list; entry = ""; refused = false
    }

    private func remove(_ origin: String) {
        PhoneTrustedOrigins.remove(origin, in: .standard)
        saved = PhoneTrustedOrigins.saved(in: .standard)
    }
}
