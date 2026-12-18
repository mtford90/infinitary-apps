import Foundation
import Testing
@testable import InfinitaryKit

/// INFI-93's part 2 (docs/ios.md, "A task's page on the phone"): the phone's own Trusted web addresses, and the rule
/// that picks the phone's copy of a task's page or pictures of the computer's, the captain's "Direct for trusted
/// addresses, pictures for the rest".
struct PhoneBrowserSourceTests {
    private struct Fixture: Decodable {
        struct Case: Decodable { let entry: String; let origin: String? }
        let cases: [Case]
    }

    /// The Mac's own cases (src/shared/trustedOrigins.test.ts reads the same file): the phone's list keeps exactly
    /// the origin the Mac's would.
    @Test func namesTheOriginTheMacsListWould() throws {
        let url = try #require(Bundle.module.url(forResource: "TrustedOrigins", withExtension: "json", subdirectory: "Fixtures"))
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        #expect(fixture.cases.count == 13)
        for item in fixture.cases {
            #expect(PhoneTrustedOrigins.origin(of: item.entry) == item.origin, "\(item.entry)")
        }
    }

    @Test func keepsTheListOnThisPhoneStartingEmpty() throws {
        let defaults = try #require(UserDefaults(suiteName: "PhoneBrowserSourceTests-\(UUID().uuidString)"))
        #expect(PhoneTrustedOrigins.saved(in: defaults) == [])
        #expect(PhoneTrustedOrigins.add("https://deck.example.test", in: defaults) == nil)
        #expect(PhoneTrustedOrigins.add("http://Deck.Example.test:8473/picks.html", in: defaults) == ["http://deck.example.test:8473"])
        #expect(PhoneTrustedOrigins.add("http://deck.example.test:8473/", in: defaults) == ["http://deck.example.test:8473"])
        #expect(PhoneTrustedOrigins.add("http://wiki.example.test", in: defaults) == ["http://deck.example.test:8473", "http://wiki.example.test"])
        PhoneTrustedOrigins.remove("http://deck.example.test:8473", in: defaults)
        #expect(PhoneTrustedOrigins.saved(in: defaults) == ["http://wiki.example.test"])
    }

    @Test func opensHttpsAndListedHttpDirectAndTheRestInPictures() {
        let listed = ["http://deck.example.test:8473"]
        func source(_ address: String, reachable: Bool = false) -> PhoneBrowserSource {
            PhoneBrowserSource.of(address, trusted: listed, tailnetReachable: reachable)
        }
        #expect(source("https://shop.example.test/basket") == .direct(URL(string: "https://shop.example.test/basket")!))
        #expect(source("http://deck.example.test:8473/picks.html") == .direct(URL(string: "http://deck.example.test:8473/picks.html")!))
        // The exact origin only: another port, name or scheme is not covered.
        #expect(source("http://deck.example.test:8474/picks.html") == .pictures)
        #expect(source("http://deck.example.test/picks.html") == .pictures)
        #expect(source("http://other.example.test:8473/") == .pictures)
        // The computer's own loopback is never the phone's, listed or not.
        #expect(PhoneBrowserSource.of("http://localhost:5173/", trusted: ["http://localhost:5173"], tailnetReachable: true) == .pictures)
        #expect(source("https://127.0.0.1:8443/") == .pictures)
        #expect(source("https://app.localhost/") == .pictures)
        // A tailnet name goes direct only while the phone's own network reaches it.
        #expect(source("https://mac.tail1234.ts.net/deck") == .pictures)
        #expect(source("https://mac.tail1234.ts.net/deck", reachable: true) == .direct(URL(string: "https://mac.tail1234.ts.net/deck")!))
        #expect(PhoneBrowserSource.of("http://100.101.102.103:3000/", trusted: ["http://100.101.102.103:3000"], tailnetReachable: false) == .pictures)
        #expect(PhoneBrowserSource.of("http://100.101.102.103:3000/", trusted: ["http://100.101.102.103:3000"], tailnetReachable: true) == .direct(URL(string: "http://100.101.102.103:3000/")!))
        // An address no web view should open itself.
        #expect(source("about:blank") == .pictures)
        #expect(source("file:///etc/hosts") == .pictures)
        #expect(source("") == .pictures)
    }
}
