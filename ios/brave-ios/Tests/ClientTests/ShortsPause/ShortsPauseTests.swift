// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import Preferences
import WebKit
import XCTest

@testable import Brave

// Swift side of Shorts Pause and Home Pause. The page behaviour of
// ShortsPauseScript.js is tested in Tests/ShortsPause/ShortsPauseScript.test.ts.
final class ShortsPauseTests: XCTestCase {
  private let defaults = ShortsPauseConfiguration(startSeconds: 5, addSeconds: 1, everyShorts: 2)

  // Tests may run inside the app on a real device: start from the defaults,
  // then put back whatever the user had.
  private var savedSettings: (Bool, Int, Int, Int)?

  override func setUp() {
    super.setUp()
    MainActor.assumeIsolated {
      let prefs = Preferences.ShortsPause.self
      savedSettings = (
        prefs.isEnabled.value, prefs.startSeconds.value, prefs.addSeconds.value,
        prefs.everyShorts.value
      )
      prefs.isEnabled.reset()
      prefs.startSeconds.reset()
      prefs.addSeconds.reset()
      prefs.everyShorts.reset()
    }
  }

  override func tearDown() {
    MainActor.assumeIsolated {
      if let (isEnabled, start, add, every) = savedSettings {
        let prefs = Preferences.ShortsPause.self
        prefs.isEnabled.value = isEnabled
        prefs.startSeconds.value = start
        prefs.addSeconds.value = add
        prefs.everyShorts.value = every
      }
    }
    super.tearDown()
  }

  // MARK: - Pause lengths

  func testShortsPausesGrowWithDefaults() {
    let lengths = (1...7).map { defaults.pauseSeconds(forShortNumber: $0) }
    XCTAssertEqual(lengths, [5, 5, 6, 6, 7, 7, 8])
  }

  func testShortsPausesUseCustomValues() {
    let configuration = ShortsPauseConfiguration(startSeconds: 3, addSeconds: 2, everyShorts: 1)
    let lengths = (1...4).map { configuration.pauseSeconds(forShortNumber: $0) }
    XCTAssertEqual(lengths, [3, 5, 7, 9])
  }

  func testShortsPausesStayFixedWithNoStep() {
    let configuration = ShortsPauseConfiguration(startSeconds: 8, addSeconds: 0, everyShorts: 3)
    let lengths = (1...5).map { configuration.pauseSeconds(forShortNumber: $0) }
    XCTAssertEqual(lengths, [8, 8, 8, 8, 8])
  }

  func testPauseLengthHandlesOutOfRangeInput() {
    // Numbers below 1 count as the first pause.
    XCTAssertEqual(defaults.pauseSeconds(forShortNumber: 0), 5)
    XCTAssertEqual(defaults.pauseSeconds(forShortNumber: -3), 5)
    // "Every 0 Shorts" must not divide by zero.
    let everyZero = ShortsPauseConfiguration(startSeconds: 5, addSeconds: 1, everyShorts: 0)
    XCTAssertEqual(everyZero.pauseSeconds(forShortNumber: 3), 7)
  }

  func testHomeDefaults() {
    XCTAssertEqual(defaults.homeLimitSeconds, 60)
    XCTAssertEqual(defaults.homeStartSeconds, 10)
  }

  func testHomePausesGrowWithDefaults() {
    let lengths = (1...7).map { defaults.homePauseSeconds(forPauseNumber: $0) }
    XCTAssertEqual(lengths, [10, 10, 11, 11, 12, 12, 13])
  }

  func testHomePausesUseShortsStepAndInterval() {
    let configuration = ShortsPauseConfiguration(startSeconds: 3, addSeconds: 5, everyShorts: 1)
    let lengths = (1...3).map { configuration.homePauseSeconds(forPauseNumber: $0) }
    // Starts at 10 whatever the Shorts start is.
    XCTAssertEqual(lengths, [10, 15, 20])
  }

  // MARK: - Settings

  @MainActor func testCurrentIsNilWhenDisabled() {
    Preferences.ShortsPause.isEnabled.value = false
    XCTAssertNil(ShortsPauseConfiguration.current)
  }

  @MainActor func testCurrentUsesDefaultSettings() {
    XCTAssertEqual(ShortsPauseConfiguration.current, defaults)
  }

