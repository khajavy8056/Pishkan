/*
 * The browser half of the app's platform layer.
 *
 * Everything a browser knows and Dart does not — standalone mode, the install
 * prompt, notification permission, the push subscription, handing bytes to the
 * download manager — lives here, in one plain script with no build step. Dart
 * reaches it through `window.PishkanBridge` (lib/platform/web_bridge_web.dart),
 * so the Flutter code stays free of `eval`, of inline JS strings and of the DOM.
 *
 * Rules kept on purpose:
 *   - no function throws: every entry point resolves to a value the UI can show;
 *   - no secret is logged or stored anywhere except the session cache the
 *     service worker reads;
 *   - nothing here decides *policy* (when to ask, what to say) — that stays in
 *     Dart, where the Persian copy and the screen live.
 */
(function () {
  'use strict';

  var linkHandler = null;
  var deferredPrompt = null;

  function ua() {
    return navigator.userAgent || '';
  }

  function isIos() {
    var agent = ua();
    // iPadOS 13+ reports a desktop Safari UA, so touch support is the tell.
    if (/iPad|iPhone|iPod/.test(agent)) return true;
    return /Macintosh/.test(agent) && typeof document !== 'undefined' && 'ontouchend' in document;
  }

  function iosMajor() {
    if (!isIos()) return 0;
    var match = ua().match(/OS (\d+)[_.](\d+)/);
    if (match) return parseInt(match[1], 10) || 0;
    // iPadOS desktop UA has no "OS n_n"; the version is frozen at 16 in the UA.
    return /Macintosh/.test(ua()) ? 16 : 0;
  }

  function standalone() {
    try {
      if (window.navigator.standalone === true) return true;
      return window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: fullscreen)').matches;
    } catch (_) {
      return false;
    }
  }

  function platform() {
    if (isIos()) return 'ios';
    if (/Android/i.test(ua())) return 'android';
    return 'other';
  }

  // Browsers embedded in other apps cannot install anything on iOS: the share
  // sheet is not there, so «افزودن به صفحهٔ اصلی» is unreachable, and a link
  // shared into Instagram or Telegram is exactly how a customer arrives.
  // Naming the app is the whole help we can give — "open it in Safari" only
  // lands when the customer knows where they currently are.
  function inAppBrowser() {
    var agent = ua();
    if (/Instagram/i.test(agent)) return 'اینستاگرام';
    if (/FBAN|FBAV|FB_IAB|FB4A/i.test(agent)) return 'فیسبوک';
    if (/Messenger/i.test(agent)) return 'مسنجر';
    if (/Telegram/i.test(agent)) return 'تلگرام';
    if (/WhatsApp/i.test(agent)) return 'واتساپ';
    if (/LinkedInApp/i.test(agent)) return 'لینکدین';
    if (/musical_ly|BytedanceWebview|TikTok/i.test(agent)) return 'تیک‌تاک';
    if (/Twitter/i.test(agent)) return 'ایکس (توییتر)';
    if (/Snapchat/i.test(agent)) return 'اسنپ‌چت';
    if (/MicroMessenger/i.test(agent)) return 'وی‌چت';
    if (/Line\//i.test(agent)) return 'لاین';
    if (/GSA\//i.test(agent)) return 'اپ گوگل';
    // Android WebView has a dependable marker; iOS in-app browsers that wrap
    // SFSafariViewController look like Safari and cannot be told apart.
    if (/; wv\)/.test(agent)) return 'مرورگر درون‌برنامه‌ای';
    return '';
  }

  function permission() {
    try {
      if (typeof Notification === 'undefined') return 'unsupported';
      return Notification.permission || 'default';
    } catch (_) {
      return 'unsupported';
    }
  }

  function pushSupported() {
    try {
      return 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';
    } catch (_) {
      return false;
    }
  }

  function stateJson() {
    return JSON.stringify({
      standalone: standalone(),
      platform: platform(),
      iosMajor: iosMajor(),
      canPromptInstall: !!deferredPrompt,
      secure: window.isSecureContext === true,
      serviceWorker: 'serviceWorker' in navigator,
      notifications: permission(),
      push: pushSupported(),
      webview: inAppBrowser(),
    });
  }

  async function activeRegistration() {
    var registration = await navigator.serviceWorker.getRegistration('/');
    if (!registration) registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    if (registration.active) return registration;
    var ready = await navigator.serviceWorker.ready;
    return ready.active ? ready : registration;
  }

  function base64ToUint8Array(value) {
    var base64 = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    var raw = window.atob(base64);
    var arr = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i += 1) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  function keyToBase64(buffer) {
    if (!buffer) return '';
    var bytes = new Uint8Array(buffer);
    var text = '';
    for (var i = 0; i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
    return window.btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  window.PishkanBridge = {
    stateJson: function () {
      try {
        return stateJson();
      } catch (_) {
        return '{}';
      }
    },

    requestNotificationPermission: function () {
      return new Promise(function (resolve) {
        if (typeof Notification === 'undefined') return resolve('unsupported');
        // iOS requires this call to be inside the tap handler; it is, because
        // Dart calls it synchronously from the button's onPressed.
        try {
          var result = Notification.requestPermission(function (value) {
            resolve(value || Notification.permission || 'default');
          });
          if (result && typeof result.then === 'function') {
            result.then(function (value) {
              resolve(value || Notification.permission || 'default');
            }, function () {
              resolve('default');
            });
          }
        } catch (_) {
          resolve('default');
        }
      });
    },

    /**
     * Subscribe this browser and answer with everything the server needs:
     * `{ok:true, endpoint, p256dh, auth}` or `{ok:false, reason}`.
     */
    subscribePush: function (vapidKey) {
      return (async function () {
        try {
          if (!pushSupported()) return JSON.stringify({ ok: false, reason: 'unsupported' });
          if (!window.isSecureContext) return JSON.stringify({ ok: false, reason: 'unsupported' });
          if (Notification.permission === 'default') return JSON.stringify({ ok: false, reason: 'permission' });
          if (Notification.permission !== 'granted') return JSON.stringify({ ok: false, reason: 'denied' });
          var registration = await activeRegistration();
          if (!registration || !registration.active) return JSON.stringify({ ok: false, reason: 'unavailable' });
          var existing = await registration.pushManager.getSubscription();
          if (existing) {
            var currentKey = existing.options && existing.options.applicationServerKey;
            var wanted = base64ToUint8Array(vapidKey);
            var matches = currentKey && new Uint8Array(currentKey).length === wanted.length;
            if (matches) {
              for (var i = 0; i < wanted.length; i += 1) {
                if (new Uint8Array(currentKey)[i] !== wanted[i]) {
                  matches = false;
                  break;
                }
              }
            }
            // A subscription is bound to the key it was created with; a rotated
            // VAPID key needs a fresh subscription or every send fails silently.
            if (!matches) {
              await existing.unsubscribe().catch(function () {});
              existing = null;
            }
          }
          var subscription =
            existing ||
            (await registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: base64ToUint8Array(vapidKey),
            }));
          var json = subscription.toJSON ? subscription.toJSON() : {};
          var keys = json.keys || {};
          var p256dh = keys.p256dh || (subscription.getKey ? keyToBase64(subscription.getKey('p256dh')) : '');
          var auth = keys.auth || (subscription.getKey ? keyToBase64(subscription.getKey('auth')) : '');
          return JSON.stringify({
            ok: true,
            endpoint: subscription.endpoint,
            p256dh: p256dh,
            auth: auth,
          });
        } catch (error) {
          return JSON.stringify({ ok: false, reason: 'error', message: String((error && error.message) || error) });
        }
      })();
    },

    unsubscribePush: function () {
      return (async function () {
        try {
          if (!('serviceWorker' in navigator)) return 'ok';
          var registration = await navigator.serviceWorker.getRegistration('/');
          if (!registration) return 'ok';
          var subscription = await registration.pushManager.getSubscription();
          if (subscription) await subscription.unsubscribe();
          return 'ok';
        } catch (error) {
          return 'error';
        }
      })();
    },

    pushEndpoint: function () {
      return (async function () {
        try {
          if (!('serviceWorker' in navigator)) return '';
          var registration = await navigator.serviceWorker.getRegistration('/');
          if (!registration) return '';
          var subscription = await registration.pushManager.getSubscription();
          return subscription ? subscription.endpoint : '';
        } catch (_) {
          return '';
        }
      })();
    },

    showNotification: function (title, body, url, tag) {
      return (async function () {
        try {
          if (permission() !== 'granted') return 'denied';
          var options = {
            body: body || '',
            icon: '/icons/icon-192.png',
            badge: '/icons/icon-192.png',
            dir: 'rtl',
            lang: 'fa-IR',
            tag: tag || undefined,
            data: { url: url || '/' },
          };
          // The worker path is the only one iOS accepts, and it is also the one
          // that survives the tab being backgrounded.
          var registration = await navigator.serviceWorker.getRegistration('/');
          if (registration && registration.active) {
            await registration.showNotification(title || 'تک پیشخوان', options);
            return 'shown';
          }
          new Notification(title || 'تک پیشخوان', options);
          return 'shown';
        } catch (_) {
          return 'error';
        }
      })();
    },

    setNotificationLinkHandler: function (handler) {
      linkHandler = typeof handler === 'function' ? handler : null;
      if (!('serviceWorker' in navigator)) return;
      try {
        navigator.serviceWorker.addEventListener('message', function (event) {
          var data = event.data || {};
          if (data.type === 'pishkan:link' && data.link && linkHandler) {
            try {
              linkHandler(String(data.link));
            } catch (_) {}
          }
        });
      } catch (_) {}
    },

    /**
     * A link that launched the PWA: `?link=/app/requests/x` from a notification
     * click, or the manifest shortcut's own URL.
     */
    takeLaunchLink: function () {
      try {
        var params = new URLSearchParams(window.location.search);
        var link = params.get('link') || '';
        if (link) {
          // Drop it from the address bar so a reload does not re-open the same
          // case over whatever the customer navigated to afterwards.
          params.delete('link');
          var query = params.toString();
          var clean = window.location.pathname + (query ? '?' + query : '') + window.location.hash;
          window.history.replaceState(null, '', clean);
          return link;
        }
        return '';
      } catch (_) {
        return '';
      }
    },

    downloadBytes: function (name, bytes) {
      try {
        var blob = new Blob([bytes], { type: 'application/octet-stream' });
        var url = URL.createObjectURL(blob);
        var anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = name || 'pishkan-file';
        anchor.rel = 'noopener';
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        setTimeout(function () {
          URL.revokeObjectURL(url);
        }, 60000);
      } catch (_) {}
    },

    openUrl: function (url) {
      try {
        window.open(url, '_blank', 'noopener,noreferrer');
      } catch (_) {}
    },

    promptInstall: function () {
      return (async function () {
        try {
          if (!deferredPrompt) return 'manual';
          deferredPrompt.prompt();
          var choice = await deferredPrompt.userChoice;
          deferredPrompt = null;
          return (choice && choice.outcome) || 'dismissed';
        } catch (_) {
          return 'manual';
        }
      })();
    },

    registerSessionToken: function (token) {
      try {
        if (!('serviceWorker' in navigator)) return;
        navigator.serviceWorker.ready.then(function (registration) {
          if (registration.active) registration.active.postMessage({ type: 'pishkan:session', token: token || '' });
        });
      } catch (_) {}
    },

    applyUpdate: function () {
      return new Promise(function (resolve) {
        try {
          if (!('serviceWorker' in navigator)) {
            window.location.reload();
            return resolve('reloaded');
          }
          navigator.serviceWorker.getRegistration('/').then(function (registration) {
            if (!registration || !registration.waiting) {
              window.location.reload();
              return resolve('reloaded');
            }
            // The new worker takes over, then one reload puts the page on it.
            registration.waiting.postMessage({ type: 'SKIP_WAITING' });
            var done = false;
            navigator.serviceWorker.addEventListener('controllerchange', function () {
              if (done) return;
              done = true;
              window.location.reload();
              resolve('reloaded');
            });
            setTimeout(function () {
              if (done) return;
              done = true;
              window.location.reload();
              resolve('reloaded');
            }, 2500);
          });
        } catch (_) {
          window.location.reload();
          resolve('reloaded');
        }
      });
    },

    reload: function () {
      window.location.reload();
    },
  };

  // Chrome/Android only: the real install sheet. iOS never fires this, which is
  // exactly why the app also ships written steps for Safari.
  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    deferredPrompt = event;
  });
  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
  });

  // A page that comes back from the back/forward cache keeps its Dart state; a
  // visible signal lets the app refresh the feed instead of trusting old data.
  window.addEventListener('pageshow', function (event) {
    if (event.persisted && window.PishkanBridge) {
      try {
        window.dispatchEvent(new Event('pishkan:resumed'));
      } catch (_) {}
    }
  });
})();
