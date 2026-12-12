import XCTest

/// The browser part (scripts/phone-test-plan.ts): its test and the steps only it takes.
extension PhoneJourney {
    /// INFI-93's approved plan, part 2 (docs/ios.md, "A task's page on the phone"), as the captain chose it: "Direct for
    /// trusted addresses, pictures for the rest". A crewmate's card offers its task's browser; the phone opens a Browser
    /// view with the page beside the card's thread, on the left on an iPad and in a sheet under it on an iPhone.
    /// Data: one task whose browser the test home holds at a board it serves on localhost, and the crewmate's card that
    /// offers it (`browser-fixture`, tests/helpers/phoneBrowser.ts); the deck, a made-up http site that only the test
    /// home's proxy answers, which the phone's own copy reaches through it (`INFINITARY_TEST_WEB_PROXY`).
    /// Completion:
    /// 1. The view shows pictures of the computer's page, which the phone watches and sizes to its page area; a touch
    ///    sends nothing until Take control, then a tap reaches the page at the place it touched and keys type there,
    ///    until Return control.
    /// 2. Point at marks the held picture; the note and the marked picture go with a reply on This card, the words alone
    ///    to the crewmate, and the note's lines without a picture to the first mate.
    /// 3. An http address goes to pictures until Settings, General, Trusted web addresses lists its exact origin, which
    ///    refuses an address that is not one; then the phone opens the page itself, in a store that keeps nothing once
    ///    the view goes, and keeps no download and no address off the list.
    /// 4. The task record's Browser line opens the same view, without This card.
    /// 5. A sign-in request leaves Take control off and names the computer to sign in on.
    func testBrowserView() async throws {
        let proxy = try await home("browser-proxy", method: "GET")
        app.launchEnvironment["INFINITARY_TEST_WEB_PROXY"] = try XCTUnwrap(proxy["proxy"] as? String)
        try await launchJoined()
        let fixture = try await home("browser-fixture")
        let title = try XCTUnwrap(fixture["title"] as? String)
        let board = try XCTUnwrap(fixture["board"] as? String)
        let origin = try XCTUnwrap(fixture["directOrigin"] as? String)
        let deckTitle = try XCTUnwrap(fixture["directTitle"] as? String)

        // 1. The card's strip opens the view on the computer's pictures.
        showCard(title)
        try openBrowserFromCard()
        let source = app.staticTexts["browser-source"]
        XCTAssertTrue(waitForLabel(source, prefix: "Pictures of the page on"), source.label)
        var state = try await browserState { $0["watched"] as? Bool == true && !(($0["sizes"] as? [Any]) ?? []).isEmpty }
        let size = try XCTUnwrap((state["sizes"] as? [[String: Int]])?.last)
        XCTAssertTrue((320...3840).contains(size["width"] ?? 0) && (240...2400).contains(size["height"] ?? 0), "\(size)")
        let painted = try await home("browser-paint")
        XCTAssertEqual(painted["painted"] as? Bool, true, "\(painted)")
        let pictures = app.descendants(matching: .any).matching(identifier: "browser-pictures").firstMatch
        XCTAssertTrue(pictures.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertEqual(app.staticTexts["browser-page-line"].label, "Take control to tap, scroll or type on the page.")
        picture("browser-pictures")

        // A touch while the crewmate's page is not the captain's sends nothing.
        tapOnPhone(pictures.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)))
        state = try await home("browser-state", method: "GET")
        XCTAssertEqual((state["inputs"] as? [Any])?.count, 0, "\(state)")

