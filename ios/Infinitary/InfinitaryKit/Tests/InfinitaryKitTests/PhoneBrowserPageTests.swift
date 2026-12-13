import Foundation
import Testing
@testable import InfinitaryKit

/// INFI-93's part 2 (docs/ios.md, "A task's page on the phone"): what the phone's Browser view sends of a task's page,
/// the captain's "an open thread where I can pass feedback to the crewmate or first mate".
struct PhoneBrowserPageTests {
    private struct Lines: Decodable {
        struct Limits: Decodable { let url: Int, title: Int, excerpt: Int, comment: Int }
        let emptyNote: String
        let limits: Limits
        let notes: [PhoneJSON]
        let lines: [String]
    }

    /// The first mate hears page notes as the computer words them with no picture (src/shared/pageNoteLines.test.ts
    /// replays the same file).
    @Test func wordsPageNotesForTheFirstMateAsTheComputerDoes() throws {
        let url = try #require(Bundle.module.url(forResource: "PageNoteLines", withExtension: "json", subdirectory: "Fixtures"))
        let fixture = try JSONDecoder().decode(Lines.self, from: Data(contentsOf: url))
        #expect(PhoneBrowserNote.firstmateLines(fixture.notes, emptyNote: fixture.emptyNote) == fixture.lines)
        #expect(PhoneBrowserNote.firstmateLines([], emptyNote: fixture.emptyNote) == [])
    }

    /// A note made on the phone names the page, its title as the excerpt, and the touched spot in the picture's pixels.
    @Test func notesTheTouchedSpotOnThePage() {
        let note = PhoneBrowserNote.note(url: "http://deck.example.test:8473/picks.html", title: "",
                                         spot: (x: 120.4, y: 700), picture: (width: 390, height: 640), comment: "Bigger")
        #expect(note["kind"] == .string("page"))
        #expect(note["excerpt"] == .string("http://deck.example.test:8473/picks.html"))
        #expect(note["place"]["box"] == .object(["x": .number(120), "y": .number(640), "width": .number(0), "height": .number(0)]))
        #expect(note["place"]["width"] == .number(390))
        #expect(note["page"]["url"] == .string("http://deck.example.test:8473/picks.html"))
        #expect(note["comment"] == .string("Bigger"))
    }

    /// A note's words stay inside the computer's limits (the fixture's, which src/shared/pageNoteLines.test.ts checks
    /// against its schema), cut between characters, so one long title or comment never refuses the whole send.
    @Test func cutsANotesWordsToTheComputersLimits() throws {
        let url = try #require(Bundle.module.url(forResource: "PageNoteLines", withExtension: "json", subdirectory: "Fixtures"))
        let limits = try JSONDecoder().decode(Lines.self, from: Data(contentsOf: url)).limits
        let longURL = "https://deck.example.test/" + String(repeating: "a", count: 3_000)
        // One code point short of the limit, then a thumbs-up of two (the sign and its skin tone): it does not fit, and
        // is not split.
        let title = String(repeating: "t", count: limits.title - 1) + "👍🏽"
        let note = PhoneBrowserNote.note(url: longURL, title: title, spot: (x: 10, y: 10), picture: (width: 390, height: 640),
                                         comment: String(repeating: "c", count: limits.comment + 10))
        guard case .string(let shownURL) = note["page"]["url"], case .string(let shownTitle) = note["page"]["title"],
              case .string(let excerpt) = note["excerpt"], case .string(let comment) = note["comment"] else {
            Issue.record("The note lost a field: \(note)"); return
        }
        #expect(shownURL.unicodeScalars.count == limits.url && longURL.hasPrefix(shownURL))
        #expect(shownTitle == String(repeating: "t", count: limits.title - 1))
        #expect(excerpt == shownTitle)
        #expect(comment.unicodeScalars.count == limits.comment)
        // An emoji is one code point though two UTF-16 units, so a comment of them keeps the whole limit.
        let commented = PhoneBrowserNote.commented(note, String(repeating: "😀", count: limits.comment + 1))
        guard case .string(let words) = commented["comment"] else { Issue.record("No comment: \(commented)"); return }
        #expect(words == String(repeating: "😀", count: limits.comment))
    }

