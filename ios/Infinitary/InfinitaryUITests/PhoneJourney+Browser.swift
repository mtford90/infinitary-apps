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
    /// 1. The view shows pictures of the computer's page, which the phone watches and sizes to its page area, with the
    ///    card's column beside the page on an iPad and in a sheet under it on an iPhone; a touch sends nothing until
    ///    Take control, then a tap reaches the page at the place it touched, a drag scrolls it and keys type there,
    ///    until Return control; from the press of Return on, while it is on its way too, a touch sends nothing again.
    /// 2. Point at marks the held picture; the card's thread keeps the reply with its note and the marked picture, the
    ///    crewmate hears the words, and the first mate hears the note's lines without a picture.
    /// 3. An http address goes to pictures until Settings, General, Trusted web addresses lists its exact origin, which
    ///    refuses an address that is not one; then the phone opens the page itself, in a store that keeps nothing once
    ///    the view goes, and keeps no download and no address off the list. Point at marks the copy too, and the
    ///    crewmate gets its marked picture. A sign-in request takes the copy away for the computer's pictures until it
    ///    ends. A door in control to the deck the captain already holds shows the computer's page and Return control.
    ///    Removing the address sends the page back to pictures.
    /// 4. The task record's Browser line opens the same view, without This card.
    /// 5. A sign-in request comes before a mark being written, which waits for it to end; it leaves Take control off and
    ///    names the computer to sign in on; once the computer holds the page for it, the phone offers no keyboard and a
    ///    touch sends nothing.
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
        try assertLayout(of: pictures)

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
        // The page's field takes the keyboard just after the press, so a key typed before the keyboard rises is lost,
        // as it is for a person who types before it shows.
        XCTAssertTrue(app.keyboards.firstMatch.waitForPresence(timeout: 10), app.debugDescription)
        app.typeKey("o", modifierFlags: [])
        app.typeKey("k", modifierFlags: [])
        state = try await browserState { (($0["inputs"] as? [[String: Any]]) ?? []).filter { $0["kind"] as? String == "key" }.count >= 4 }
        let keys = (state["inputs"] as? [[String: Any]] ?? []).filter { $0["kind"] as? String == "key" && $0["type"] as? String == "down" }
        XCTAssertEqual(keys.map { $0["text"] as? String }, ["o", "k"], "\(keys)")
        // A drag up the picture scrolls the page down where it began.
        let from = pictures.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -160)), withVelocity: .slow, thenHoldForDuration: 0.1)
        state = try await browserState { (($0["inputs"] as? [[String: Any]]) ?? []).contains { $0["kind"] as? String == "wheel" } }
        let wheels = (state["inputs"] as? [[String: Any]] ?? []).filter { $0["kind"] as? String == "wheel" }
        XCTAssertTrue(wheels.allSatisfy { ($0["deltaY"] as? Double ?? 0) > 0 }, "\(wheels)")
        XCTAssertGreaterThan(wheels.compactMap { $0["deltaY"] as? Double }.reduce(0, +), 40, "\(wheels)")
        picture("browser-control")
        // While Return control is on its way the computer still has the page as the captain's, yet a touch sends
        // nothing: the test home holds the Return until the touch has had its chance.
        _ = try await home("hold-card-action", body: #"{"channel":"inf:browser:return"}"#)
        tapOnPhone(giveBack)
        _ = try await home("card-action-held")
        let pending = (try await home("browser-state", method: "GET")["inputs"] as? [Any])?.count
        tapOnPhone(pictures.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)))
        try await Task.sleep(for: .seconds(1))
        state = try await home("browser-state", method: "GET")
        XCTAssertEqual((state["fact"] as? [String: Any])?["control"] as? String, "captain", "\(state)")
        XCTAssertEqual((state["inputs"] as? [Any])?.count, pending, "\(state)")
        _ = try await home("release-card-action")
        state = try await browserState { ($0["fact"] as? [String: Any])?["control"] == nil }
        XCTAssertTrue(take.waitForPresence(timeout: 10), app.debugDescription)
        // Once returned, a touch sends nothing again.
        let returned = (state["inputs"] as? [Any])?.count
        tapOnPhone(pictures.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)))
        try await Task.sleep(for: .seconds(1))
        state = try await home("browser-state", method: "GET")
        XCTAssertEqual((state["inputs"] as? [Any])?.count, returned, "\(state)")

        // 2. Point at marks the held picture; This card's reply carries the note and the marked picture.
        try markPage(at: CGVector(dx: 0.5, dy: 0.45), comment: "Make this button bigger")
        // Both themes, for the change's hero picture (release-notes/pictures/).
        try await heroThemes("browser-point-at", showing: app.descendants(matching: .any)["browser-note-1"])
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
        // The computer kept it: the card's thread holds the reply, its note and its one picture.
        state = try await browserState { !(($0["thread"] as? [Any]) ?? []).isEmpty }
        let kept = try XCTUnwrap((state["thread"] as? [[String: Any]])?.last)
        XCTAssertTrue((kept["text"] as? String ?? "").contains("Bigger, please"), "\(kept)")
        XCTAssertEqual(kept["notes"] as? Int, 1, "\(kept)")
        XCTAssertEqual(kept["pictures"] as? Int, 1, "\(kept)")

        // The crewmate hears the words; the first mate hears the note's lines and never a picture.
        try send("Check it on a small screen", to: "Crewmate")
        state = try await browserState { (($0["writes"] as? [[String: Any]]) ?? []).contains { $0["channel"] as? String == "inf:task:steer" } }
        let steer = try XCTUnwrap((state["writes"] as? [[String: Any]])?.first { $0["channel"] as? String == "inf:task:steer" }?["args"] as? [Any])
        XCTAssertEqual(steer.prefix(2).compactMap { $0 as? String }, [fixture["taskId"] as? String, "Check it on a small screen"].compactMap { $0 })
        state = try await browserState { (($0["steered"] as? [[String: Any]]) ?? []).contains { ($0["text"] as? String ?? "").contains("Check it on a small screen") } }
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
        // WebKit may open a connection toward a link as it is touched, before the copy refuses it, so the proxy's
        // tunnels cannot show the refusal; the copy staying on the deck does.
        XCTAssertTrue(copy.staticTexts[deckTitle].exists, app.debugDescription)
        XCTAssertFalse(copy.staticTexts["Harbour board"].exists, app.debugDescription)
        // Show the computer's page goes back to its pictures, and the copy's cookie went with the view.
        tapOnPhone(app.buttons["browser-show-computer"])
        XCTAssertTrue(waitForLabel(source, prefix: "Pictures of the page on"), source.label)
        tapOnPhone(app.buttons["browser-show-phone"])
        XCTAssertTrue(app.webViews["browser-direct-page"].staticTexts["First visit"].waitForPresence(timeout: 20), app.debugDescription)
        state = try await home("browser-state", method: "GET")
        let deckVisits = (state["direct"] as? [[String: Any]] ?? []).filter { $0["path"] as? String == "/deck" }
        XCTAssertTrue(deckVisits.allSatisfy { $0["cookie"] is NSNull }, "Each copy starts with no site data: \(deckVisits)")
        // Point at marks the copy, and the crewmate gets the words with the copy's marked picture.
        try markPage(at: CGVector(dx: 0.5, dy: 0.3), comment: "This one")
        try send("The deck's Save button", to: "Crewmate")
        state = try await browserState { (($0["steered"] as? [[String: Any]]) ?? []).contains { ($0["text"] as? String ?? "").contains("The deck's Save button") } }
        let marked = try XCTUnwrap((state["steered"] as? [[String: Any]])?.last { ($0["text"] as? String ?? "").contains("The deck's Save button") })
        XCTAssertEqual(marked["pictures"] as? Int, 1, "\(marked)")
        // A sign-in happens on the computer: while one is asked for, the copy goes, so nothing on the phone reaches the
        // page, and the view shows the computer's pictures and names it; once withdrawn the copy comes back.
        _ = try await home("browser-signin")
        XCTAssertTrue(waitForLabel(line, prefix: "The crewmate asks you to sign in. Do it on"), line.label)
        XCTAssertTrue(waitForLabel(source, prefix: "Pictures of the page on"), source.label)
        XCTAssertTrue(app.webViews["browser-direct-page"].waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertFalse(app.buttons["browser-show-phone"].exists, "No copy on the phone during a sign-in")
        XCTAssertFalse(app.buttons["browser-take"].exists, "Sign-in happens on the computer")
        picture("browser-direct-sign-in")
        _ = try await home("browser-withdraw")
        XCTAssertTrue(waitForLabel(source, prefix: "This phone's own copy of the page"), source.label)
        XCTAssertTrue(app.webViews["browser-direct-page"].waitForPresence(timeout: 20), app.debugDescription)
        tapOnPhone(app.buttons["browser-done"])

        // A door in control to the trusted deck, which the captain already holds on the computer: the view shows the
        // computer's page it names, not the phone's copy, and offers Return control with no Take to press.
        state = try await home("browser-take-on-computer")
        XCTAssertEqual((state["fact"] as? [String: Any])?["control"] as? String, "captain", "\(state)")
        let door = try await home("browser-door-card")
        showCard(try XCTUnwrap(door["title"] as? String))
        try openBrowserFromCard()
        XCTAssertTrue(waitForLabel(source, prefix: "Pictures of the page on"), source.label)
        XCTAssertFalse(app.webViews["browser-direct-page"].exists, app.debugDescription)
        XCTAssertTrue(app.buttons["browser-return"].waitForPresence(timeout: 10), app.debugDescription)
        XCTAssertFalse(app.buttons["browser-take"].exists, app.debugDescription)
        picture("browser-door-held")
        tapOnPhone(app.buttons["browser-return"])
        state = try await browserState { ($0["fact"] as? [String: Any])?["control"] == nil }
        // The door took its browser once: given back, it stays the crewmate's.
        XCTAssertTrue(app.buttons["browser-take"].waitForPresence(timeout: 10), app.debugDescription)
        try await Task.sleep(for: .seconds(3))
        state = try await home("browser-state", method: "GET")
        XCTAssertNil((state["fact"] as? [String: Any])?["control"], "\(state)")
        tapOnPhone(app.buttons["browser-done"])

        // Removing the address from the list sends the deck back to pictures.
        try openGeneralSettings()
        let remove = app.buttons["trusted-address-remove-\(origin)"]
        revealInSettings(remove)
        tapOnPhone(remove)
        XCTAssertTrue(row.waitForAbsence(timeout: 10), app.debugDescription)
        XCTAssertTrue(none.waitForPresence(timeout: 10), app.debugDescription)
        closeBrowserSettings()
        showCard(title)
        try openBrowserFromCard()
        XCTAssertTrue(waitForLabel(source, prefix: "Pictures of the page on"), source.label)
        XCTAssertFalse(app.webViews["browser-direct-page"].exists, app.debugDescription)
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

        // 5. A sign-in request comes before a mark being written: the held picture steps aside for the computer's line,
        //    and the mark and its comment wait for the request to end.
        _ = try await home("browser-board")
        _ = try await browserState { $0["watched"] as? Bool == true && !(($0["sizes"] as? [Any]) ?? []).isEmpty }
        let boardPainted = try await home("browser-paint")
        XCTAssertEqual(boardPainted["painted"] as? Bool, true, "\(boardPainted)")
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "browser-pictures").firstMatch.waitForPresence(timeout: 10),
                      app.debugDescription)
        let pointAt = app.switches["browser-point-at"]
        XCTAssertTrue(pointAt.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(pointAt)
        let held = app.descendants(matching: .any).matching(identifier: "browser-held").firstMatch
        XCTAssertTrue(held.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(held.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)))
        let draft = app.textFields["browser-note-comment"]
        XCTAssertTrue(draft.waitForPresence(timeout: 10), app.debugDescription)
        focusForPhoneTyping(draft, in: app); draft.typeText("Under the sign-in")
        _ = try await home("browser-signin")
        XCTAssertTrue(waitForLabel(app.staticTexts["browser-page-line"], prefix: "The crewmate asks you to sign in. Do it on"), app.debugDescription)
        XCTAssertTrue(held.waitForAbsence(timeout: 10), "The held picture steps aside for the sign-in")
        XCTAssertFalse(pointAt.exists, "No Point at during a sign-in")
        XCTAssertEqual(draft.value as? String, "Under the sign-in", "The mark being written waits")
        _ = try await home("browser-withdraw")
        XCTAssertTrue(held.waitForPresence(timeout: 15), app.debugDescription)
        XCTAssertEqual(draft.value as? String, "Under the sign-in", "The mark comes back with its comment")
        tapOnPhone(app.buttons["browser-note-add"])
        XCTAssertTrue(app.descendants(matching: .any)["browser-note-1"].waitForPresence(timeout: 10), app.debugDescription)
        lowerSheet()
        tapOnPhone(pointAt)
        XCTAssertTrue(held.waitForAbsence(timeout: 10), app.debugDescription)

        // A sign-in request: no Take control, and the page line names the computer.
        _ = try await home("browser-signin")
        _ = try await home("browser-paint")
        XCTAssertTrue(waitForLabel(app.staticTexts["browser-page-line"], prefix: "The crewmate asks you to sign in. Do it on"), app.debugDescription)
        XCTAssertFalse(app.buttons["browser-take"].exists, "Sign-in happens on the computer")
        picture("browser-sign-in")
        // The captain takes the page on the computer to sign in: the phone may give it back, but offers no keyboard,
        // and a touch on the pictures still sends nothing.
        state = try await home("browser-take-on-computer")
        XCTAssertEqual((state["fact"] as? [String: Any])?["control"] as? String, "captain", "\(state)")
        XCTAssertTrue(app.buttons["browser-return"].waitForPresence(timeout: 10), app.debugDescription)
        _ = try await home("browser-paint")
        XCTAssertTrue(waitForLabel(app.staticTexts["browser-page-line"], prefix: "The crewmate asks you to sign in. Do it on"), app.debugDescription)
        XCTAssertFalse(app.buttons["browser-keyboard"].exists, "No typing on the phone during a sign-in")
        let heldInputs = (state["inputs"] as? [Any])?.count
        let signInPictures = app.descendants(matching: .any).matching(identifier: "browser-pictures").firstMatch
        XCTAssertTrue(signInPictures.waitForPresence(timeout: 10), app.debugDescription)
        tapOnPhone(signInPictures.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)))
        try await Task.sleep(for: .seconds(1))
        state = try await home("browser-state", method: "GET")
        XCTAssertEqual((state["inputs"] as? [Any])?.count, heldInputs, "\(state)")
    }

    // MARK: Steps only this part takes

    /// The card's column sits beside the page on an iPad and in a sheet under it on an iPhone.
    private func assertLayout(of page: XCUIElement) throws {
        let column = app.descendants(matching: .any).matching(identifier: "browser-column").firstMatch
        XCTAssertTrue(column.waitForPresence(timeout: 10), app.debugDescription)
        let window = app.windows.firstMatch.frame, shown = page.frame, side = column.frame
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCTAssertGreaterThanOrEqual(side.minX, shown.maxX - 2, "The column is to the right of the page: \(side) \(shown)")
            XCTAssertLessThan(side.width, window.width / 2, "\(side) \(window)")
            XCTAssertLessThan(abs(side.minY - shown.minY), 40, "Page and column share the top: \(side) \(shown)")
        } else {
            XCTAssertGreaterThan(side.minY, shown.minY + 100, "The column's sheet is under the page's top: \(side) \(shown)")
            XCTAssertGreaterThan(side.width, window.width * 0.9, "The sheet spans the phone: \(side) \(window)")
            XCTAssertGreaterThan(shown.width, window.width * 0.9, "The page spans the phone: \(shown) \(window)")
        }
    }

    /// Both themes of the view, for the change's hero picture. The page's pictures stay as the computer drew them in
    /// either theme, so the whole-screen brightness `appearances` confirms cannot hold over a light page; `shown`, a
    /// part of the card's column, drawing differently is the sign each theme reached the view. An iPad turns on its side
    /// for them, since a hero picture is landscape and the page, its mark and the column's field then fit one crop.
    private func heroThemes(_ name: String, showing shown: XCUIElement) async throws {
        let turns = UIDevice.current.userInterfaceIdiom == .pad
        if turns { turnPhone(to: .landscapeLeft, in: app, moving: shown.firstMatch) }
        let light = waitForRedraw(shown.firstMatch, from: nil)
        picture(name)
        _ = try await home("display-dark", budget: displayBudget)
        app.activate()
        let dark = waitForRedraw(shown.firstMatch, from: light)
        XCTAssertNotNil(dark, "The column never drew dark")
        picture(name + "-dark")
        _ = try await home("display-light", budget: displayBudget)
        app.activate()
        XCTAssertNotNil(waitForRedraw(shown.firstMatch, from: dark), "The column never drew light again")
        if turns { turnPhone(to: .portrait, in: app, moving: shown.firstMatch) }
    }

    private func openBrowserFromCard() throws {
        let open = app.buttons["card-browser"]
        XCTAssertTrue(open.waitForPresence(timeout: 10), app.debugDescription)
        reveal(open); tapOnPhone(open)
        XCTAssertTrue(app.descendants(matching: .any)["browser-view"].waitForPresence(timeout: 10), app.debugDescription)
    }

    /// Point at holds the page; a tap at `spot` on it notes that place, with `comment`, in the queue.
    private func markPage(at spot: CGVector, comment: String) throws {
        let pointAt = app.switches["browser-point-at"]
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
        lowerSheet()
    }

    /// On an iPhone the sheet rises over the page while its field holds the keyboard, as it does after a send; a person
    /// drags it down by its grabber to reach the page and its controls again. An iPad's column has no sheet.
    private func lowerSheet() {
        let top = app.buttons["browser-done"]
        for _ in 0..<3 where !top.isHittable {
            let grabber = app.buttons["Sheet Grabber"].firstMatch
            guard grabber.exists else { break }
            grabber.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(
                forDuration: 0.1, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)))
            _ = waitForPhonePredicate(NSPredicate { _, _ in top.isHittable }, object: nil, timeout: 3)
        }
        XCTAssertTrue(top.isHittable, app.debugDescription)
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