  @MainActor func testCurrentUsesSavedSettings() {
    Preferences.ShortsPause.startSeconds.value = 12
    Preferences.ShortsPause.addSeconds.value = 3
    Preferences.ShortsPause.everyShorts.value = 4
    XCTAssertEqual(
      ShortsPauseConfiguration.current,
      ShortsPauseConfiguration(startSeconds: 12, addSeconds: 3, everyShorts: 4)
    )
  }

  @MainActor func testCurrentClampsOutOfRangeSettings() {
    Preferences.ShortsPause.startSeconds.value = 0
    Preferences.ShortsPause.addSeconds.value = 99
    Preferences.ShortsPause.everyShorts.value = -1
    XCTAssertEqual(
      ShortsPauseConfiguration.current,
      ShortsPauseConfiguration(
        startSeconds: ShortsPauseConfiguration.startRange.lowerBound,
        addSeconds: ShortsPauseConfiguration.addRange.upperBound,
        everyShorts: ShortsPauseConfiguration.everyRange.lowerBound
      )
    )
  }

  // MARK: - Which pages get the script

  @MainActor func testInjectedOnYouTubeHosts() {
    for url in [
      "https://youtube.com/",
      "https://www.youtube.com/shorts/abc",
      "https://m.youtube.com/",
      "https://M.YouTube.com/watch?v=abc",
    ] {
      XCTAssertNotNil(ShortsPauseScript.configuration(for: URL(string: url)!), url)
    }
  }

  @MainActor func testNotInjectedElsewhere() {
    for url in [
      "https://music.youtube.com/",
      "https://youtu.be/abc",
      "https://example.com/shorts/abc",
      "https://notyoutube.com/",
      "https://youtube.com.example.com/",
    ] {
      XCTAssertNil(ShortsPauseScript.configuration(for: URL(string: url)!), url)
    }
  }

  @MainActor func testNotInjectedWhenDisabled() {
    Preferences.ShortsPause.isEnabled.value = false
    XCTAssertNil(ShortsPauseScript.configuration(for: URL(string: "https://m.youtube.com/")!))
  }

  // MARK: - The user script

  func testUserScriptHasConfigBakedIn() throws {
    let configuration = ShortsPauseConfiguration(startSeconds: 7, addSeconds: 2, everyShorts: 3)
    let script = try ShortsPauseScript.makeUserScript(configuration: configuration)

    XCTAssertFalse(script.source.contains("$<shorts_pause_config>"))
    let config = try XCTUnwrap(embeddedConfig(in: script.source))
    XCTAssertEqual(config["startSeconds"], 7)
    XCTAssertEqual(config["addSeconds"], 2)
    XCTAssertEqual(config["everyShorts"], 3)
    XCTAssertEqual(config["homeLimitSeconds"], 60)
    XCTAssertEqual(config["homeStartSeconds"], 10)
  }

  func testUserScriptInjection() throws {
    let script = try ShortsPauseScript.makeUserScript(configuration: defaults)
    XCTAssertEqual(script.injectionTime, .atDocumentStart)
    XCTAssertTrue(script.isForMainFrameOnly)
    XCTAssertTrue(script.source.contains("__braveShortsPauseInstalled"))
  }

  func testScriptFactoryCachesPerConfiguration() throws {
    let factory = ScriptFactory()
    let other = ShortsPauseConfiguration(startSeconds: 9, addSeconds: 1, everyShorts: 2)

    let script1 = try factory.makeScript(for: .shortsPause(defaults))
    let script2 = try factory.makeScript(for: .shortsPause(defaults))
    let script3 = try factory.makeScript(for: .shortsPause(other))

    XCTAssertTrue(script1 === script2)
    XCTAssertFalse(script1 === script3)
    XCTAssertNotEqual(script1.source, script3.source)
  }

  /// The JSON object the script was built with, read back from its source.
  private func embeddedConfig(in source: String) -> [String: Int]? {
    guard let start = source.range(of: "const config = "),
      let end = source[start.upperBound...].firstIndex(of: "\n")
    else { return nil }
    let json = Data(source[start.upperBound..<end].utf8)
    return try? JSONDecoder().decode([String: Int].self, from: json)
  }
}
