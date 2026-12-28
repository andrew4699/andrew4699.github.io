// Shared by the unlocked release and Unity's local WebGL template.
function installMobileViewport() {
  // iPadOS can advertise a desktop Mac. Touch alone also includes Windows laptops.
  const iphone = /iPhone|iPod/i.test(navigator.userAgent);
  const chrome = /CriOS\//i.test(navigator.userAgent);
  const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const root = document.documentElement;
  if (!mobile || root.classList.contains('soccer-mobile')) return;
  root.classList.add('soccer-mobile');

  // The installed iPhone game can draw underneath cutouts. Keep its controls
  // inside the browser's safe area even when the canvas is rotated.
  const edgeToEdge = iphone && navigator.standalone === true;
  const viewport = document.querySelector('meta[name="viewport"]') ?? document.createElement('meta');
  const viewportContent = 'width=device-width, initial-scale=1, viewport-fit=';
  viewport.name = 'viewport';
  viewport.content = viewportContent + (edgeToEdge ? 'cover' : 'contain');
  if (!viewport.isConnected) document.head.append(viewport);
  if (iphone) {
    // Older iOS versions use this tag to open the saved page as a web app.
    // Keep the current URL as the launch URL, including the release unlock fragment.
    const capable = document.querySelector('meta[name="apple-mobile-web-app-capable"]') ?? document.createElement('meta');
    capable.name = 'apple-mobile-web-app-capable';
    capable.content = 'yes';
    if (!capable.isConnected) document.head.append(capable);
  }
  const style = document.createElement('style');
  style.textContent = `
    html, body { margin: 0; overflow: hidden; overscroll-behavior: none; background: #171514; }
    body { position: fixed; inset: 0; }
    #game, #unity-container, #unity-canvas, #soccer-loading, #soccer-fullscreen {
      touch-action: none; -webkit-touch-callout: none; -webkit-user-select: none; user-select: none;
    }
    html.soccer-mobile #game, html.soccer-mobile #unity-container, #soccer-fullscreen-layer {
      position: fixed; inset: var(--soccer-view-top) auto auto var(--soccer-view-left) !important;
      width: var(--soccer-view-width) !important; height: var(--soccer-view-height) !important;
      min-height: 0; transform-origin: top left;
      transform: var(--soccer-view-transform) !important;
    }
    #unity-canvas, #soccer-loading {
      display: block; width: 100% !important; height: 100% !important;
    }
    #unity-canvas { position: absolute; inset: 0; }
    #soccer-fullscreen-layer {
      z-index: 3; pointer-events: none;
      --hud-pixel: min(
        (var(--soccer-view-width) - var(--soccer-safe-left, 0px) - var(--soccer-safe-right, 0px)) / 670,
        (var(--soccer-view-height) - var(--soccer-safe-top, 0px) - var(--soccer-safe-bottom, 0px)) / 360);
    }
    #soccer-fullscreen {
      position: absolute;
      right: calc(var(--soccer-safe-right, 0px) + 12 * var(--hud-pixel));
      top: calc(var(--soccer-safe-top, 0px) + 10 * var(--hud-pixel));
      width: calc(52 * var(--hud-pixel)); height: calc(52 * var(--hud-pixel));
      display: grid; place-items: center; padding: 0; border: 0; border-radius: 50%;
      pointer-events: auto; cursor: pointer; color: white; background: none;
    }
    #soccer-fullscreen[hidden] { display: none; }
    #soccer-fullscreen span {
      display: grid; place-items: center; box-sizing: border-box;
      width: calc(45 * var(--hud-pixel)); height: calc(45 * var(--hud-pixel)); border-radius: 50%;
      /* Match the touch HUD as rendered by Unity over the arena. */
      background: #505962d9; box-shadow: inset 0 0 0 calc(1.35 * var(--hud-pixel)) #ffffffad;
    }
    #soccer-fullscreen:active span { background: #649fafef; }
    .soccer-mobile-gamma #soccer-fullscreen span {
      background: #161c24ad; box-shadow: inset 0 0 0 calc(1.2 * var(--hud-pixel)) #ffffff85;
    }
    .soccer-mobile-gamma #soccer-fullscreen:active span { background: #226179f0; }
    #soccer-fullscreen svg { width: calc(19 * var(--hud-pixel)); height: calc(19 * var(--hud-pixel)); }
    #soccer-install-guide {
      position: absolute; inset: 0; display: grid; place-items: center; box-sizing: border-box;
      padding: 8px; pointer-events: auto; background: #100e0cbd;
      color: #fffaf5; text-align: left; font: 500 14px/1.4 system-ui, sans-serif;
      font-size: clamp(13px, calc(14 * var(--hud-pixel)), 16px);
    }
    #soccer-install-guide[hidden] { display: none; }
    #soccer-install-guide section {
      box-sizing: border-box; width: min(100%, 620px); max-height: 100%; overflow: auto;
      padding: clamp(8px, calc(12 * var(--hud-pixel)), 15px); border: 1px solid #a68e75; border-radius: 14px;
      background: #29231f; box-shadow: 0 8px 32px #0008;
    }
    #soccer-install-guide h2 { margin: 0 0 4px; font-size: 1.4em; line-height: 1.15; }
    #soccer-install-guide p { margin: 0; color: #d6ccc4; }
    #soccer-install-guide ol {
      counter-reset: install-step; list-style: none; margin: 8px 0; padding: 0;
      display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px;
    }
    #soccer-install-guide li {
      counter-increment: install-step; min-width: 0; padding: 5px; border-radius: 8px;
      background: #191715; text-align: left; font-size: 0.92em; line-height: 1.28;
    }
    #soccer-install-guide li img {
      display: block; width: 100%; aspect-ratio: 512 / 232; height: auto;
      max-height: min(100px, calc(var(--soccer-view-height) * 0.31)); object-fit: contain;
      border-radius: 5px; margin-bottom: 4px;
    }
    #soccer-install-guide li p { color: #fffaf5; }
    #soccer-install-guide li p::before { content: counter(install-step) '. '; font-weight: 700; }
    #soccer-install-guide footer { display: flex; align-items: center; gap: 12px; justify-content: space-between; }
    #soccer-install-guide footer small { display: block; margin-top: 2px; font-size: 0.87em; }
    #soccer-install-guide button {
      flex: none; padding: 8px 20px; border: 0; border-radius: 6px;
      background: #ff9e39; color: #211911; font: inherit; font-weight: 700; cursor: pointer;
    }
  `;
  document.head.append(style);
  const edges = ['top', 'right', 'bottom', 'left'];
  const safeArea = edgeToEdge ? document.createElement('div') : null;
  if (safeArea) {
    safeArea.id = 'soccer-safe-area';
    safeArea.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;';
    safeArea.style.padding = edges.map(edge => `env(safe-area-inset-${edge}, 0px)`).join(' ');
    document.body.append(safeArea);
  }
  let safeRect;
  if (edgeToEdge) window.soccerCanvasSafeArea = () => safeRect;

  // Choose a physical landscape direction once. Counter-rotate the browser's
  // viewport when the OS rotates, including upside-down and opposite landscape.
  const orientation = window.screen.orientation;
  const normalizeAngle = angle => (angle % 360 + 360) % 360;
  function screenAngle() {
    return normalizeAngle(orientation?.angle ?? window.orientation
      ?? (matchMedia('(orientation: landscape)').matches ? 90 : 0));
  }
  const startsLandscape = orientation?.type
    ? orientation.type.startsWith('landscape')
    : matchMedia('(orientation: landscape)').matches;
  const landscapeAngle = normalizeAngle(screenAngle() + (startsLandscape ? 0 : 90));
  let lockType = landscapeAngle < 180 ? 'landscape-primary' : 'landscape-secondary';
  let rotation = 0;
  const visual = window.visualViewport;
  let refitLandscape = false;
  function updateViewport() {
    const angle = screenAngle();
    if (angle % 180 === 0) refitLandscape = false;
    if (angle === landscapeAngle && orientation?.type?.startsWith('landscape')) lockType = orientation.type;
    rotation = normalizeAngle(landscapeAngle - angle);
    const swapped = rotation % 180 !== 0;
    // During a rotation iOS can update the layout viewport before the visual
    // viewport. Ignore the old measurements until they fit the new layout.
    const visualFits = visual && visual.width > 0 && visual.height > 0
      && visual.width <= innerWidth + 1 && visual.height <= innerHeight + 1;
    const visibleWidth = visualFits ? visual.width : innerWidth;
    const visibleHeight = visualFits ? visual.height : innerHeight;
    const width = swapped ? visibleHeight : visibleWidth;
    // A keyboard or orientation animation can temporarily shrink the viewport.
    // Fit a landscape buffer while keeping the same physical direction.
    const height = Math.min(width, swapped ? visibleWidth : visibleHeight);
    const physicalWidth = swapped ? height : width;
    const physicalHeight = swapped ? width : height;
    const gapX = (visibleWidth - physicalWidth) / 2;
    const gapY = (visibleHeight - physicalHeight) / 2;
    // A refit can leave WebKit reporting offsets outside the installed app's
    // layout viewport. Only use offsets that fit on the corresponding axis.
    const offsetLeft = visualFits && (!edgeToEdge ||
      (visual.offsetLeft >= 0 && visual.offsetLeft + visibleWidth <= innerWidth + 1)) ? visual.offsetLeft : 0;
    const offsetTop = visualFits && (!edgeToEdge ||
      (visual.offsetTop >= 0 && visual.offsetTop + visibleHeight <= innerHeight + 1)) ? visual.offsetTop : 0;
    const left = offsetLeft + gapX;
    const top = offsetTop + gapY;
    const translateX = rotation === 90 || rotation === 180 ? physicalWidth : 0;
    const translateY = rotation === 180 || rotation === 270 ? physicalHeight : 0;
    root.style.setProperty('--soccer-view-left', left + 'px');
    root.style.setProperty('--soccer-view-top', top + 'px');
    root.style.setProperty('--soccer-view-width', width + 'px');
    root.style.setProperty('--soccer-view-height', height + 'px');
    root.style.setProperty('--soccer-view-transform', `translate(${translateX}px, ${translateY}px) rotate(${rotation}deg)`);
    if (safeArea) {
      const padding = getComputedStyle(safeArea);
      // The insets are relative to the visible screen edges. iOS can report
      // nonzero visual viewport offsets even while it fills the display.
      const gaps = [gapY, gapX, gapY, gapX];
      const physical = edges.map((edge, i) =>
        Math.max(0, parseFloat(padding.getPropertyValue('padding-' + edge)) - gaps[i]));
      const insets = edges.map((_, i) => physical[(i + rotation / 90) % 4]);
      const [safeTop, safeRight, safeBottom, safeLeft] = insets;
      if (safeLeft + safeRight >= width || safeTop + safeBottom >= height) return;
      for (const [i, edge] of edges.entries()) root.style.setProperty('--soccer-safe-' + edge, insets[i] + 'px');
      // Unity screen rectangles use a bottom-left origin and may use a
      // different pixel ratio or a buffer awaiting resize.
      safeRect = [safeLeft / width, safeBottom / height,
        1 - (safeLeft + safeRight) / width, 1 - (safeTop + safeBottom) / height];
    }
  }
  updateViewport();
  let viewportFrame = 0;
  let viewportSettleTimers = [];
  function settleViewport() {
    updateViewport();
    if (!edgeToEdge || refitLandscape || screenAngle() % 180 === 0
      || innerWidth <= innerHeight || visual?.scale !== 1 || Math.abs(visual.height - innerHeight) > 1
      || innerHeight >= Math.min(screen.width, screen.height) - 1) return;

    // iOS can carry the portrait status bar inset into the Home Screen app's
    // landscape layout. Changing viewport-fit makes WebKit recalculate it.
    // Let the system's insets settle in contain mode before expanding again.
    // Expanding on the next frame can leave a side of the canvas clipped.
    refitLandscape = true;
    viewport.content = viewportContent + 'contain';
    setTimeout(() => {
      viewport.content = viewportContent + 'cover';
      viewportChanged();
    }, 700);
  }
  function viewportChanged() {
    updateViewport();
    // WebKit can correct its viewport measurements after rotation or fullscreen
    // without sending another resize event. Recheck after the transition settles.
    for (const timer of viewportSettleTimers) clearTimeout(timer);
    viewportSettleTimers = [setTimeout(updateViewport, 200), setTimeout(settleViewport, 750)];
    if (viewportFrame) return;
    viewportFrame = requestAnimationFrame(() => {
      viewportFrame = 0;
      updateViewport();
    });
  }
  window.addEventListener('resize', viewportChanged);
  window.addEventListener('orientationchange', viewportChanged);
  orientation?.addEventListener('change', viewportChanged);
  visual?.addEventListener('resize', viewportChanged);
  visual?.addEventListener('scroll', viewportChanged);

  // Unity reads the unrotated layout size and maps browser input to local CSS pixels.
  window.soccerCanvasRotated = () => rotation % 180 !== 0;
  window.soccerCanvasPoint = (canvas, x, y) => {
    const rect = canvas.getBoundingClientRect();
    switch (rotation) {
      case 90: return [y - rect.top, rect.right - x];
      case 180: return [rect.right - x, rect.bottom - y];
      case 270: return [rect.bottom - y, x - rect.left];
      default: return [x - rect.left, y - rect.top];
    }
  };
  // Emscripten marshals each Touch's client coordinates before Unity receives it.
  // Give its callback a local-coordinate view of the contacts while leaving the real event intact.
  window.soccerCanvasTouchEvent = (canvas, event) => {
    if (!rotation) return event;
    const rect = canvas.getBoundingClientRect();
    const mapped = new Map();
    function mapTouches(touches) {
      return Array.from(touches, touch => {
        if (!mapped.has(touch.identifier)) {
          const [x, y] = window.soccerCanvasPoint(canvas, touch.clientX, touch.clientY);
          mapped.set(touch.identifier, {
            identifier: touch.identifier, target: touch.target,
            clientX: x + rect.left, clientY: y + rect.top,
            pageX: x + rect.left + scrollX, pageY: y + rect.top + scrollY,
            screenX: touch.screenX, screenY: touch.screenY,
          });
        }
        return mapped.get(touch.identifier);
      });
    }
    return {
      touches: mapTouches(event.touches), changedTouches: mapTouches(event.changedTouches),
      targetTouches: mapTouches(event.targetTouches), timeStamp: event.timeStamp,
      ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey,
      preventDefault: () => event.preventDefault(),
    };
  };

  // A separate layer stays visible while the release replaces its loading splash with Unity.
  const layer = document.createElement('div');
  layer.id = 'soccer-fullscreen-layer';
  const button = document.createElement('button');
  button.id = 'soccer-fullscreen';
  button.type = 'button';
  button.hidden = true;
  button.setAttribute('aria-label', 'Enter fullscreen');
  button.innerHTML = `<span><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
    stroke-width="3.5" stroke-linecap="square" stroke-linejoin="miter">
    <path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/>
  </svg></span>`;
  layer.append(button);
  const guide = document.createElement('div');
  guide.id = 'soccer-install-guide';
  guide.hidden = true;
  const browser = chrome ? 'chrome' : 'safari';
  // Safari crops were captured in our iOS 26.3 simulator. Chrome controls come
  // from https://support.everyset.com/hc/en-us/articles/18639768704783 (Dec 2026).
  // The final confirmation is the shared iOS system dialog with our touch icon.
  guide.innerHTML = `<section role="dialog" aria-modal="true" aria-labelledby="soccer-install-title">
    <h2 id="soccer-install-title">Play fullscreen on iPhone</h2>
    <ol>
      <li><img alt="" data-src="./install-guide/${browser}-share.webp">
        <p>${chrome ? 'Tap <strong>Share</strong> in the address bar.' : 'Tap <strong>…</strong>, then <strong>Share</strong> (or Share directly).'}</p></li>
      <li><img alt="" data-src="./install-guide/${browser}-home.webp">
        <p>Tap <strong>View More</strong>, then <strong>Add to Home Screen</strong>.</p></li>
      <li><img alt="" data-src="./install-guide/confirm.webp">
        <p>Keep <strong>Open as Web App</strong> on if shown, then tap <strong>Add</strong>.</p></li>
    </ol>
    <footer>
      <p>Open <strong>Miso Ball</strong> from your Home Screen.<small>${chrome ? 'If the option is missing, open the game link in Safari.' : 'If the option is missing, scroll down or tap Edit Actions.'}</small></p>
      <button type="button">Done</button>
    </footer>
  </section>`;
  layer.append(guide);
  document.body.append(layer);
  window.soccerFullscreenButtonVisible = () => !button.hidden && button.isConnected;

  const fullscreen = () => document.fullscreenElement ?? document.webkitFullscreenElement;
  const installed = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone;
  const request = () => root.requestFullscreen ?? root.webkitRequestFullscreen;
  const supported = () => request() && (document.fullscreenEnabled ?? document.webkitFullscreenEnabled) !== false;
  const installGuide = () => iphone && !supported();
  function hideGuide() {
    if (guide.hidden) return;
    guide.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (!button.hidden) button.focus({ preventScroll: true });
  }
  const done = guide.querySelector('button');
  done.addEventListener('click', hideGuide);
  guide.addEventListener('click', event => {
    event.stopPropagation();
    if (event.target === guide) hideGuide();
  });
  guide.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      hideGuide();
    }
    if (event.key === 'Tab') event.preventDefault();
  });
  let pending = false;
  async function lockLandscape() {
    try {
      await orientation?.lock?.(lockType);
    } catch { /* The CSS rotation still keeps the game in landscape. */ }
  }
  function changed() {
    viewportChanged();
    // A Home Screen app on iPhone or iPad gets its controller after a touch. Until then, offer something to tap.
    button.hidden = !window.soccerControllersHeld && ((!supported() && !installGuide()) || Boolean(fullscreen()) || installed());
    if (button.hidden || !installGuide()) hideGuide();
    button.setAttribute('aria-label', installGuide() ? 'Play fullscreen from Home Screen' : 'Enter fullscreen');
    if (installGuide()) {
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('aria-expanded', String(!guide.hidden));
    } else {
      button.removeAttribute('aria-haspopup');
      button.removeAttribute('aria-expanded');
    }
    if (fullscreen() || installed()) lockLandscape();
  }
  document.addEventListener('fullscreenchange', changed);
  document.addEventListener('webkitfullscreenchange', changed);
  window.addEventListener('pageshow', changed);
  window.addEventListener('soccercontrollersready', changed);
  changed();
  if (!fullscreen() && !installed()) lockLandscape();
  button.addEventListener('click', async event => {
    event.stopPropagation();
    if (!event.isTrusted || pending || button.hidden || navigator.userActivation?.isActive === false) return;
    // In the Home Screen app the touch itself is all the button is for.
    if (installed()) return;
    if (installGuide()) {
      for (const img of guide.querySelectorAll('img[data-src]')) {
        img.src = img.dataset.src;
        img.removeAttribute('data-src');
      }
      guide.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      done.focus({ preventScroll: true });
      return;
    }
    pending = true;
    try {
      if (root.requestFullscreen) await request().call(root, { navigationUI: 'hide' });
      else await request().call(root);
    } catch { /* Leave the button available to retry and keep the landscape view. */ }
    finally { pending = false; }
  });
  for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'mousedown', 'mouseup']) {
    button.addEventListener(type, event => event.stopPropagation());
    guide.addEventListener(type, event => event.stopPropagation());
  }

  // The release loader removes the game contents on error. Remove the control at the same time.
  const stopWakeLock = keepMobileScreenAwake();
  const game = document.getElementById('game');
  if (game) new MutationObserver(() => {
    if (!game.querySelector('#unity-canvas, #soccer-loading')) {
      layer.remove();
      stopWakeLock();
    }
  }).observe(game, { childList: true });
}