        let take = app.buttons["browser-take"]
        XCTAssertTrue(take.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(take)
        state = try await browserState { ($0["fact"] as? [String: Any])?["control"] as? String == "captain" }
        let giveBack = app.buttons["browser-return"]
        XCTAssertTrue(giveBack.waitForPresence(timeout: 10), app.debugDescription)
        // The tap lands on the page where it touched the picture: the middle of the board's Save button.
        let pageSize = try XCTUnwrap(painted["size"] as? [String: Int])
        tapOnPhone(pictures.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)))
        state = try await browserState { (($0["inputs"] as? [Any]) ?? []).count >= 2 }
        let pointer = try XCTUnwrap(state["inputs"] as? [[String: Any]]).prefix(2)
        XCTAssertEqual(pointer.map { $0["type"] as? String }, ["down", "up"], "\(pointer)")
        for input in pointer {
            let x = try XCTUnwrap(input["x"] as? Double), y = try XCTUnwrap(input["y"] as? Double)
            XCTAssertEqual(x / Double(pageSize["width"]!), 0.5, accuracy: 0.05, "\(input)")
            XCTAssertEqual(y / Double(pageSize["height"]!), 0.45, accuracy: 0.05, "\(input)")
        }
        // The keyboard types on the page while the captain holds it.
        tapOnPhone(app.buttons["browser-keyboard"])
        app.typeKey("o", modifierFlags: [])
        app.typeKey("k", modifierFlags: [])
        state = try await browserState { (($0["inputs"] as? [[String: Any]]) ?? []).filter { $0["kind"] as? String == "key" }.count >= 4 }
        let keys = (state["inputs"] as? [[String: Any]] ?? []).filter { $0["kind"] as? String == "key" && $0["type"] as? String == "down" }
        XCTAssertEqual(keys.map { $0["text"] as? String }, ["o", "k"], "\(keys)")
        picture("browser-control")
        tapOnPhone(giveBack)
        state = try await browserState { ($0["fact"] as? [String: Any])?["control"] == nil }
        XCTAssertTrue(take.waitForPresence(timeout: 10), app.debugDescription)

        // 2. Point at marks the held picture; This card's reply carries the note and the marked picture.
        try markPage(at: CGVector(dx: 0.5, dy: 0.45), comment: "Make this button bigger")
        // Both themes, for the change's hero picture (release-notes/pictures/).
        try await appearances("browser-point-at", showing: app.descendants(matching: .any)["browser-note-1"])
        try send("Bigger, please", to: nil)
        state = try await browserState { !(($0["replies"] as? [Any]) ?? []).isEmpty }
        let reply = try XCTUnwrap((state["replies"] as? [[String: Any]])?.last?["args"] as? [Any])
        let payload = try XCTUnwrap(reply[1] as? [String: Any])
        XCTAssertEqual(payload["text"] as? String, "Bigger, please")
        let note = try XCTUnwrap((payload["notes"] as? [[String: Any]])?.first)
        XCTAssertEqual(note["kind"] as? String, "page")
        XCTAssertEqual(note["comment"] as? String, "Make this button bigger")
        XCTAssertEqual((note["page"] as? [String: Any])?["url"] as? String, "http://\(board)/board")
        XCTAssertEqual((payload["images"] as? [Any])?.count, 1, "The note's marked picture goes with it")
        XCTAssertFalse(app.descendants(matching: .any)["browser-note-1"].exists, "A sent note leaves the queue")

        // The crewmate hears the words; the first mate hears the note's lines and never a picture.
        try send("Check it on a small screen", to: "Crewmate")
        state = try await browserState { (($0["writes"] as? [[String: Any]]) ?? []).contains { $0["channel"] as? String == "inf:task:steer" } }
        let steer = try XCTUnwrap((state["writes"] as? [[String: Any]])?.first { $0["channel"] as? String == "inf:task:steer" }?["args"] as? [Any])
        XCTAssertEqual(steer.prefix(2).compactMap { $0 as? String }, [fixture["taskId"] as? String, "Check it on a small screen"].compactMap { $0 })
        try markPage(at: CGVector(dx: 0.5, dy: 0.45), comment: "")
        try send("What do you think of the deck?", to: "First mate")
        state = try await browserState { (($0["writes"] as? [[String: Any]]) ?? []).contains { $0["channel"] as? String == "inf:converse" } }
        let converse = try XCTUnwrap(((state["writes"] as? [[String: Any]])?.first { $0["channel"] as? String == "inf:converse" }?["args"] as? [Any])?.first as? [String: Any])
        XCTAssertEqual(converse["text"] as? String, """
            What do you think of the deck?

            Pointed at:
            - page "Harbour board" (http://\(board)/board): No comment
            """)
        XCTAssertNil(converse["images"], "No picture of the page goes to the first mate")

        // 3. The crewmate moves to the deck, an http address the phone does not trust yet: pictures, no own copy.
        _ = try await home("browser-deck")
        XCTAssertTrue(waitForSite("deck.harbour.test"), app.debugDescription)
        XCTAssertFalse(app.buttons["browser-show-phone"].exists, "An untrusted http address offers no copy on the phone")
        XCTAssertTrue(source.label.hasPrefix("Pictures of the page on"), source.label)
        tapOnPhone(app.buttons["browser-done"])
        XCTAssertTrue(app.descendants(matching: .any)["browser-view"].waitForAbsence(timeout: 10), app.debugDescription)

        // Settings, General: the list starts empty, refuses an address that is not one, and keeps the exact origin.
        try openGeneralSettings()
        let none = app.staticTexts["trusted-addresses-none"]
        XCTAssertTrue(none.waitForPresence(timeout: 10), app.debugDescription)
        let field = app.textFields["trusted-address-field"]
        revealInSettings(field)
        focusForPhoneTyping(field, in: app); field.typeText("http://*.harbour.test")
        tapOnPhone(app.buttons["trusted-address-add"])
        XCTAssertTrue(app.staticTexts["trusted-address-refused"].waitForPresence(timeout: 10), app.debugDescription)
        focusForPhoneTyping(field, in: app); field.clearAndType(origin + "/deck?x=1")
        tapOnPhone(app.buttons["trusted-address-add"])
        let row = app.descendants(matching: .any)["trusted-address-\(origin)"]
        XCTAssertTrue(row.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertFalse(none.exists)
        picture("trusted-addresses")
        closeBrowserSettings()

        // The phone opens the deck itself, through nothing of the computer's, in a store of its own.
        showCard(title)
        try openBrowserFromCard()
        XCTAssertTrue(waitForLabel(source, prefix: "This phone's own copy of the page"), source.label)
        let copy = app.webViews["browser-direct-page"]
        XCTAssertTrue(copy.waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertTrue(copy.staticTexts["First visit"].waitForPresence(timeout: 20), app.debugDescription)
        XCTAssertTrue(copy.staticTexts[deckTitle].exists, app.debugDescription)
        picture("browser-direct")
        state = try await home("browser-state", method: "GET")
        let first = try XCTUnwrap((state["direct"] as? [[String: Any]])?.last)
        XCTAssertEqual(first["path"] as? String, "/deck")
        XCTAssertTrue(first["cookie"] is NSNull, "The copy's first visit carries no cookie: \(first)")
        // A download stays off the phone, and an address off the list stays on the computer.
        tapOnPhone(copy.links["Download the notes"])
        let line = app.staticTexts["browser-page-line"]
        XCTAssertTrue(waitForLabel(line, prefix: "This phone keeps no downloads"), line.label)
        tapOnPhone(copy.links["The board on the computer"])
        XCTAssertTrue(waitForLabel(line, prefix: "This phone shows localhost only as pictures"), line.label)
        XCTAssertFalse((state["tunnels"] as? [[String: Any]] ?? []).contains { ($0["target"] as? String)?.hasPrefix("localhost") == true })
        // Show the computer's page goes back to its pictures, and the copy's cookie went with the view.
        tapOnPhone(app.buttons["browser-show-computer"])
        XCTAssertTrue(waitForLabel(source, prefix: "Pictures of the page on"), source.label)
        tapOnPhone(app.buttons["browser-show-phone"])
        XCTAssertTrue(app.webViews["browser-direct-page"].staticTexts["First visit"].waitForPresence(timeout: 20), app.debugDescription)
        state = try await home("browser-state", method: "GET")
        let deckVisits = (state["direct"] as? [[String: Any]] ?? []).filter { $0["path"] as? String == "/deck" }
        XCTAssertTrue(deckVisits.allSatisfy { $0["cookie"] is NSNull }, "Each copy starts with no site data: \(deckVisits)")
        tapOnPhone(app.buttons["browser-done"])

        // 4. The task record's Browser line opens the same view, which writes to the crewmate or the first mate.
        let taskKey = app.buttons["card-task-key"]
        XCTAssertTrue(taskKey.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(taskKey)
        let recordLine = app.descendants(matching: .any)["task-record-browser"]
        XCTAssertTrue(recordLine.waitForPresence(timeout: 10), app.debugDescription)
        picture("task-record-browser")
        tapOnPhone(app.buttons["task-record-browser-open"])
        XCTAssertTrue(app.descendants(matching: .any)["browser-view"].waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertFalse(app.segmentedControls["browser-to"].buttons["This card"].exists, "The record's view has no card to write to")

        // 5. A sign-in request: no Take control, and the page line names the computer.
        _ = try await home("browser-board")
        _ = try await home("browser-signin")
        _ = try await home("browser-paint")
        XCTAssertTrue(waitForLabel(app.staticTexts["browser-page-line"], prefix: "The crewmate asks you to sign in. Do it on"), app.debugDescription)
        XCTAssertFalse(app.buttons["browser-take"].exists, "Sign-in happens on the computer")
        picture("browser-sign-in")
    }

    // MARK: Steps only this part takes

    private func openBrowserFromCard() throws {
        let open = app.buttons["card-browser"]
        XCTAssertTrue(open.waitForPresence(timeout: 10), app.debugDescription)
        reveal(open); tapOnPhone(open)
        XCTAssertTrue(app.descendants(matching: .any)["browser-view"].waitForPresence(timeout: 10), app.debugDescription)
    }

    /// Point at holds the page; a tap at `spot` on it notes that place, with `comment`, in the queue.
    private func markPage(at spot: CGVector, comment: String) throws {
        let pointAt = app.buttons["browser-point-at"]
        XCTAssertTrue(pointAt.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(pointAt)
        XCTAssertTrue(waitForLabel(app.staticTexts["browser-page-line"], prefix: "Tap the place on the page"), app.debugDescription)
        let held = app.descendants(matching: .any).matching(identifier: "browser-held").firstMatch
        XCTAssertTrue(held.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(held.coordinate(withNormalizedOffset: spot))
        let commentField = app.textFields["browser-note-comment"]
        XCTAssertTrue(commentField.waitForPresence(timeout: 10), app.debugDescription)
        if !comment.isEmpty { focusForPhoneTyping(commentField, in: app); commentField.typeText(comment) }
        let queued = app.descendants(matching: .any).matching(identifier: "browser-note-1").firstMatch
        tapOnPhone(app.buttons["browser-note-add"])
        XCTAssertTrue(queued.waitForPresence(timeout: 10), app.debugDescription)
    }

    /// `words` sent to `target`, a segment of To, or to what the view chose when nil, by the field's Send.
    private func send(_ words: String, to target: String?) throws {
        if let target {
            let segment = app.segmentedControls["browser-to"].buttons[target]
            XCTAssertTrue(segment.waitForPresence(timeout: 10), app.debugDescription)
            tapOnPhone(segment)
        }
        let field = app.textViews["browser-field"].exists ? app.textViews["browser-field"] : app.textFields["browser-field"]
        XCTAssertTrue(field.waitForPresence(timeout: 10), app.debugDescription)
        focusForPhoneTyping(field, in: app); field.typeText(words)
        tapOnPhone(app.buttons["browser-send"])
        let empty = NSPredicate { _, _ in (field.value as? String).map { $0.isEmpty || $0 != words } ?? true }
        XCTAssertEqual(waitForPhonePredicate(empty, object: nil, timeout: 10), .completed, "The field keeps words it could not send")
        XCTAssertFalse(app.staticTexts["browser-problem"].exists, app.staticTexts["browser-problem"].label)
    }

    /// The test home's reading of the task's browser, once `done` holds of it.
    private func browserState(timeout: TimeInterval = 15, until done: ([String: Any]) -> Bool) async throws -> [String: Any] {
        let end = Date().addingTimeInterval(timeout)
        var state = try await home("browser-state", method: "GET")
        while !done(state) && Date() < end {
            try await Task.sleep(for: .milliseconds(250))
            state = try await home("browser-state", method: "GET")
        }
        XCTAssertTrue(done(state), "The task's browser never reached the step: \(state)")
        return state
    }

    private func waitForLabel(_ element: XCUIElement, prefix: String, timeout: TimeInterval = 15) -> Bool {
        waitForPhonePredicate(NSPredicate { _, _ in element.exists && element.label.hasPrefix(prefix) }, object: nil, timeout: timeout) == .completed
    }

    private func waitForSite(_ site: String) -> Bool {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", site)).firstMatch.waitForPresence(timeout: 15)
    }

    private func openGeneralSettings() throws {
        let settings = app.buttons["phone-settings"]
        XCTAssertTrue(settings.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(settings)
        let general = app.buttons["phone-settings-general"]
        XCTAssertTrue(general.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(general)
    }

    private func closeBrowserSettings() {
        let close = app.buttons["close-phone-settings"]
        tapOnPhone(close, repeatDiscarded: false)
        XCTAssertTrue(close.waitForAbsence(timeout: 10))
    }

    /// General scrolls in the sheet's own scroller: this drags it until `element` can be pressed.
    private func revealInSettings(_ element: XCUIElement) {
        for _ in 0..<6 where !(element.exists && element.isHittable) { app.swipeUp() }
        XCTAssertTrue(element.isHittable, app.debugDescription)
    }
}

private extension XCUIElement {
    /// Its words replaced with `text`, as a person selects all and types over them.
    @MainActor func clearAndType(_ text: String) {
        let current = value as? String ?? ""
        typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count) + text)
    }
}
