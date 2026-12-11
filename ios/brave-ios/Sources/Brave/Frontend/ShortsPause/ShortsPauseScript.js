// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Shorts Pause: shows a blocking countdown each time a new YouTube Short
// starts, and after every minute spent on the YouTube home page.
// Injected by ShortsPause.swift on youtube.com pages only, into an
// isolated content world, so YouTube's own scripts can't see or change it.
// The config placeholder below is replaced with the user's settings as JSON.

;(function () {
  'use strict'

  if (window.__braveShortsPauseInstalled) {
    return
  }
  window.__braveShortsPauseInstalled = true

  const config = $<shorts_pause_config>
  const START = Math.max(1, Math.floor(config.startSeconds) || 5)
  const ADD = Math.max(0, Math.floor(config.addSeconds) || 0)
  const EVERY = Math.max(1, Math.floor(config.everyShorts) || 1)

  // The pause counts live only as long as this page: a reload or a closed tab
  // resets them. The exceptions are the pages this script opens itself (the
  // "YouTube home" button and the reload after a home pause), which carry the
  // counts over.
  const CARRY_KEY = '__braveShortsPauseCarry'
  const HOME_CARRY_KEY = '__braveShortsPauseHomeCarry'

  function takeCarried(key) {
    try {
      const carried = parseInt(sessionStorage.getItem(key), 10)
      sessionStorage.removeItem(key)
      return carried > 0 ? carried : 0
    } catch (e) {
      return 0
    }
  }

  function carryCounts() {
    try {
      sessionStorage.setItem(CARRY_KEY, String(shortsSeen))
      sessionStorage.setItem(HOME_CARRY_KEY, String(homePauses))
    } catch (e) {}
  }

  let shortsSeen = takeCarried(CARRY_KEY)
  let lastShortId = null

  // Home Pause: a pause after every HOME_LIMIT_MS on the home page, growing
  // like the Shorts pause (10, 10, 11, 11, ... with the defaults). Tapping
  // after the countdown reloads the page.
  const HOME_LIMIT_MS = Math.max(1, Math.floor(config.homeLimitSeconds) || 60) * 1000
  const HOME_START = Math.max(1, Math.floor(config.homeStartSeconds) || 10)
  let homePauses = takeCarried(HOME_CARRY_KEY)
  // Time on home, only while the page is visible. Kept when leaving home and
  // coming back; reset when a home pause starts.
  let homeMs = 0
  let lastHomeCheck = Date.now()

  let isPausing = false
  let pauseKind = 'shorts' // or 'home'
  let canContinue = false
  let endsAt = 0
  let tickTimer = null
  let host = null
  let detailEl = null
  let messageEl = null
  let homeButton = null

  function currentShortId() {
    const match = location.pathname.match(/^\/shorts\/([^/?#]+)/)
    return match ? match[1] : null
  }

  function isOnHome() {
    return location.pathname === '/'
  }

  // Length of the n-th pause (1-based), e.g. 5, 5, 6, 6, 7, 7, ... for Shorts
  // with the defaults. Same formula as ShortsPauseConfiguration.
  function pauseSecondsFor(start, number) {
    return start + Math.floor((number - 1) / EVERY) * ADD
  }

  function homeLimitText() {
    const minutes = HOME_LIMIT_MS / 60000
    if (minutes === 1) {
      return '1 minute on YouTube home.'
    }
    return Number.isInteger(minutes)
      ? minutes + ' minutes on YouTube home.'
      : HOME_LIMIT_MS / 1000 + ' seconds on YouTube home.'
  }

  function pauseAllVideos() {
    for (const video of document.querySelectorAll('video')) {
      if (!video.paused) {
        try {
          video.pause()
        } catch (e) {}
      }
    }
  }

  // The video that covers the most of the screen.
  function videoOnScreen() {
    let best = null
    let bestArea = 0
    for (const video of document.querySelectorAll('video')) {
      const r = video.getBoundingClientRect()
      const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0))
      const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0))
      if (w * h > bestArea) {
        bestArea = w * h
        best = video
      }
    }
    return best
  }

  // ---- Overlay --------------------------------------------------------

  function setStyles(el, styles) {
    for (const [name, value] of Object.entries(styles)) {
      el.style.setProperty(name, value, 'important')
    }
  }

  // Swallow every touch, scroll and click so YouTube never sees a swipe.
  function onBlockedEvent(event) {
    event.stopPropagation()
    if (event.cancelable) {
      event.preventDefault()
    }
  }

  function onTapEvent(event) {
    onBlockedEvent(event)
    const target = event.target
    if (target && target.closest && target.closest('[data-shorts-pause-home]')) {
      goHome()
    } else if (canContinue) {
      finishPause()
    }
  }

  // Leave Shorts for YouTube's home page. Works during the countdown too.
  function goHome() {
    carryCounts()
    clearInterval(tickTimer)
    tickTimer = null
    messageEl.textContent = 'Going to YouTube home…'
    location.assign(location.origin + '/')
  }

  function buildOverlay() {
    host = document.createElement('div')
    host.setAttribute('role', 'dialog')
    host.setAttribute('aria-modal', 'true')
    host.setAttribute('aria-label', 'Shorts Pause')
    setStyles(host, {
      'all': 'initial',
      'position': 'fixed',
      'inset': '0',
      'width': '100vw',
      'height': '100vh',
      'z-index': '2147483647',
      'display': 'flex',
      'flex-direction': 'column',
      'align-items': 'center',
      'justify-content': 'center',
      'gap': '12px',
      'background': 'rgba(8, 8, 12, 0.94)',
      'color': '#ffffff',
      'font-family': '-apple-system, system-ui, sans-serif',
      'text-align': 'center',
      'touch-action': 'none',
      'overscroll-behavior': 'contain',
      'user-select': 'none',
      '-webkit-user-select': 'none',
      '-webkit-tap-highlight-color': 'transparent',
      'cursor': 'default',
      'pointer-events': 'auto',
    })

    const title = document.createElement('div')
    title.textContent = 'Pause.'
    setStyles(title, {
      'font-size': '34px',
      'font-weight': '700',
      'letter-spacing': '0.5px',
    })

    // Only used by the home pause.
    detailEl = document.createElement('div')
    setStyles(detailEl, {
      'font-size': '17px',
      'font-weight': '400',
      'opacity': '0.7',
      'padding': '0 24px',
    })

    messageEl = document.createElement('div')
    messageEl.setAttribute('aria-live', 'polite')
    setStyles(messageEl, {
      'font-size': '20px',
      'font-weight': '500',
      'opacity': '0.85',
      'padding': '0 24px',
    })

    homeButton = document.createElement('button')
    homeButton.type = 'button'
    homeButton.textContent = 'Back to YouTube home'
    homeButton.setAttribute('data-shorts-pause-home', '')
    setStyles(homeButton, {
      'all': 'initial',
      'margin-top': '32px',
      'padding': '12px 22px',
      'border': '1.5px solid rgba(255, 255, 255, 0.55)',
      'border-radius': '999px',
      'color': '#ffffff',
      'background': 'rgba(255, 255, 255, 0.08)',
      'font-family': '-apple-system, system-ui, sans-serif',
      'font-size': '17px',
      'font-weight': '600',
      'cursor': 'pointer',
      '-webkit-tap-highlight-color': 'transparent',
    })

    host.append(title, detailEl, messageEl, homeButton)

    const opts = { capture: true, passive: false }
    for (const type of [
      'touchstart',
      'touchmove',
      'touchcancel',
      'pointerdown',
      'pointermove',
      'pointerup',
      'mousedown',
      'mouseup',
      'wheel',
      'gesturestart',
      'gesturechange',
      'contextmenu',
      'dblclick',
    ]) {
      host.addEventListener(type, onBlockedEvent, opts)
    }
    // touchend and click both count as a user tap, which lets the
    // video start again with sound.
    host.addEventListener('touchend', onTapEvent, opts)
    host.addEventListener('click', onTapEvent, opts)
  }

  function attachOverlay() {
    const parent = document.documentElement || document.body
    if (parent && host && !host.isConnected) {
      parent.appendChild(host)
    }
  }

  // ---- Pause lifecycle ------------------------------------------------

  function render() {
    const isHome = pauseKind === 'home'
    if (canContinue) {
      messageEl.textContent = isHome ? 'Tap to keep browsing' : 'Tap to keep watching'
      return
    }
    const left = Math.max(1, Math.ceil((endsAt - Date.now()) / 1000))
    messageEl.textContent = (isHome ? 'Back in ' : 'Next Short in ') + left
  }

  function tick() {
    pauseAllVideos()
    attachOverlay() // put it back if YouTube's re-render removed it
    if (!canContinue && Date.now() >= endsAt) {
      canContinue = true
    }
    render()
  }

  // kind: 'shorts' (a new Short started) or 'home' (time limit on home).
  function startPause(kind) {
    const isHome = kind === 'home'
    pauseKind = kind
    isPausing = true
    canContinue = false
    let seconds
    if (isHome) {
      homePauses += 1
      seconds = pauseSecondsFor(HOME_START, homePauses)
    } else {
      shortsSeen += 1
      seconds = pauseSecondsFor(START, shortsSeen)
    }
    endsAt = Date.now() + seconds * 1000

    if (!host) {
      buildOverlay()
    }
    detailEl.textContent = isHome ? homeLimitText() : ''
    detailEl.style.setProperty('display', isHome ? 'block' : 'none', 'important')
    // Already on home: no "Back to YouTube home" button.
    homeButton.style.setProperty('display', isHome ? 'none' : 'inline-block', 'important')
    attachOverlay()
    pauseAllVideos()
    render()
    tickTimer = setInterval(tick, 200)
  }

  // After a home pause: reload the page for a fresh feed. The overlay stays
  // up until the new page replaces it, and the counts carry over.
  function reloadAfterHomePause() {
    carryCounts()
    clearInterval(tickTimer)
    tickTimer = null
    canContinue = false
    messageEl.textContent = 'Reloading…'
    location.reload()
  }

  function finishPause() {
    if (pauseKind === 'home') {
      reloadAfterHomePause()
      return
    }
    // Play first, while we're still inside the tap handler.
    const video = videoOnScreen()
    if (video) {
      video.muted = false
      const playing = video.play()
      if (playing && playing.catch) {
        playing.catch(() => {
          video.muted = true
          video.play().catch(() => {})
        })
      }
    }

    clearInterval(tickTimer)
    tickTimer = null
    isPausing = false
    canContinue = false
    if (host) {
      host.remove()
    }
    // If the URL moved on during the pause, that Short already got its
    // pause: don't start another one for it.
    lastShortId = currentShortId()
    // Don't count the pause itself as home time.
    lastHomeCheck = Date.now()
  }

  // ---- Detecting a new Short ------------------------------------------

  function check() {
    const id = currentShortId()
    if (!id) {
      // Left Shorts: coming back to any Short counts as a new one.
      if (!isPausing) {
        lastShortId = null
      }
      return
    }
    if (id === lastShortId || isPausing) {
      // Same Short, or already pausing: never stack a second overlay.
      return
    }
    lastShortId = id
    startPause('shorts')
  }

  // ---- Time on the home page ------------------------------------------

  function checkHome() {
    const now = Date.now()
    const elapsed = now - lastHomeCheck
    lastHomeCheck = now
    if (isPausing || !isOnHome() || document.visibilityState !== 'visible') {
      return
    }
    // Timers stop while the app is in the background; a big gap means time
    // we weren't really looking, so don't count it.
    if (elapsed > 0 && elapsed <= 2000) {
      homeMs += elapsed
    }
    if (homeMs >= HOME_LIMIT_MS) {
      homeMs = 0
      startPause('home')
    }
  }

  // While pausing, stop anything that tries to play. Media events don't
  // bubble but do go through the capture phase, so this sees them all.
  function onMediaEvent(event) {
    check() // a new Short starting to play is often the first sign
    if (isPausing && event.target instanceof HTMLMediaElement) {
      try {
        event.target.pause()
      } catch (e) {}
    }
  }
  document.addEventListener('play', onMediaEvent, true)
  document.addEventListener('playing', onMediaEvent, true)

  // Keys (for an iPad with a keyboard): don't let arrows/space skip ahead.
  window.addEventListener(
    'keydown',
    (event) => {
      if (isPausing) {
        event.stopPropagation()
        event.preventDefault()
      }
    },
    true
  )

  // YouTube is a single-page app: watch for path changes, not page loads.
  for (const type of [
    'yt-navigate-start',
    'yt-navigate-finish',
    'yt-page-data-updated',
    'state-navigateend',
  ]) {
    document.addEventListener(type, check, true)
  }
  window.addEventListener('popstate', check, true)
  if (window.navigation && window.navigation.addEventListener) {
    window.navigation.addEventListener('currententrychange', check)
  }
  // Backup: our isolated world can't wrap history.pushState, so poll too.
  setInterval(check, 150)
  check()

  setInterval(checkHome, 500)
  document.addEventListener('visibilitychange', checkHome, true)
})()