// The browser can deny or release a screen lock even while the game is visible.
function keepMobileScreenAwake() {
  if (!navigator.wakeLock) return () => {};
  let active = true, pageVisible = true, pending = false, retryRequested = false, lock = null;
  let retryTimer;
  const isVisible = () => active && pageVisible && !document.hidden;
  function cancelRetry() {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }
  function scheduleRetry() {
    if (!isVisible() || retryTimer !== undefined) return;
    // Retry without touch input, including during controller-only play.
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      acquire();
    }, 2000);
  }
  async function acquire() {
    if (!isVisible() || (lock && !lock.released)) return;
    if (pending) { retryRequested = true; return; }
    cancelRetry();
    lock = null;
    pending = true;
    try {
      const acquired = await navigator.wakeLock.request('screen');
      if (!isVisible()) {
        await acquired.release();
        return;
      }
      if (acquired.released) return;
      lock = acquired;
      lock.addEventListener('release', () => {
        if (lock !== acquired) return;
        lock = null;
        scheduleRetry();
      }, { once: true });
    } catch { /* A hidden page, permission or battery policy can deny the lock. */ }
    finally {
      pending = false;
      if (retryRequested) {
        retryRequested = false;
        acquire();
      }
      if (!pending && !lock) scheduleRetry();
    }
  }
  function release() {
    cancelRetry();
    const acquired = lock;
    lock = null;
    acquired?.release().catch(() => {});
  }
  function visibilityChanged() {
    if (document.hidden) release();
    else acquire();
  }
  function pageHidden() { pageVisible = false; release(); }
  function pageShown() { pageVisible = true; acquire(); }
  document.addEventListener('visibilitychange', visibilityChanged);
  window.addEventListener('pagehide', pageHidden);
  window.addEventListener('pageshow', pageShown);
  window.addEventListener('focus', acquire);
  // A tap can retry immediately while the timer is pending.
  window.addEventListener('pointerup', acquire, { capture: true, passive: true });
  acquire();
  return () => {
    active = false;
    release();
    document.removeEventListener('visibilitychange', visibilityChanged);
    window.removeEventListener('pagehide', pageHidden);
    window.removeEventListener('pageshow', pageShown);
    window.removeEventListener('focus', acquire);
    window.removeEventListener('pointerup', acquire, true);
  };
}

