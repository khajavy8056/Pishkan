package ir.takpishkhan.app.push

import android.content.Context
import android.util.Log
import me.pushy.sdk.Pushy

/**
 * Pushy (pushy.me) — the second push network, for phones Google cannot reach.
 *
 * ## Why a second network at all
 *
 * On many phones here Firebase never delivers: Google Play services may be absent
 * on a vendor ROM, or the Firebase endpoints are filtered, which the SDK reports as
 * `SERVICE_NOT_INTERNAL`. Until now those phones fell back to the feed poll —
 * honest, but minutes late and at the mercy of Android's background limits.
 * Pushy's connection is not Google's, so the same phone can be reached while the
 * app is closed.
 *
 * ## One phone, one ping
 *
 * A token is only requested when Firebase gave none (see `PushService.registerWithServer`
 * in Dart). A phone with a working Firebase token stays on Firebase; a phone
 * without one is registered on Pushy *instead of* only on the feed. The server
 * retires whichever transport the installation no longer uses, so one notice is
 * never delivered twice.
 *
 * ## Rendering stays ours
 *
 * The server sends a data-only payload (no `notification` block), which lands in
 * [PushyReceiver] and is drawn by [PushRenderer]: same channels, same
 * per-category sound, same deep link, same progress bar as the FCM path. Pushy
 * does not build notifications on Android, which suits us — the system-rendered
 * variant is the plain white square this project already replaced.
 *
 * ## Failure is never fatal
 *
 * Everything here is best-effort. Pushy missing, misconfigured or offline must not
 * break the app: the feed still delivers, and the «اعلان‌ها» screen says which
 * path this phone is actually on. The customer only ever sees a sentence, never an
 * SDK exception.
 */
object PushyBridge {
    private const val TAG = "PushyBridge"
    private const val PREF_KEY = "flutter.pishkan.push.pushyToken"

    @Volatile private var started = false

    /** The token Pushy assigned to this installation, once it answered. */
    @Volatile var deviceToken: String? = null
        private set

    /** A customer-safe sentence for the status card; never an exception's text. */
    @Volatile var lastProblem: String? = null
        private set

    /** The token from a previous run, so a closed app can still register on start. */
    fun storedToken(context: Context): String? {
        val saved = context.getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
            .getString(PREF_KEY, null)
        return saved?.takeIf { it.isNotBlank() }
    }

    /**
     * Start listening and, in the background, make sure this phone has a token.
     *
     * Called from `Application.onCreate` so a push that arrives while the app is
     * closed finds an initialised SDK — the same trap the FCM path documents.
     * Idempotent.
     */
    @Synchronized
    fun ensure(context: Context) {
        if (started) return
        started = true
        val app = context.applicationContext
        try {
            // Restarts the socket service after the user force-closed the app.
            Pushy.listen(app)
        } catch (error: Exception) {
            problem("Pushy listen failed: ${error.javaClass.simpleName}")
            return
        }
        // `Pushy.register` is a blocking network call — never on the main thread.
        Thread {
            try {
                if (Pushy.isRegistered(app)) {
                    val existing = Pushy.register(app)
                    if (!existing.isNullOrBlank()) publish(app, existing)
                    return@Thread
                }
                val token = Pushy.register(app)
                if (token.isNullOrBlank()) {
                    problem("Pushy returned an empty token")
                } else {
                    publish(app, token)
                }
            } catch (error: Exception) {
                // A vendor ROM without a network, a blocked port, or a missing
                // permission. The exception type is not named on purpose: the SDK
                // throws its own class, and one wrong import would break the whole
                // build for a message nobody reads. What matters is that the feed
                // covers delivery and the customer gets a sentence, not a stack.
                problem("Pushy registration failed: ${error.javaClass.simpleName}")
            }
        }.apply { name = "pushy-register"; isDaemon = true }.start()
    }

    private fun publish(context: Context, token: String) {
        deviceToken = token
        lastProblem = null
        context.getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
            .edit().putString(PREF_KEY, token).apply()
        HeadlessPush.ensureRunning(context)
        PushBridge.currentEngine()?.let { engine ->
            try {
                io.flutter.plugin.common.MethodChannel(engine.dartExecutor.binaryMessenger, "ir.takpishkhan.app/push")
                    .invokeMethod("registerPushyToken", token)
            } catch (_: Exception) {
                // Stored in preferences; uploaded at the next app start.
            }
        }
    }

    private fun problem(message: String) {
        lastProblem = "مسیر جایگزین اعلان (Pushy) روی این گوشی فعال نشد؛ اعلان‌ها با کمی تأخیر داخل برنامه می‌رسند."
        Log.w(TAG, message)
    }
}
