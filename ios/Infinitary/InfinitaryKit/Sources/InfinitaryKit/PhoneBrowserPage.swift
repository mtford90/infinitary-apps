import Foundation

/// One picture of a watched task's page (`TaskBrowserFrame` in src/shared/taskBrowser.ts): a JPEG, measured in the
/// page's own pixels at the size this phone asked for.
public struct PhoneBrowserFrame: Sendable, Equatable {
    public static let channel = "inf:browser:frame"
    public let taskId: String
    public let data: Data
    public let width: Int
    public let height: Int

    public init(taskId: String, data: Data, width: Int, height: Int) {
        self.taskId = taskId; self.data = data; self.width = width; self.height = height
    }

    /// Nil for a payload that is not a frame, which the session drops.
    public init?(_ payload: Any?) {
        guard let fields = payload as? [String: Any], let taskId = fields["taskId"] as? String,
              let base64 = fields["data"] as? String, let data = Data(base64Encoded: base64),
              let width = (fields["width"] as? NSNumber)?.intValue, let height = (fields["height"] as? NSNumber)?.intValue,
              width > 0, height > 0 else { return nil }
        self.init(taskId: taskId, data: data, width: width, height: height)
    }
}

public struct PhoneBrowserWatching: Decodable, Sendable {
    public let watching: Bool
}

/// A task's browser as its record names it (`taskBrowserFactSchema`): what the phone's Browser view needs of it.
public struct PhoneBrowserFact: Sendable, Equatable {
    public let open: Bool
    public let site: String
    public let url: String
    public let title: String
    /// Who holds it besides the crewmate: `captain` while the captain has control.
    public let control: String?
    /// The crewmate asked the captain to sign in (`request.signIn`): that happens on the computer, never here.
    public let asksSignIn: Bool
    public let asks: Bool
    /// The computer that runs work the browser is on, when it is not the first mate's.
    public let computer: String?
    /// The captain's own browser, which is theirs already: a door in control takes nothing from it.
    public let own: Bool
    public let session: String
    public let generation: Int

    public init?(_ value: PhoneJSON) {
        guard let state = value["state"].text, let session = value["session"].text,
              let generation = value["generation"].numeric else { return nil }
        open = state == "open"
        site = value["site"].text ?? ""
        url = value["url"].text ?? ""
        title = value["title"].text ?? ""
        control = value["control"].text
        asks = value["request"] != .null
        asksSignIn = value["request"]["signIn"].flag
        computer = value["computer"].text
        own = value["own"].flag
        self.session = session
        self.generation = Int(generation)
    }

    public var heldByCaptain: Bool { control == "captain" }
    /// Whether the phone may send the page input: only while the captain holds it, and never while the crewmate asks
    /// for a sign-in, which happens on the computer alone.
    public var takesInput: Bool { heldByCaptain && !asksSignIn }
    /// Which browser a Take control or Return control is about (`taskBrowserHandleSchema`).
    public var handle: [String: Any] { ["session": session, "generation": generation] }
}

/// The captain's own input to a task's page while the captain holds it (`taskBrowserInputSchema`), in the page's own
/// pixels. The page refuses it at other times, and the view sends none then.
public enum PhoneBrowserInput {
    /// The page's largest size (`TASK_BROWSER_PAGE_MAX`), which a point never passes.
    public static let pageMax = (width: 3840.0, height: 2400.0)

    /// A point the captain touched on the picture, shown `shown` points wide and tall, in the page's pixels.
    public static func pagePoint(x: Double, y: Double, shown: (width: Double, height: Double),
                                 page: (width: Int, height: Int)) -> (x: Double, y: Double) {
        guard shown.width > 0, shown.height > 0 else { return (0, 0) }
        let px = (x / shown.width * Double(page.width)).rounded()
        let py = (y / shown.height * Double(page.height)).rounded()
        return (min(max(px, 0), min(Double(page.width), pageMax.width)), min(max(py, 0), min(Double(page.height), pageMax.height)))
    }

    /// A tap: the left button pressed and let go at one point.
    public static func tap(x: Double, y: Double) -> [[String: Any]] {
        ["down", "up"].map { ["kind": "pointer", "type": $0, "x": x, "y": y, "button": "left", "clickCount": 1, "modifiers": 0] }
    }

    /// A scroll, as the wheel the page reads: a finger moving up scrolls the page down.
    public static func wheel(x: Double, y: Double, deltaX: Double, deltaY: Double) -> [String: Any] {
        let clamp = { (value: Double) in min(max(value.rounded(), -10_000), 10_000) }
        return ["kind": "wheel", "x": x, "y": y, "deltaX": clamp(deltaX), "deltaY": clamp(deltaY), "modifiers": 0]
    }

