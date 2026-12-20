// Shared by the unlocked release and Unity's local WebGL template.
function installMobileViewport() {
  // iPadOS can advertise a desktop Mac. Touch alone also includes Windows laptops.
  const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const root = document.documentElement;
  if (!mobile || root.classList.contains('soccer-mobile')) return;
  root.classList.add('soccer-mobile');

  // Let the browser keep cutouts outside Unity's input coordinates.
  const viewport = document.querySelector('meta[name="viewport"]') ?? document.createElement('meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1, viewport-fit=contain';
  if (!viewport.isConnected) document.head.append(viewport);
  const style = document.createElement('style');
  style.textContent = `
    html, body { margin: 0; overflow: hidden; overscroll-behavior: none; background: #171514; }
    body { position: fixed; inset: 0; }
    #game, #unity-container, #unity-canvas, #soccer-loading, #soccer-fullscreen {
      touch-action: none; -webkit-touch-callout: none; -webkit-user-select: none; user-select: none;
    }
    #game, #unity-container, #soccer-fullscreen-layer {
      position: fixed; inset: 0; width: 100vw; height: 100vh; height: 100dvh;
      min-height: 0; transform-origin: top left;
    }
    #unity-canvas, #soccer-loading {
      display: block; width: 100% !important; height: 100% !important;
    }
    #unity-canvas { position: absolute; inset: 0; }
    #soccer-fullscreen-layer {
      z-index: 3; pointer-events: none;
      --hud-pixel: min(100vw / 670, 100vh / 360);
      --hud-pixel: min(100vw / 670, 100dvh / 360);
    }
    #soccer-fullscreen {
      position: absolute; right: calc(12 * var(--hud-pixel)); top: calc(10 * var(--hud-pixel));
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
    @media (orientation: portrait) {
      #game, #unity-container, #soccer-fullscreen-layer {
        width: 100vh !important; width: 100dvh !important; height: 100vw !important;
        transform: translateX(100vw) rotate(90deg) !important;
      }
      #soccer-fullscreen-layer {
        --hud-pixel: min(100vh / 670, 100vw / 360);
        --hud-pixel: min(100dvh / 670, 100vw / 360);
      }
    }
  `;
  document.head.append(style);

  // Unity reads the unrotated layout size and maps browser input to local CSS pixels.
  window.soccerCanvasRotated = () => matchMedia('(orientation: portrait)').matches;
  window.soccerCanvasPoint = (canvas, x, y) => {
    const rect = canvas.getBoundingClientRect();
    return window.soccerCanvasRotated() ? [y - rect.top, rect.right - x] : [x - rect.left, y - rect.top];
  };
  // Emscripten marshals each Touch's client coordinates before Unity receives it.
  // Give its callback a local-coordinate view of the contacts while leaving the real event intact.
  window.soccerCanvasTouchEvent = (canvas, event) => {
    if (!window.soccerCanvasRotated()) return event;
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
  document.body.append(layer);
  window.soccerFullscreenButtonVisible = () => !button.hidden && button.isConnected;

  const fullscreen = () => document.fullscreenElement ?? document.webkitFullscreenElement;
  const installed = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone;
  const request = root.requestFullscreen ?? root.webkitRequestFullscreen;
  const supported = request && (document.fullscreenEnabled ?? document.webkitFullscreenEnabled) !== false;
  let pending = false;
  async function lockLandscape() {
    try {
      await window.screen.orientation?.lock?.('landscape');
    } catch { /* The CSS rotation still keeps the game in landscape. */ }
  }
  function changed() {
    button.hidden = !supported || Boolean(fullscreen()) || installed();
    if (fullscreen() || installed()) lockLandscape();
  }
  document.addEventListener('fullscreenchange', changed);
  document.addEventListener('webkitfullscreenchange', changed);
  changed();
  button.addEventListener('click', async event => {
    event.stopPropagation();
    if (!event.isTrusted || pending || button.hidden || navigator.userActivation?.isActive === false) return;
    pending = true;
    try {
      if (root.requestFullscreen) await request.call(root, { navigationUI: 'hide' });
      else await request.call(root);
    } catch { /* Leave the button available to retry and keep the landscape view. */ }
    finally { pending = false; }
  });
  for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'mousedown', 'mouseup']) {
    button.addEventListener(type, event => event.stopPropagation());
  }

  // The release loader removes the game contents on error. Remove the control at the same time.
  const game = document.getElementById('game');
  if (game) new MutationObserver(() => {
    if (!game.querySelector('#unity-canvas, #soccer-loading')) layer.remove();
  }).observe(game, { childList: true });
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
