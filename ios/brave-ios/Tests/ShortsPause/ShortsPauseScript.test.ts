// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Behaviour tests for ShortsPauseScript.js (Shorts Pause and Home Pause).
// Each test runs the real script in a fresh JSDOM page with a fake clock, so
// minutes of YouTube use take no real time.
//
// Run: pnpm test-unit ios/brave-ios/Tests/ShortsPause

import fs from 'node:fs'
import path from 'node:path'
import { JSDOM, VirtualConsole } from 'jsdom'

const scriptPath = path.join(
  __dirname,
  '../../Sources/Brave/Frontend/ShortsPause/ShortsPauseScript.js',
)
const scriptTemplate = fs.readFileSync(scriptPath, 'utf8')

// Same defaults as Preferences.ShortsPause and ShortsPauseConfiguration.
const defaultConfig = {
  startSeconds: 5,
  addSeconds: 1,
  everyShorts: 2,
  homeLimitSeconds: 60,
  homeStartSeconds: 10,
}

interface Timer {
  fn: () => void
  ms: number
  next: number
  repeat: boolean
  active: boolean
}

// A page running the script, plus helpers to drive it.
class Page {
  dom: JSDOM
  window: any
  document: any
  now = 1_000_000
  visibility = 'visible'
  // Page loads the script asked for (location.assign / location.reload).
  navigations = 0
  private timers: Timer[] = []
  private config: object

  constructor(
    options: {
      config?: Partial<typeof defaultConfig>
      path?: string
      carry?: number
      homeCarry?: number
    } = {},
  ) {
    // jsdom doesn't do navigation; it reports it here instead.
    const virtualConsole = new VirtualConsole()
    virtualConsole.on('jsdomError', (error: Error) => {
      if (error.message.startsWith('Not implemented: navigation')) {
        this.navigations += 1
      }
    })
    this.dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://m.youtube.com' + (options.path ?? '/'),
      runScripts: 'outside-only',
      virtualConsole,
    })
    this.window = this.dom.window
    this.document = this.window.document
    this.installFakes()
    const storage = this.window.sessionStorage
    if (options.carry !== undefined) {
      storage.setItem('__braveShortsPauseCarry', String(options.carry))
    }
    if (options.homeCarry !== undefined) {
      storage.setItem('__braveShortsPauseHomeCarry', String(options.homeCarry))
    }
    this.config = { ...defaultConfig, ...options.config }
    this.runScript(this.config)
  }

  // The page the script's reload / home button would open: a fresh page with
  // this tab's session storage (where the counts are carried over).
  reloaded(): Page {
    const carried = (key: string) => {
      const value = this.window.sessionStorage.getItem(key)
      return value === null ? undefined : Number(value)
    }
    return new Page({
      config: this.config as Partial<typeof defaultConfig>,
      path: this.window.location.pathname,
      carry: carried('__braveShortsPauseCarry'),
      homeCarry: carried('__braveShortsPauseHomeCarry'),
    })
  }

  runScript(config: object = defaultConfig) {
    this.window.eval(
      scriptTemplate.replace('$<shorts_pause_config>', JSON.stringify(config)),
    )
  }

  private installFakes() {
    const w = this.window
    w.Date.now = () => this.now
    const add = (fn: () => void, ms: number, repeat: boolean) => {
      const timer = { fn, ms, next: this.now + ms, repeat, active: true }
      this.timers.push(timer)
      return timer
    }
    w.setInterval = (fn: () => void, ms: number) => add(fn, ms, true)
    w.setTimeout = (fn: () => void, ms: number) => add(fn, ms, false)
    w.clearInterval = w.clearTimeout = (timer?: Timer) => {
      if (timer) {
        timer.active = false
      }
    }
    Object.defineProperty(this.document, 'visibilityState', {
      configurable: true,
      get: () => this.visibility,
    })
    // Every <video> starts out playing; record pause()/play() calls.
    const proto = w.HTMLMediaElement.prototype
    Object.defineProperty(proto, 'paused', {
      configurable: true,
      get() {
        return this._paused ?? false
      },
    })
    proto.pause = function () {
      this._paused = true
      this.pauseCalls = (this.pauseCalls ?? 0) + 1
    }
    proto.play = function () {
      this._paused = false
      this.playCalls = (this.playCalls ?? 0) + 1
      return Promise.resolve()
    }
  }

  // Lets time pass while the page is running.
  advance(ms: number) {
    const end = this.now + ms
    for (;;) {
      const timer = this.timers
        .filter((t) => t.active)
        .sort((a, b) => a.next - b.next)[0]
      if (!timer || timer.next > end) {
        break
      }
      this.now = timer.next
      if (timer.repeat) {
        timer.next += timer.ms
      } else {
        timer.active = false
      }
      timer.fn()
    }
    this.now = end
  }

  // The app is in the background: the clock moves on but timers don't run.
  suspend(ms: number) {
    this.now += ms
    for (const timer of this.timers) {
      timer.next = this.now + timer.ms
    }
  }

  setVisibility(state: 'visible' | 'hidden') {
    this.visibility = state
    this.document.dispatchEvent(new this.window.Event('visibilitychange'))
  }

  // YouTube is a single-page app: it changes the path without a page load.
  goTo(pathname: string) {
    this.window.history.pushState({}, '', pathname)
    this.advance(200) // the script polls every 150 ms
  }

  addVideo(rect = { left: 0, top: 0, right: 400, bottom: 700 }) {
    const video = this.document.createElement('video')
    video.getBoundingClientRect = () => rect
    this.document.body.appendChild(video)
    return video
  }

  get overlay() {
    return this.document.querySelector('[aria-label="Shorts Pause"]')
  }

  get isShown() {
    return !!this.overlay?.isConnected
  }

  get title() {
    return this.overlay.children[0].textContent
  }

  get detail() {
    return this.overlay.children[1]
  }

  get message() {
    return this.overlay.children[2].textContent
  }

  get homeButton() {
    return this.overlay.children[3]
  }

  isVisible(el: any) {
    return el.style.getPropertyValue('display') !== 'none'
  }

  tap(target = this.overlay) {
    const event = new this.window.MouseEvent('click', {
      bubbles: true,
      cancelable: true,
    })
    target.dispatchEvent(event)
    return event
  }

  // Waits out the countdown, then taps to continue.
  finishPause() {
    this.advance(60_000)
    this.tap()
  }

  // Same for a home pause, which reloads the page: returns the new page.
  finishHomePause(): Page {
    const before = this.navigations
    this.finishPause()
    expect(this.navigations).toBe(before + 1)
    return this.reloaded()
  }

  finishHomePauseAfterAMinute(): Page {
    this.advance(MINUTE_ON_HOME)
    return this.finishHomePause()
  }

  // Pause length in whole seconds, from the countdown text.
  get secondsLeft() {
    const match = this.message.match(/(\d+)$/)
    return match ? Number(match[1]) : null
  }
}

