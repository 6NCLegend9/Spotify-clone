import XCTest

/// Use screen coordinates, including the lower edge of the filters. Activating an
/// accessibility element directly could miss a sibling stealing a physical tap.
final class TapChecks: XCTestCase {
    @MainActor private func launch() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["HEYKASA_API_ORIGIN"] = "http://127.0.0.1:1"
        app.launch()
        XCTAssertTrue(app.buttons["home.feature"].waitForExistence(timeout: 10))
        return app
    }

    @MainActor private func tap(_ app: XCUIApplication, _ id: String, y: CGFloat = 0.5,
                                file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons[id]
        XCTAssertTrue(button.waitForExistence(timeout: 5), id, file: file, line: line)
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: button)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 4), .completed, id, file: file, line: line)
        let rect = button.frame
        let location = CGVector(dx: rect.midX - app.frame.minX, dy: rect.minY + rect.height * y - app.frame.minY)
        app.coordinate(withNormalizedOffset: .zero).withOffset(location).tap()
    }

    @MainActor private func filter(_ app: XCUIApplication, _ scope: String, _ index: Int, y: CGFloat = 0.5) {
        let id = "\(scope).filter.\(index)"
        tap(app, id, y: y)
        let selected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "selected == true"), object: app.buttons[id])
        XCTAssertEqual(XCTWaiter.wait(for: [selected], timeout: 3), .completed, id)
        XCTAssertFalse(app.buttons["player.collapse"].exists, "\(id) started playback")
        XCTAssertFalse(app.buttons["mini.expand"].exists)
    }

    @MainActor func testHomeFiltersAndCardDoNotOverlap() {
        let app = launch()
        for height: CGFloat in [0.5, 0.83] {
            for index in [0, 1, 0, 2, 1, 2, 0] {
                filter(app, "home", index, y: height)
                XCTAssertEqual(app.buttons["home.feature"].exists, index == 0)
            }
        }
        tap(app, "home.feature")
        tap(app, "player.collapse")
        tap(app, "mini.expand")
        tap(app, "player.collapse")
        XCTAssertTrue(app.buttons["mini.expand"].waitForExistence(timeout: 3))
    }

    @MainActor func testHeaderAndTabs() {
        let app = launch()
        tap(app, "home.settings")
        XCTAssertTrue(app.switches["Private listening"].waitForExistence(timeout: 4))
        tap(app, "panel.close")
        tap(app, "home.account")
        XCTAssertTrue(app.textFields["Email address"].waitForExistence(timeout: 4))
        tap(app, "panel.close")
        tap(app, "tab.1")
        tap(app, "search.card.0")
        tap(app, "panel.close")
        let field = app.textFields["search.field"]
        field.tap()
        field.typeText("Nirvana")
        for index in [1, 2, 0] { filter(app, "search", index) }
        tap(app, "Clear search")
        tap(app, "tab.2")
        for index in [1, 2, 0] { filter(app, "library", index) }
        let device = app.buttons["library.filter.3"]
        if !device.isHittable || device.frame.maxX > app.frame.maxX - 18 {
            app.buttons["library.filter.2"].swipeLeft()
        }
        filter(app, "library", 3)
        XCTAssertTrue(app.buttons["Import"].waitForExistence(timeout: 3))
        tap(app, "tab.3")
        XCTAssertTrue(app.staticTexts["Create"].waitForExistence(timeout: 3))
        tap(app, "panel.close")
        tap(app, "tab.0")
        XCTAssertTrue(app.buttons["home.feature"].waitForExistence(timeout: 3))
    }
}