    /// A tap on the picture lands on the same place of the page, as a left click.
    @Test func mapsATapOnThePictureToThePagesPixels() {
        let point = PhoneBrowserInput.pagePoint(x: 100, y: 50, shown: (width: 195, height: 320), page: (width: 390, height: 640))
        #expect(point.x == 200 && point.y == 100)
        let outside = PhoneBrowserInput.pagePoint(x: 400, y: -5, shown: (width: 195, height: 320), page: (width: 390, height: 640))
        #expect(outside.x == 390 && outside.y == 0)
        let tap = PhoneBrowserInput.tap(x: 200, y: 100)
        #expect(tap.map { $0["type"] as? String } == ["down", "up"])
        #expect(tap.allSatisfy { $0["button"] as? String == "left" && $0["clickCount"] as? Int == 1 && $0["x"] as? Double == 200 })
    }

    /// Typed words reach the page a key at a time, a new line as Enter.
    @Test func typesWordsAsKeys() {
        let keys = PhoneBrowserInput.typed("a1\n")
        #expect(keys.map { $0["type"] as? String } == ["down", "up", "down", "up", "down", "up"])
        #expect(keys.compactMap { $0["text"] as? String } == ["a", "1", "\r"])
        #expect(keys.map { $0["keyCode"] as? Int } == [65, 65, 49, 49, 13, 13])
        #expect(PhoneBrowserInput.backspace.first?["key"] as? String == "Backspace")
    }

    /// A live frame from the computer becomes a picture of the page; anything else is dropped.
    @Test func readsTheComputersFrames() {
        let jpeg = Data([0xFF, 0xD8, 0xFF, 0xD9])
        let frame = PhoneBrowserFrame(["taskId": "task-1", "data": jpeg.base64EncodedString(), "width": 390, "height": 640])
        #expect(frame == PhoneBrowserFrame(taskId: "task-1", data: jpeg, width: 390, height: 640))
        #expect(PhoneBrowserFrame(["taskId": "task-1", "data": "%%", "width": 390, "height": 640]) == nil)
        #expect(PhoneBrowserFrame(["taskId": "task-1", "data": jpeg.base64EncodedString(), "width": 0, "height": 640]) == nil)
    }

    /// The record's browser fact: whose it is, and which browser a Take control names.
    @Test func readsTheBrowserFact() throws {
        let fact = try #require(PhoneBrowserFact(.object([
            "state": .string("open"), "site": .string("deck.example.test:8473"), "url": .string("http://deck.example.test:8473/"),
            "title": .string("Picks"), "control": .string("captain"), "session": .string("s-1"), "generation": .number(3),
            "request": .object(["reason": .string("Sign in"), "after": .string("Go on"), "signIn": .bool(true)]),
        ])))
        #expect(fact.open && fact.heldByCaptain && fact.asks && fact.asksSignIn && !fact.own)
        #expect(fact.handle["session"] as? String == "s-1" && fact.handle["generation"] as? Int == 3)
        #expect(PhoneBrowserFact(.null) == nil)
    }

    /// The phone's input reaches the page only while the captain holds it, and never during a sign-in, which happens on
    /// the computer.
    @Test func takesInputOnlyWhileHeldWithNoSignIn() throws {
        func fact(_ fields: [String: PhoneJSON]) throws -> PhoneBrowserFact {
            try #require(PhoneBrowserFact(.object(["state": .string("open"), "site": .string("deck.example.test"),
                                                   "url": .string("https://deck.example.test/"), "session": .string("s-1"),
                                                   "generation": .number(1)].merging(fields) { $1 })))
        }
        #expect(try fact(["control": .string("captain")]).takesInput)
        #expect(try !fact([:]).takesInput)
        #expect(try !fact(["control": .string("waiting"), "request": .object(["signIn": .bool(true)])]).takesInput)
        #expect(try !fact(["control": .string("captain"), "request": .object(["signIn": .bool(true)])]).takesInput)
        #expect(try fact(["control": .string("captain"), "request": .object(["reason": .string("Pick a seat")])]).takesInput)
        #expect(try fact(["own": .bool(true)]).own)
    }
}
