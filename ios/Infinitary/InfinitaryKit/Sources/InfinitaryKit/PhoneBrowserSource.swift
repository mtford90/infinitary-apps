import Foundation

/// The plain http addresses the captain trusts this phone to open itself in a task's Browser view (docs/ios.md, "A
/// task's page on the phone"). Each is one origin, as the Mac's Trusted web addresses are (`trustedOriginOf` in
/// src/shared/trustedOrigins.ts): scheme, name and port match exactly, with no wildcard, suffix or other port. The
/// list starts empty and stays on this phone; nothing of it is sent to a computer.
public enum PhoneTrustedOrigins {
    static let key = "trustedWebAddresses"

    /// The origin an entry names, or nil. A whole pasted address keeps only its origin. Foundation keeps a name's
    /// capitals and a default port that the Mac's URL parser drops, so both are made as the Mac's would be here.
    public static func origin(of entry: String) -> String? {
        let trimmed = entry.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: trimmed), parts.scheme?.lowercased() == "http",
              parts.user == nil, parts.password == nil, let host = parts.host?.lowercased(), !host.isEmpty,
              !host.contains("*"), !host.hasPrefix(".") else { return nil }
        let name = host.contains(":") ? "[\(host)]" : host
        guard let port = parts.port, port != 80 else { return "http://\(name)" }
        return "http://\(name):\(port)"
    }

    public static func saved(in defaults: UserDefaults = .standard) -> [String] {
        defaults.stringArray(forKey: key) ?? []
    }

    /// The list once the entry's origin is on it, or nil when the entry names none and nothing changed.
    @discardableResult
    public static func add(_ entry: String, in defaults: UserDefaults = .standard) -> [String]? {
        guard let origin = origin(of: entry) else { return nil }
        var list = saved(in: defaults)
        if !list.contains(origin) { list.append(origin) }
        defaults.set(list, forKey: key)
        return list
    }

    public static func remove(_ origin: String, in defaults: UserDefaults = .standard) {
        defaults.set(saved(in: defaults).filter { $0 != origin }, forKey: key)
    }
}

/// Where a task's page in the phone's Browser view comes from (docs/ios.md, "A task's page on the phone", the
/// captain's "Direct for trusted addresses, pictures for the rest"): the phone's own copy of the page, or pictures of
/// the page the task's browser shows on its computer.
public enum PhoneBrowserSource: Equatable, Sendable {
    case direct(URL)
    case pictures

    /// Direct for https, and for http whose exact origin is on the phone's list; pictures for every other address.
    /// A loopback name is the computer's own, which the phone cannot reach, and a tailnet name goes direct only while
    /// the phone's own network holds a Tailscale address, since the path through Tailscale in this app waits for a
    /// device to prove it.
    public static func of(_ address: String, trusted: [String], tailnetReachable: Bool) -> PhoneBrowserSource {
        guard let url = URL(string: address), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let host = parts.host?.lowercased(), !host.isEmpty, !isLoopback(host),
              tailnetReachable || !isTailnet(host) else { return .pictures }
        switch parts.scheme?.lowercased() {
        case "https": return .direct(url)
        case "http": return PhoneTrustedOrigins.origin(of: address).map(trusted.contains) == true ? .direct(url) : .pictures
        default: return .pictures
        }
    }

    static func isLoopback(_ host: String) -> Bool {
        let name = host.hasSuffix(".") ? String(host.dropLast()) : host
        if name == "localhost" || name.hasSuffix(".localhost") || name == "::1" || name == "0.0.0.0" { return true }
        return ipv4(name).map { $0[0] == 127 } ?? false
    }

    /// A Tailscale address (`100.64.0.0/10`) or a MagicDNS name (`.ts.net`).
    static func isTailnet(_ host: String) -> Bool {
        let name = host.hasSuffix(".") ? String(host.dropLast()) : host
        if name.hasSuffix(".ts.net") { return true }
        return ipv4(name).map { $0[0] == 100 && ($0[1] & 0xC0) == 64 } ?? false
    }

    private static func ipv4(_ name: String) -> [UInt8]? {
        var parsed = in_addr()
        guard inet_pton(AF_INET, name, &parsed) == 1 else { return nil }
        return withUnsafeBytes(of: parsed.s_addr) { Array($0) }
    }
}