// Home time is checked every 0.5 s, so a home pause can start up to 0.5 s
// after the minute is up.
const MINUTE_ON_HOME = 60_500

afterEach(() => {
  jest.restoreAllMocks()
})

describe('Shorts Pause', () => {
  test('does nothing outside Shorts', () => {
    const page = new Page({ path: '/watch?v=abc' })
    page.advance(5_000)
    expect(page.isShown).toBe(false)
  })

  test('pauses when a Short opens, with a countdown', () => {
    const page = new Page({ path: '/shorts/a' })
    expect(page.isShown).toBe(true)
    expect(page.title).toBe('Pause.')
    expect(page.message).toBe('Next Short in 5')
    expect(page.isVisible(page.homeButton)).toBe(true)
    expect(page.isVisible(page.detail)).toBe(false)

    page.advance(2_000)
    expect(page.message).toBe('Next Short in 3')
  })

  test('detects a Short opened by in-page navigation', () => {
    const page = new Page({ path: '/' })
    page.goTo('/shorts/a')
    expect(page.isShown).toBe(true)
  })

  test('needs a tap after the countdown, and ignores taps before', () => {
    const page = new Page({ path: '/shorts/a' })
    const video = page.addVideo()

    page.advance(4_000)
    page.tap()
    expect(page.isShown).toBe(true)

    page.advance(1_000)
    expect(page.message).toBe('Tap to keep watching')
    page.tap()
    expect(page.isShown).toBe(false)
    expect(video.playCalls).toBe(1)
    expect(video.muted).toBe(false)
  })

  test('resumes the video that covers most of the screen', () => {
    const page = new Page({ path: '/shorts/a' })
    const small = page.addVideo({ left: 0, top: 0, right: 100, bottom: 100 })
    const big = page.addVideo()
    page.finishPause()
    expect(big.playCalls).toBe(1)
    expect(small.playCalls).toBeUndefined()
  })

  test('pauses once per Short', () => {
    const page = new Page({ path: '/shorts/a' })
    page.finishPause()
    page.advance(10_000)
    expect(page.isShown).toBe(false)

    page.goTo('/shorts/b')
    expect(page.isShown).toBe(true)
  })

  test('coming back to Shorts counts as a new Short', () => {
    const page = new Page({ path: '/shorts/a' })
    page.finishPause()
    page.goTo('/')
    page.goTo('/shorts/a')
    expect(page.isShown).toBe(true)
  })

  test('pauses grow 5, 5, 6, 6, 7 with the defaults', () => {
    const page = new Page({ path: '/shorts/s1' })
    const lengths = []
    for (let n = 1; n <= 5; n++) {
      if (n > 1) {
        page.goTo('/shorts/s' + n)
      }
      lengths.push(page.secondsLeft)
      page.finishPause()
    }
    expect(lengths).toEqual([5, 5, 6, 6, 7])
  })

  test('uses the configured start, step and interval', () => {
    const page = new Page({
      path: '/shorts/s1',
      config: { startSeconds: 3, addSeconds: 2, everyShorts: 1 },
    })
    const lengths = []
    for (let n = 1; n <= 3; n++) {
      if (n > 1) {
        page.goTo('/shorts/s' + n)
      }
      lengths.push(page.secondsLeft)
      page.finishPause()
    }
    expect(lengths).toEqual([3, 5, 7])
  })

  test('falls back to safe values for a broken config', () => {
    const page = new Page({
      path: '/shorts/a',
      config: { startSeconds: 0, addSeconds: -4, everyShorts: 0 },
    })
    expect(page.secondsLeft).toBe(5)
  })

  test('keeps videos paused and blocks keys while pausing', () => {
    const page = new Page({ path: '/shorts/a' })
    const video = page.addVideo()
    page.advance(300)
    expect(video.paused).toBe(true)

    // YouTube tries to play it again.
    video.play()
    video.dispatchEvent(new page.window.Event('play'))
    expect(video.paused).toBe(true)

    const key = new page.window.KeyboardEvent('keydown', {
      key: 'ArrowDown',
      cancelable: true,
    })
    page.window.dispatchEvent(key)
    expect(key.defaultPrevented).toBe(true)
  })

  test('puts the overlay back if the page removes it', () => {
    const page = new Page({ path: '/shorts/a' })
    page.overlay.remove()
    page.advance(300)
    expect(page.isShown).toBe(true)
  })

  test('swallows taps so YouTube never sees a swipe', () => {
    const page = new Page({ path: '/shorts/a' })
    const pageClick = jest.fn()
    page.document.addEventListener('click', pageClick)
    const event = page.tap()
    expect(event.defaultPrevented).toBe(true)
    expect(pageClick).not.toHaveBeenCalled()
  })

  test('home button leaves Shorts and carries the counts over', () => {
    const page = new Page({ path: '/shorts/a', homeCarry: 3 })
    page.tap(page.homeButton)
    expect(page.message).toBe('Going to YouTube home…')
    expect(page.navigations).toBe(1)
    const storage = page.window.sessionStorage
    expect(storage.getItem('__braveShortsPauseCarry')).toBe('1')
    expect(storage.getItem('__braveShortsPauseHomeCarry')).toBe('3')
  })

  test('continues the count carried over from the previous page', () => {
    // Two Shorts already seen, so this is the 3rd: 6 s with the defaults.
    const page = new Page({ path: '/shorts/a', carry: 2 })
    expect(page.secondsLeft).toBe(6)
    expect(
      page.window.sessionStorage.getItem('__braveShortsPauseCarry'),
    ).toBeNull()
  })

  test('installs only once per page', () => {
    const page = new Page({ path: '/shorts/a' })
    page.runScript()
    expect(
      page.document.querySelectorAll('[aria-label="Shorts Pause"]').length,
    ).toBe(1)
  })
})