// Keep the physical buffer stable during mobile browser chrome and orientation animation.
function watchMobileCanvas(canvas, pixelRatio) {
  let timer;
  function fit() {
    if (document.hidden || !canvas.isConnected) return;
    // The mobile portrait layout rotates the visible canvas. Its backing buffer
    // must use the unrotated layout dimensions that Unity's input mapping uses.
    const layoutWidth = canvas.clientWidth;
    const layoutHeight = canvas.clientHeight;
    if (!layoutWidth || !layoutHeight) return;
    const width = Math.max(1, Math.round(layoutWidth * pixelRatio));
    const height = Math.max(1, Math.round(layoutHeight * pixelRatio));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  }
  function schedule() {
    clearTimeout(timer);
    if (!document.hidden) timer = setTimeout(fit, 650);
  }
  function stop() {
    clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener('visibilitychange', schedule);
    window.removeEventListener('pageshow', schedule);
    window.removeEventListener('pagehide', onPageHide);
  }
  function onPageHide(event) {
    clearTimeout(timer);
    if (!event.persisted) stop();
  }
  const observer = new ResizeObserver(schedule);
  fit();
  observer.observe(canvas);
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('pageshow', schedule);
  window.addEventListener('pagehide', onPageHide);
  return stop;
}

// Use the same mobile drawing-buffer policy for encrypted releases and local WebGL builds.
function configureSoccerCanvas(canvas, config) {
  installMobileViewport();
  if (!document.documentElement.classList.contains('soccer-mobile')) return;
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  config.matchWebGLToCanvasSize = false;
  config.devicePixelRatio = pixelRatio;
  return watchMobileCanvas(canvas, pixelRatio);
}

