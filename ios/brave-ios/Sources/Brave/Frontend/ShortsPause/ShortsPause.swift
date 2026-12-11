// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import Foundation
import Preferences
import WebKit

// MARK: - Settings

extension Preferences {
  final class ShortsPause {
    static let isEnabled = Option<Bool>(key: "shorts-pause.enabled", default: true)
    static let startSeconds = Option<Int>(key: "shorts-pause.start-seconds", default: 5)
    static let addSeconds = Option<Int>(key: "shorts-pause.add-seconds", default: 1)
    static let everyShorts = Option<Int>(key: "shorts-pause.every-shorts", default: 2)
  }
}

// MARK: - Script configuration

/// The settings baked into `ShortsPauseScript.js`.
///
/// Used as the payload of `UserScriptType.shortsPause`, so each distinct set of
/// values gets its own cached script in `ScriptFactory`.
struct ShortsPauseConfiguration: Hashable, Encodable {
  static let startRange = 1...60
  static let addRange = 0...30
  static let everyRange = 1...20

  let startSeconds: Int
  let addSeconds: Int
  let everyShorts: Int

  // Home Pause: fixed, not in Settings. It grows with `addSeconds` and
  // `everyShorts` like the Shorts pause.
  /// Visible time on the YouTube home page before each home pause.
  let homeLimitSeconds = 60
  /// Length of the first home pause.
  let homeStartSeconds = 10

  /// The current settings, or `nil` when Shorts Pause is turned off.
  @MainActor static var current: ShortsPauseConfiguration? {
    guard Preferences.ShortsPause.isEnabled.value else { return nil }
    return ShortsPauseConfiguration(
      startSeconds: clamp(Preferences.ShortsPause.startSeconds.value, startRange),
      addSeconds: clamp(Preferences.ShortsPause.addSeconds.value, addRange),
      everyShorts: clamp(Preferences.ShortsPause.everyShorts.value, everyRange)
    )
  }

  private static func clamp(_ value: Int, _ range: ClosedRange<Int>) -> Int {
    min(max(value, range.lowerBound), range.upperBound)
  }

  /// Pause length for the n-th Short (1-based), e.g. 5, 5, 6, 6, 7, 7...
  func pauseSeconds(forShortNumber number: Int) -> Int {
    Self.pauseSeconds(start: startSeconds, number: number, add: addSeconds, every: everyShorts)
  }

  /// Pause length for the n-th home pause (1-based), e.g. 10, 10, 11, 11...
  func homePauseSeconds(forPauseNumber number: Int) -> Int {
    Self.pauseSeconds(start: homeStartSeconds, number: number, add: addSeconds, every: everyShorts)
  }

  // Same formula as `pauseSecondsFor` in ShortsPauseScript.js.
  private static func pauseSeconds(start: Int, number: Int, add: Int, every: Int) -> Int {
    start + ((max(number, 1) - 1) / max(every, 1)) * add
  }
}

// MARK: - User script

enum ShortsPauseScript {
  /// The only hosts the script is injected into.
  static let hosts: Set<String> = ["youtube.com", "www.youtube.com", "m.youtube.com"]

  /// The configuration to inject for a page, or `nil` if the page shouldn't get the script.
  @MainActor static func configuration(for url: URL) -> ShortsPauseConfiguration? {
    guard let host = url.host?.lowercased(), hosts.contains(host) else { return nil }
    return ShortsPauseConfiguration.current
  }

  static func makeUserScript(configuration: ShortsPauseConfiguration) throws -> WKUserScript {
    guard let path = Bundle.module.path(forResource: "ShortsPauseScript", ofType: "js") else {
      assertionFailure("ShortsPauseScript.js is missing from the bundle")
      throw ScriptLoadFailure.notFound
    }
    let template = try String(contentsOfFile: path, encoding: .utf8)
    let json = String(decoding: try JSONEncoder().encode(configuration), as: UTF8.self)

    return WKUserScript(
      source: template.replacingOccurrences(of: "$<shorts_pause_config>", with: json),
      injectionTime: .atDocumentStart,
      forMainFrameOnly: true,
      // An isolated world: shares the page's DOM but not its JavaScript.
      in: .defaultClient
    )
  }
}
