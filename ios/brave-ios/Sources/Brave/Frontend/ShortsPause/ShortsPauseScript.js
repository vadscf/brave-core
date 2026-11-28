// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Shorts Pause: shows a blocking countdown each time a new YouTube Short
// starts. Injected by ShortsPause.swift on youtube.com pages only, into an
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

  // Lives only as long as this page: a reload or a closed tab resets it.
  // The one exception is the "YouTube home" button below, which carries the
  // count over to the page it opens.
  const CARRY_KEY = '__braveShortsPauseCarry'
  let shortsSeen = 0
  try {
    const carried = parseInt(sessionStorage.getItem(CARRY_KEY), 10)
    sessionStorage.removeItem(CARRY_KEY)
    if (carried > 0) {
      shortsSeen = carried
    }
  } catch (e) {}
  let lastShortId = null

  let isPausing = false
  let canContinue = false
  let endsAt = 0
  let tickTimer = null
  let host = null
  let messageEl = null

  function currentShortId() {
    const match = location.pathname.match(/^\/shorts\/([^/?#]+)/)
    return match ? match[1] : null
  }

  // 5, 5, 6, 6, 7, 7, ... with the defaults.
  function pauseSecondsFor(shortNumber) {
    return START + Math.floor((shortNumber - 1) / EVERY) * ADD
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
    try {
      sessionStorage.setItem(CARRY_KEY, String(shortsSeen))
    } catch (e) {}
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

    messageEl = document.createElement('div')
    messageEl.setAttribute('aria-live', 'polite')
    setStyles(messageEl, {
      'font-size': '20px',
      'font-weight': '500',
      'opacity': '0.85',
      'padding': '0 24px',
    })

    const homeButton = document.createElement('button')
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

    host.append(title, messageEl, homeButton)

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
    if (canContinue) {
      messageEl.textContent = 'Tap to keep watching'
      return
    }
    const left = Math.max(1, Math.ceil((endsAt - Date.now()) / 1000))
    messageEl.textContent = 'Next Short in ' + left
  }

  function tick() {
    pauseAllVideos()
    attachOverlay() // put it back if YouTube's re-render removed it
    if (!canContinue && Date.now() >= endsAt) {
      canContinue = true
    }
    render()
  }

  function startPause() {
    shortsSeen += 1
    isPausing = true
    canContinue = false
    endsAt = Date.now() + pauseSecondsFor(shortsSeen) * 1000

    if (!host) {
      buildOverlay()
    }
    attachOverlay()
    pauseAllVideos()
    render()
    tickTimer = setInterval(tick, 200)
  }

  function finishPause() {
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
    startPause()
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
})()