    /// Typed words as keys, one character each, pressed and let go; a new line is Enter.
    public static func typed(_ words: String) -> [[String: Any]] {
        words.flatMap { character -> [[String: Any]] in
            if character == "\n" || character == "\r" { return keyPress(key: "Enter", code: "Enter", keyCode: 13, text: "\r") }
            let text = String(character)
            // A character the page's key events cannot carry whole is left out rather than sent cut.
            guard text.count == 1, text.unicodeScalars.count <= 4 else { return [] }
            return keyPress(key: text, code: "", keyCode: keyCode(of: character), text: text)
        }
    }

    /// The keyboard's delete key, which removes the character before the caret.
    public static var backspace: [[String: Any]] { keyPress(key: "Backspace", code: "Backspace", keyCode: 8, text: nil) }

    private static func keyPress(key: String, code: String, keyCode: Int, text: String?) -> [[String: Any]] {
        var down: [String: Any] = ["kind": "key", "type": "down", "key": key, "code": code, "keyCode": keyCode, "modifiers": 0]
        if let text { down["text"] = text }
        let up: [String: Any] = ["kind": "key", "type": "up", "key": key, "code": code, "keyCode": keyCode, "modifiers": 0]
        return [down, up]
    }

    /// The Windows key code a browser gives a letter or digit; other characters carry their text alone.
    private static func keyCode(of character: Character) -> Int {
        guard let ascii = character.uppercased().unicodeScalars.first?.value, character.isASCII else { return 0 }
        return (65...90).contains(ascii) || (48...57).contains(ascii) || ascii == 32 ? Int(ascii) : 0
    }
}

/// A note on a task's running page (`CardNote` with `page` in src/shared/cardNotes.ts): the spot the captain touched
/// on the picture Point at holds, in that picture's pixels.
public enum PhoneBrowserNote {
    public static let kind = "page"
    public static let key = "page"
    /// The computer's limits on a page note's words (`cardNoteSchema` in src/shared/cardNotes.ts), in Unicode code
    /// points, as its schema counts them: a longer one refuses the whole send.
    public static let limits = (url: 2_048, title: 240, excerpt: 240, comment: 4_000)

    public static func note(url: String, title: String, spot: (x: Double, y: Double),
                            picture: (width: Int, height: Int), comment: String = "") -> PhoneJSON {
        let excerpt = fitted(title.isEmpty ? url : title, limits.excerpt)
        let x = min(max(spot.x.rounded(), 0), Double(picture.width)), y = min(max(spot.y.rounded(), 0), Double(picture.height))
        return .object([
            "kind": .string(kind), "key": .string(key), "start": .number(0), "line": .number(1),
            "excerpt": .string(excerpt), "comment": .string(fitted(comment, limits.comment)),
            "place": .object(["width": .number(Double(picture.width)), "height": .number(Double(picture.height)),
                              "box": .object(["x": .number(x), "y": .number(y), "width": .number(0), "height": .number(0)])]),
            "page": .object(["url": .string(fitted(url, limits.url)), "title": .string(fitted(title, limits.title))]),
        ])
    }

    /// The note with the captain's comment on it, inside the computer's limit.
    public static func commented(_ note: PhoneJSON, _ comment: String) -> PhoneJSON {
        guard case .object(var fields) = note else { return note }
        fields["comment"] = .string(fitted(comment, limits.comment))
        return .object(fields)
    }

    /// The longest start of `words` that fits `limit` code points, cut between characters, never inside one.
    static func fitted(_ words: String, _ limit: Int) -> String {
        guard words.unicodeScalars.count > limit else { return words }
        var used = 0
        var end = words.startIndex
        for index in words.indices {
            let next = words[index].unicodeScalars.count
            if used + next > limit { break }
            used += next
            end = words.index(after: index)
        }
        return String(words[..<end])
    }

    /// The lines the first mate hears for page notes, which no picture goes with: `pointedAtLines(notes,
    /// { pictures: false })` on the computer, whose words this mirrors. Served to a model, so English, except
    /// `emptyNote`, which the computer also takes from its catalog.
    public static func firstmateLines(_ notes: [PhoneJSON], emptyNote: String) -> [String] {
        guard !notes.isEmpty else { return [] }
        return ["Pointed at:"] + notes.map { note in
            let page = note["page"]
            let address = page["url"].text.flatMap { $0.isEmpty ? nil : " (\($0))" } ?? ""
            let under: String
            if let role = page["under"]["role"].text {
                under = ", on \(role)" + (page["under"]["name"].text.flatMap { $0.isEmpty ? nil : " \(quoted($0))" } ?? "")
            } else { under = "" }
            let comment = note["comment"].text ?? ""
            // i18n-exempt: served to the first mate model, which hears English
            let said = comment.isEmpty ? ": \(emptyNote)" : ", the captain wrote: \(quoted(comment))"
            return "- \(note["kind"].text ?? kind) \(quoted(note["excerpt"].text ?? ""))\(address)\(under)\(said)"
        }
    }

    /// JSON.stringify's quoting of one string.
    private static func quoted(_ words: String) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        return (try? String(decoding: encoder.encode(words), as: UTF8.self)) ?? "\"\(words)\""
    }
}
