import XCTest

/// Use screen coordinates, including the lower edge of the filters. Activating an
/// accessibility element directly could miss a sibling stealing a physical tap.
final class TapChecks: XCTestCase {
    // A single accessibility query can take several seconds on a cold CI simulator.
    private let controlTimeout: TimeInterval = 20

    @MainActor private func launch() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["HEYKASA_API_ORIGIN"] = "http://127.0.0.1:1"
        app.launch()
        XCTAssertTrue(app.buttons["home.feature"].waitForExistence(timeout: controlTimeout))
        return app
    }

    @MainActor private func tap(_ app: XCUIApplication, _ id: String, y: CGFloat = 0.5,
                                file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons[id]
        let screen = app.frame
        // During the transition from the expanded player, XCUI can find the
        // button while SwiftUI still reports CGRect.null for the new layout.
        // Wait for a physical target, keeping the coordinate tap below.
        let deadline = ProcessInfo.processInfo.systemUptime + controlTimeout
        repeat {
            // Resolve the frame and enabled state together so they describe the same layout.
            if button.exists, let snapshot = try? button.snapshot(), snapshot.isEnabled {
                let rect = snapshot.frame
                let point = CGPoint(x: rect.midX, y: rect.minY + rect.height * y)
                if !rect.isEmpty && screen.contains(point) {
                    print("Tap \(id) at \(point) in \(rect)")
                    let location = CGVector(dx: point.x - screen.minX, dy: point.y - screen.minY)
                    app.coordinate(withNormalizedOffset: .zero).withOffset(location).tap()
                    return
                }
            }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
        } while ProcessInfo.processInfo.systemUptime < deadline
        XCTFail("No enabled tap target for \(id) inside \(screen): \(button.debugDescription)", file: file, line: line)
    }

    @MainActor private func waitForSelection(_ app: XCUIApplication, _ id: String,
                                             file: StaticString = #filePath, line: UInt = #line) {
        // Read the result of the original physical tap. Retapping could conceal a missed hit.
        let button = app.buttons[id]
        let deadline = ProcessInfo.processInfo.systemUptime + controlTimeout
        repeat {
            if let snapshot = try? button.snapshot(), snapshot.isSelected { return }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
        } while ProcessInfo.processInfo.systemUptime < deadline
        XCTFail("\(id) did not become selected after one tap: \(button.debugDescription)", file: file, line: line)
    }

    @MainActor private func filter(_ app: XCUIApplication, _ scope: String, _ index: Int, y: CGFloat = 0.5) {
        let id = "\(scope).filter.\(index)"
        tap(app, id, y: y)
        waitForSelection(app, id)
        XCTAssertFalse(app.buttons["player.collapse"].exists, "\(id) started playback")
        XCTAssertFalse(app.buttons["mini.expand"].exists)
    }

    @MainActor func testHomeFiltersAndCardDoNotOverlap() {
        let app = launch()
        for height: CGFloat in [0.5, 0.83] {
            for index in [1, 0, 2, 1, 2, 0] {
                filter(app, "home", index, y: height)
                XCTAssertEqual(app.buttons["home.feature"].exists, index == 0)
            }
        }
        tap(app, "home.feature")
        tap(app, "player.collapse")
        tap(app, "mini.expand")
        XCTAssertTrue(app.buttons["player.collapse"].waitForExistence(timeout: controlTimeout))
        tap(app, "player.collapse")
        let mini = app.buttons["mini.expand"]
        XCTAssertTrue(mini.waitForExistence(timeout: controlTimeout))
        XCTAssertLessThanOrEqual(mini.frame.height, 58, "Keep the controls in one row")
    }

    @MainActor func testSongTapRecordsSearchWithoutSubmit() {
        let app = launch()
        tap(app, "tab.1")
        waitForSelection(app, "tab.1")
        let field = app.textFields["search.field"]
        XCTAssertTrue(field.waitForExistence(timeout: controlTimeout))
        field.tap()
        field.typeText("Nirvana")
        // The hidden Home card can have exactly the same spoken Play label.
        tap(app, "search.play.0")
        XCTAssertTrue(app.buttons["player.collapse"].waitForExistence(timeout: controlTimeout))

        // Verify persistence from a fresh launch. The existing player test
        // exercises collapse, whose transition can report stale button frames.
        app.terminate()
        let reopened = launch()
        tap(reopened, "tab.1")
        waitForSelection(reopened, "tab.1")
        let recent = reopened.buttons["search.recent.0"]
        XCTAssertTrue(recent.waitForExistence(timeout: controlTimeout), reopened.debugDescription)
        XCTAssertEqual(recent.label.lowercased(), "nirvana")
    }

    @MainActor func testHeaderAndTabs() {
        let app = launch()
        tap(app, "home.settings")
        XCTAssertTrue(app.switches["Private listening"].waitForExistence(timeout: controlTimeout))
        tap(app, "panel.close")
        tap(app, "home.account")
        XCTAssertTrue(app.textFields["Email address"].waitForExistence(timeout: controlTimeout))
        tap(app, "panel.close")
        tap(app, "tab.1")
        waitForSelection(app, "tab.1")
        tap(app, "search.card.0")
        XCTAssertTrue(app.buttons["Play all"].waitForExistence(timeout: controlTimeout))
        tap(app, "panel.close")
        let field = app.textFields["search.field"]
        XCTAssertTrue(field.waitForExistence(timeout: controlTimeout))
        field.tap()
        field.typeText("Nirvana")
        for index in [1, 2, 0] { filter(app, "search", index) }
        tap(app, "Clear search")
        XCTAssertTrue(app.buttons["search.card.0"].waitForExistence(timeout: controlTimeout))
        tap(app, "tab.2")
        waitForSelection(app, "tab.2")
        for index in [1, 2, 0] { filter(app, "library", index) }
        let device = app.buttons["library.filter.3"]
        if !device.isHittable || device.frame.maxX > app.frame.maxX - 18 {
            app.buttons["library.filter.2"].swipeLeft()
        }
        filter(app, "library", 3)
        XCTAssertTrue(app.buttons["Import"].waitForExistence(timeout: controlTimeout))
        tap(app, "tab.3")
        XCTAssertTrue(app.staticTexts["Create"].waitForExistence(timeout: controlTimeout))
        tap(app, "panel.close")
        tap(app, "tab.0")
        XCTAssertTrue(app.buttons["home.feature"].waitForExistence(timeout: controlTimeout))
    }
}