// A Home Screen app on iPhone or iPad only receives controllers if the player has touched the screen
// before the page first asks for them. Unity asks as it starts, so its requests wait for a touch.
function holdControllersUntilTouch() {
  if (navigator.standalone !== true || !navigator.getGamepads || window.soccerControllersHeld) return;
  window.soccerControllersHeld = true;
  const held = [];
  const forControllers = type => type === 'gamepadconnected' || type === 'gamepaddisconnected';
  const { addEventListener: add, removeEventListener: remove } = window;
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, writable: true, value: () => [] });
  window.addEventListener = function (type, ...rest) {
    if (forControllers(type)) held.push([type, ...rest]);
    else add.call(this ?? window, type, ...rest);
  };
  window.removeEventListener = function (type, listener, ...rest) {
    if (!forControllers(type)) return remove.call(this ?? window, type, listener, ...rest);
    const index = held.findIndex(entry => entry[0] === type && entry[1] === listener);
    if (index >= 0) held.splice(index, 1);
  };
  function release() {
    delete navigator.getGamepads;
    delete window.addEventListener;
    delete window.removeEventListener;
    for (const entry of held) window.addEventListener(...entry);
    window.soccerControllersHeld = false;
    window.dispatchEvent(new Event('soccercontrollersready'));
  }
  add.call(window, 'touchend', function touched() {
    remove.call(window, 'touchend', touched, true);
    // iOS needs a moment after the touch before the page counts as the active window.
    setTimeout(release, 400);
  }, true);
}
holdControllersUntilTouch();
