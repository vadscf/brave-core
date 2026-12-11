// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import Preferences
import Static
import SwiftUI
import UIKit

struct ShortsPauseSettingsView: View {
  @ObservedObject private var isEnabled = Preferences.ShortsPause.isEnabled
  @ObservedObject private var startSeconds = Preferences.ShortsPause.startSeconds
  @ObservedObject private var addSeconds = Preferences.ShortsPause.addSeconds
  @ObservedObject private var everyShorts = Preferences.ShortsPause.everyShorts

  var body: some View {
    Form {
      Section {
        Toggle("Shorts Pause", isOn: $isEnabled.value)
      } footer: {
        Text(
          "Shows a countdown before each new YouTube Short, and after every "
            + "minute on the YouTube home page. Changes apply the next time a YouTube page loads."
        )
      }

      Section {
        Stepper(value: $startSeconds.value, in: ShortsPauseConfiguration.startRange) {
          LabeledContent("Starting pause", value: "\(startSeconds.value) s")
        }
        Stepper(value: $addSeconds.value, in: ShortsPauseConfiguration.addRange) {
          LabeledContent("Seconds to add", value: "+\(addSeconds.value) s")
        }
        Stepper(value: $everyShorts.value, in: ShortsPauseConfiguration.everyRange) {
          LabeledContent(
            "Add every",
            value: everyShorts.value == 1 ? "1 Short" : "\(everyShorts.value) Shorts"
          )
        }
      } header: {
        Text("Pause length")
      } footer: {
        Text(examplePauses)
      }
      .disabled(!isEnabled.value)

      Section {
        Button("Reset to defaults") {
          startSeconds.reset()
          addSeconds.reset()
          everyShorts.reset()
        }
      }
      .disabled(!isEnabled.value)
    }
    .navigationTitle("Shorts Pause")
  }

  private var examplePauses: String {
    let configuration = ShortsPauseConfiguration(
      startSeconds: startSeconds.value,
      addSeconds: addSeconds.value,
      everyShorts: everyShorts.value
    )
    let seconds = (1...6).map { "\(configuration.pauseSeconds(forShortNumber: $0))" }
    let homeSeconds = (1...6).map { "\(configuration.homePauseSeconds(forPauseNumber: $0))" }
    return "Shorts pauses: \(seconds.joined(separator: ", ")), … seconds.\n"
      + "Home pauses: \(homeSeconds.joined(separator: ", ")), … seconds.\n"
      + "The counts start again when you reload or close the tab."
  }
}

extension ShortsPauseSettingsView {
  /// The row shown in Settings → Features. `push` shows the settings screen.
  @MainActor static func settingsRow(push: @escaping (UIViewController) -> Void) -> Row {
    Row(
      text: "Shorts Pause",
      selection: {
        push(UIHostingController(rootView: ShortsPauseSettingsView()))
      },
      image: UIImage(systemName: "pause.circle"),
      accessory: .disclosureIndicator
    )
  }
}