describe('Home Pause', () => {
  test('pauses after a minute on the home page', () => {
    const page = new Page({ path: '/' })
    page.advance(59_000)
    expect(page.isShown).toBe(false)

    page.advance(1_500)
    expect(page.isShown).toBe(true)
    expect(page.title).toBe('Pause.')
    expect(page.detail.textContent).toBe('1 minute on YouTube home.')
    expect(page.isVisible(page.detail)).toBe(true)
    expect(page.message).toBe('Back in 10')
    // Already on home: no "Back to YouTube home" button.
    expect(page.isVisible(page.homeButton)).toBe(false)
  })

  test('needs a tap after the countdown, then reloads the page', () => {
    const page = new Page({ path: '/' })
    page.advance(MINUTE_ON_HOME)
    page.advance(9_000)
    page.tap()
    expect(page.isShown).toBe(true)
    expect(page.navigations).toBe(0)

    page.advance(1_000)
    expect(page.message).toBe('Tap to keep browsing')
    page.tap()
    expect(page.navigations).toBe(1)
    // The overlay stays up until the reloaded page replaces it.
    expect(page.isShown).toBe(true)
    expect(page.message).toBe('Reloading…')
  })

  test('reloads only once, even when tapped again', () => {
    const page = new Page({ path: '/' })
    page.advance(MINUTE_ON_HOME)
    page.advance(10_000)
    page.tap()
    page.tap()
    page.advance(5_000)
    page.tap()
    expect(page.navigations).toBe(1)
    expect(page.message).toBe('Reloading…')
  })

  test('pauses the feed videos and does not resume them', () => {
    const page = new Page({ path: '/' })
    const video = page.addVideo()
    page.advance(60_300)
    expect(video.paused).toBe(true)
    page.finishPause()
    expect(video.playCalls).toBeUndefined()
  })

  test('comes back after a minute on the reloaded page', () => {
    const page = new Page({ path: '/' }).finishHomePauseAfterAMinute()
    expect(page.isShown).toBe(false)
    page.advance(59_000)
    expect(page.isShown).toBe(false)
    page.advance(1_500)
    expect(page.isShown).toBe(true)
  })

  test('pauses grow 10, 10, 11, 11, 12 across reloads with the defaults', () => {
    let page = new Page({ path: '/' })
    const lengths = []
    for (let n = 1; n <= 5; n++) {
      page.advance(MINUTE_ON_HOME)
      lengths.push(page.secondsLeft)
      page = page.finishHomePause()
    }
    expect(lengths).toEqual([10, 10, 11, 11, 12])
  })

  test('grows with the Shorts step and interval settings', () => {
    let page = new Page({
      path: '/',
      config: { addSeconds: 5, everyShorts: 1 },
    })
    const lengths = []
    for (let n = 1; n <= 3; n++) {
      page.advance(MINUTE_ON_HOME)
      lengths.push(page.secondsLeft)
      page = page.finishHomePause()
    }
    expect(lengths).toEqual([10, 15, 20])
  })

  test('continues the home count carried over from the previous page', () => {
    // Two home pauses already, so this is the 3rd: 11 s with the defaults.
    const page = new Page({ path: '/', homeCarry: 2 })
    expect(
      page.window.sessionStorage.getItem('__braveShortsPauseHomeCarry'),
    ).toBeNull()
    page.advance(MINUTE_ON_HOME)
    expect(page.secondsLeft).toBe(11)
  })

  test('home and Shorts pauses are counted separately', () => {
    let page = new Page({ path: '/shorts/a' })
    page.finishPause()
    page.goTo('/shorts/b')
    page.finishPause()
    page.goTo('/')
    page.advance(MINUTE_ON_HOME)
    expect(page.secondsLeft).toBe(10) // 1st home pause
    page = page.finishHomePause()
    page.goTo('/shorts/c')
    expect(page.secondsLeft).toBe(6) // 3rd Short, carried over the reload
  })

  test('only counts the home page', () => {
    const page = new Page({ path: '/watch?v=abc' })
    page.advance(120_000)
    page.goTo('/feed/subscriptions')
    page.advance(120_000)
    page.goTo('/results?search_query=x')
    page.advance(120_000)
    expect(page.isShown).toBe(false)
  })

  test('keeps the time when leaving home and coming back', () => {
    const page = new Page({ path: '/' })
    page.advance(40_000)
    page.goTo('/watch?v=abc')
    page.advance(300_000)
    page.goTo('/')
    page.advance(19_000)
    expect(page.isShown).toBe(false)
    page.advance(1_500)
    expect(page.isShown).toBe(true)
  })

  test('does not count time while the page is hidden', () => {
    const page = new Page({ path: '/' })
    page.advance(30_000)
    page.setVisibility('hidden')
    page.advance(600_000)
    page.setVisibility('visible')
    page.advance(29_000)
    expect(page.isShown).toBe(false)
    page.advance(1_500)
    expect(page.isShown).toBe(true)
  })

  test('does not count time while the app is in the background', () => {
    const page = new Page({ path: '/' })
    page.advance(30_000)
    page.suspend(600_000)
    page.advance(29_000)
    expect(page.isShown).toBe(false)
    page.advance(1_500)
    expect(page.isShown).toBe(true)
  })

  test('does not count home time during a Shorts pause', () => {
    // Shorts pause shown; meanwhile the URL changes to home behind it.
    const page = new Page({ path: '/shorts/a' })
    page.window.history.pushState({}, '', '/')
    page.advance(120_000)
    expect(page.message).toBe('Tap to keep watching')
    page.tap()
    page.advance(59_000)
    expect(page.isShown).toBe(false)
  })

  test('uses the configured time limit', () => {
    const page = new Page({ path: '/', config: { homeLimitSeconds: 120 } })
    page.advance(119_000)
    expect(page.isShown).toBe(false)
    page.advance(1_500)
    expect(page.detail.textContent).toBe('2 minutes on YouTube home.')
  })

  test('a Short after a home pause still gets its own pause', () => {
    const page = new Page({ path: '/' }).finishHomePauseAfterAMinute()
    page.goTo('/shorts/a')
    expect(page.isShown).toBe(true)
    expect(page.message).toBe('Next Short in 5')
    expect(page.isVisible(page.homeButton)).toBe(true)
    expect(page.isVisible(page.detail)).toBe(false)
  })
})
