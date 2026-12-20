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
    #game, #unity-container, #soccer-loading, #unity-canvas, #soccer-rotate {
      touch-action: none; -webkit-touch-callout: none; -webkit-user-select: none; user-select: none;
    }
    #unity-canvas {
      display: block; width: 100vw !important; height: 100% !important; height: 100dvh !important;
    }
    #soccer-rotate { display: none; }
    @media (orientation: portrait) {
      /* Keep Unity running at landscape dimensions. Rotating the canvas with
         a transform would put touches in the wrong coordinate system. */
      #unity-container, #unity-canvas, #soccer-loading {
        visibility: hidden; pointer-events: none;
        width: 100vh !important; width: 100dvh !important; height: 100vw !important;
      }
      #soccer-rotate {
        position: fixed; inset: 0; z-index: 2; display: grid; justify-items: center;
        align-content: center; gap: 12px; padding: 16px; text-align: center;
        background: radial-gradient(ellipse at 50% 35%, #41332a, #201d1b 52%, #151413);
        color: #e3d9d0; font: 500 clamp(14px, 4vw, 18px) system-ui, sans-serif;
      }
      #soccer-rotate svg { width: min(32vw, 144px); margin-bottom: 12px; }
      #soccer-rotate strong {
        color: #fffaf5; font: italic 900 clamp(24px, 8vw, 42px)/1 Arial, sans-serif;
        letter-spacing: -.035em; text-transform: uppercase;
      }
      #soccer-rotate strong::after { content: '.'; color: #ff9e39; }
      #soccer-rotate button {
        margin-top: 16px; border: 0; border-radius: 8px; padding: 14px 24px;
        background: #ff9e39; color: #211911; font: 700 16px system-ui, sans-serif;
      }
    }
  `;
  document.head.append(style);

  // The unlocked release owns #game and replaces its children on a load error.
  // The local Unity template puts its container directly under the body.
  const rotate = document.createElement('div');
  rotate.id = 'soccer-rotate';
  rotate.innerHTML = `
    <svg viewBox="0 0 132 102" aria-hidden="true" fill="none" stroke="#fffaf5"
         stroke-width="5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M38 21a38 38 0 0 1 63 5m-1-16 2 17-17-2" stroke="#ff9e39"/>
      <rect x="6" y="38" width="120" height="60" rx="11"/>
      <path d="M17 61v14" stroke-width="4"/>
      <circle cx="66" cy="68" r="19" fill="#ff9e39" stroke="none"/>
      <path d="M53 54l13 6q9 4 2 13l-9 13m12-18 13-6m-31 7 7 3m5-20 6 3m4 20 4 6"
            stroke="#382b22" stroke-width="3"/>
    </svg>
    <strong>Rotate to play</strong>
    <span>Miso Ball plays in landscape.</span>
    <button type="button" hidden>Tap for fullscreen</button>`;
  (document.getElementById('game') ?? document.body).append(rotate);
  const button = rotate.querySelector('button');

  // Fullscreen may be required for a native rotation lock. The viewport rule
  // above also covers browsers that reject the request or lack the API.
  async function lockLandscape() {
    try {
      await window.screen.orientation?.lock?.('landscape');
    } catch { /* Wait for the player to turn the device. */ }
  }
  lockLandscape();
  const request = root.requestFullscreen ?? root.webkitRequestFullscreen;
  if (!request || (document.fullscreenEnabled ?? document.webkitFullscreenEnabled) === false
      || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone) return;

  // A real exit arms the next in-game tap. Don't request from the change
  // event itself, or keep asking on every input if the browser denies access.
  const fullscreen = () => document.fullscreenElement ?? document.webkitFullscreenElement;
  let armed = !fullscreen();
  button.hidden = !armed;
  function changed() {
    armed = !fullscreen();
    button.hidden = !armed;
    if (!armed) lockLandscape();
  }
  document.addEventListener('fullscreenchange', changed);
  document.addEventListener('webkitfullscreenchange', changed);

  // The same gesture can produce both pointerup and touchend. Disarm before
  // requesting and leave the event intact for Unity's input handlers.
  async function enter(event) {
    if (!armed || fullscreen() || !event.isTrusted || event.pointerType === 'mouse'
        || navigator.userActivation?.isActive === false
        || !event.target.closest?.('#unity-canvas, #unity-container, #soccer-loading, #soccer-rotate')) return;
    armed = false;
    button.hidden = true;
    try {
      if (root.requestFullscreen) await request.call(root, { navigationUI: 'hide' });
      else await request.call(root);
    } catch {
      // Some mobile browsers reserve fullscreen for video. Keep the viewport fit.
    }
  }
  window.addEventListener('pointerup', enter, { capture: true, passive: true });
  window.addEventListener('touchend', enter, { capture: true, passive: true });
  button.addEventListener('click', enter);
}
