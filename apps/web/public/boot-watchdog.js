/*
 * Safety net for the branded boot splash.
 *
 * The splash in index.html is intentional: it gives the first paint something
 * better than a white screen while the client bundle boots. But if that bundle
 * never arrives (a blocked asset, a captive portal, a dropped connection), the
 * splash used to sit there forever saying "in progress" with no way out. After
 * twelve seconds we say what happened and offer a retry.
 */
(function () {
  window.setTimeout(function () {
    var splash = document.getElementById('boot-splash');
    if (!splash || !splash.isConnected) return;
    var label = splash.querySelector('.boot-splash__label');
    var content = splash.querySelector('.boot-splash__content');
    if (!label || !content) return;
    if (content.querySelector('[data-boot-retry]')) return;

    label.textContent = 'بارگذاری طولانی شد. اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.';

    var retry = document.createElement('button');
    retry.type = 'button';
    retry.setAttribute('data-boot-retry', '1');
    retry.textContent = 'تلاش دوباره';
    retry.style.cssText =
      'margin-top:16px;border:0;border-radius:999px;padding:12px 22px;font:inherit;' +
      'font-weight:700;color:#fff;cursor:pointer;' +
      'background:linear-gradient(135deg,#22d3ee,#0ea5e9 55%,#1d4ed8)';
    retry.addEventListener('click', function () {
      window.location.reload();
    });
    content.appendChild(retry);
  }, 12000);
})();
