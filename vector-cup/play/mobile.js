// Shared by the unlocked release and Unity's local WebGL template.
function installMobileViewport() {
  // iPadOS can advertise a desktop Mac. Touch alone also includes Windows laptops.
  const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const root = document.documentElement;
  if (!mobile || root.classList.contains('soccer-mobile')) return;
  root.classList.add('soccer-mobile');

  // Let the browser keep cutouts outside Unity's input coordinates. Both the
  // portrait and landscape layouts follow the visible area as browser bars move.
  const viewport = document.querySelector('meta[name="viewport"]') ?? document.createElement('meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width, initial-scale=1, viewport-fit=contain';
  if (!viewport.isConnected) document.head.append(viewport);
  const style = document.createElement('style');
  style.textContent = `
    html, body { margin: 0; overflow: hidden; overscroll-behavior: none; background: #171514; }
    body { position: fixed; inset: 0; }
    #game, #unity-container, #soccer-loading, #unity-canvas {
      touch-action: none; -webkit-touch-callout: none; -webkit-user-select: none; user-select: none;
    }
    #unity-canvas {
      display: block; width: 100vw !important; height: 100% !important; height: 100dvh !important;
    }
  `;
  document.head.append(style);

  const request = root.requestFullscreen ?? root.webkitRequestFullscreen;
  if (!request || (document.fullscreenEnabled ?? document.webkitFullscreenEnabled) === false
      || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone) return;

  // Use capture so Unity still receives the original touch. Only attempt once,
  // including on denial, so the next gameplay tap never reverses a user's exit.
  async function enter(event) {
    if (!event.isTrusted || event.pointerType === 'mouse' || navigator.userActivation?.isActive === false) return;
    window.removeEventListener('pointerup', enter, true);
    window.removeEventListener('touchend', enter, true);
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    try {
      if (root.requestFullscreen) await request.call(root, { navigationUI: 'hide' });
      else await request.call(root);
    } catch {
      // Some mobile browsers reserve fullscreen for video. Keep the viewport fit.
    }
  }
  window.addEventListener('pointerup', enter, { capture: true, passive: true });
  window.addEventListener('touchend', enter, { capture: true, passive: true });
}
