/* Honor a mobile browser's explicit "Desktop site" request before the app paints. */
(function () {
  var viewport = document.querySelector('meta[name="viewport"]');
  if (!viewport || !window.screen) return;

  var screenWidth = window.screen.width || window.innerWidth || 0;
  var hasTouch = (navigator.maxTouchPoints || 0) > 0 || ('ontouchstart' in window);
  if (!hasTouch || screenWidth > 900) return;

  var userAgent = navigator.userAgent || '';
  var userAgentData = navigator.userAgentData;
  var desktopRequested = userAgentData
    ? userAgentData.mobile === false
    : (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)
      || (/Linux x86_64|X11/i.test(userAgent) && !/Android|Mobile|iPhone/i.test(userAgent));

  if (!desktopRequested) return;

  // Keep the whole desktop canvas visible initially, while allowing normal pinch zoom.
  var scale = Math.max(0.25, Math.min(1, screenWidth / 1024));
  viewport.setAttribute(
    'content',
    'width=1024, initial-scale=' + scale.toFixed(3) + ', maximum-scale=5, user-scalable=yes, viewport-fit=cover',
  );
  document.documentElement.setAttribute('data-desktop-requested', 'true');
})();
