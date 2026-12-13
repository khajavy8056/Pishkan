package ir.takpishkhan.app.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import ir.takpishkhan.app.MainActivity
import ir.takpishkhan.app.R
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The «کارشناسان آنلاین» foreground service — the companion notice the office
 * approved on 2026-12-01 after the customer app registered no devices at all
 * («هیچ گوشی ثبت‌شده‌ای ندارد») and closed-app notices reached nobody.
 *
 * The office's conditions, in the order they matter:
 *
 *  1. **It must actually deliver.** Earlier the same day a permanent notice
 *     was removed precisely because it was theater; so this implementation
 *     carries the whole delivery path natively: an SSE connection to the
 *     office's own `/api/notifications/stream`, the tray entry built by
 *     [PushRenderer] (the same channels, the same app silhouette), and the
 *     delivery ack POSTed back. No Flutter engine is involved anywhere on
 *     this path — the process priority granted by this service is what keeps
 *     the socket alive while the app is closed.
 *  2. **The text is an offer, not a status line.** «تک پیشخوان — کارشناسان
 *     آنلاین پاسخگوی سوالات شما هستند», tap opens the support tab.
 *  3. **Swiping it away is forever.** LOW importance, non-ongoing, delete
 *     intent: one swipe and the service stops, the flag is remembered, and it
 *     never comes back on its own. There is deliberately no switch in the
 *     app to bring it back (the in-app card was removed on 2026-12-01 by
 *     office order); only a fresh install resets the flag.
 *
 * The service intentionally holds the token it needs in the app's private
 * preferences (MODE_PRIVATE, same file family every Flutter pref uses, but
 * outside it): the Flutter secure storage is unreadable from here, and a
 * socket that dies with the engine is the failure being fixed. It never
 * leaves the device except to the office's own server, it is wiped on
 * sign-out and on a 401, and it is never logged.
 */
class ExpertsOnlineService : Service() {

    @Volatile private var worker: Thread? = null
    @Volatile private var connection: HttpURLConnection? = null
    private val stopped = AtomicBoolean(false)

    override fun onBind(intent: Intent?): IBinder? = null

    /**
     * START_STICKY: if the *system* kills this process to reclaim memory (not
     * the customer — a swipe of the notice calls stopSelf() and the flag then
     * suppresses any restart), the service comes back with a null intent and
     * re-opens its stream, rather than leaving the customer with a silently
     * dead channel. The dismiss flag is re-checked in onCreate, so a restart
     * can never resurrect a notice the customer swiped away.
     */
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_STICKY
    }

    override fun onCreate() {
        super.onCreate()
        ensureChannel(this)
        if (!ExpertsOnline.isEnabled(this) || !ExpertsOnline.hasSession(this)) {
            // No notice without a delivery path behind it: a line in the shade
            // that promises support and delivers nothing is worse than silence.
            stopSelf()
            return
        }
        ExpertsOnline.running.set(true)
        startForeground(NOTIFICATION_ID, buildNotification(this))
        worker = Thread({ streamLoop() }, "pishkan-experts-sse").apply {
            isDaemon = true
            start()
        }
    }

    override fun onDestroy() {
        stopped.set(true)
        // Wake the reader thread out of readLine so the notice really stops
        // the moment the customer swipes it away — not after the next heartbeat.
        connection?.disconnect()
        worker?.interrupt()
        worker = null
        ExpertsOnline.running.set(false)
        super.onDestroy()
    }

    /** The SSE loop: connect, read events, reconnect with backoff. */
    private fun streamLoop() {
        var delayMs = 2000L
        while (!stopped.get() && !Thread.currentThread().isInterrupted) {
            if (!ExpertsOnline.isEnabled(this)) return
            val creds = ExpertsOnline.session(this) ?: return
            var ok = false
            try {
                ok = openStream(creds)
            } catch (_: InterruptedException) {
                return
            } catch (_: Exception) {
                ok = false
            }
            if (stopped.get()) return
            // A clean disconnect or an error both land here. Backoff resets on
            // any successful connection and only grows while we are down.
            if (!ok) {
                try {
                    Thread.sleep(delayMs)
                } catch (_: InterruptedException) {
                    return
                }
                delayMs = (delayMs * 2).coerceAtMost(30_000L)
            } else {
                delayMs = 2000L
            }
        }
    }

    /** Returns true when a connection was established and closed cleanly. */
    private fun openStream(creds: Pair<String, String>): Boolean {
        val (server, token) = creds
        val url = URL(server.trimEnd('/') + "/api/notifications/stream")
        val connection = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            // The office server emits a heartbeat comment every ~25s; a read
            // timeout this long only trips when the network is truly gone.
            readTimeout = 75_000
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Accept", "text/event-stream")
            setRequestProperty("Cache-Control", "no-cache")
            // The office handset holds the maintenance bypass like the office
            // browser does; without it this stream is refused with 503 while
            // the gate is armed.
            OfficeGate.cookieHeader(this@ExpertsOnlineService)?.let { setRequestProperty("Cookie", it) }
            doInput = true
        }
        try {
            this@ExpertsOnlineService.connection = connection
            val code = connection.responseCode
            if (code == 401 || code == 403) {
                // The session died (sign-out on another screen, expiry). The
                // native copy is now useless: wipe it so the notice goes quiet
                // instead of hammering the server once every few seconds.
                ExpertsOnline.clearSession(this)
                return false
            }
            if (code != 200) return false
            BufferedReader(InputStreamReader(connection.inputStream, StandardCharsets.UTF_8)).use { reader ->
                var eventName = ""
                val data = StringBuilder()
                while (!stopped.get() && ExpertsOnline.isEnabled(this)) {
                    val line = try {
                        reader.readLine() ?: break
                    } catch (_: java.net.SocketTimeoutException) {
                        continue // dead-air check: dismissed flag, then keep reading
                    }
                    if (line.isEmpty()) {
                        if (eventName == "notification" && data.isNotEmpty()) {
                            onNotice(this, data.toString())
                        }
                        eventName = ""
                        data.setLength(0)
                        continue
                    }
                    if (line.startsWith(":")) continue // heartbeat comment
                    if (line.startsWith("event:")) {
                        eventName = line.substring(6).trim()
                    } else if (line.startsWith("data:")) {
                        if (data.isNotEmpty()) data.append('\n')
                        data.append(line.substring(5).trimStart())
                    }
                }
            }
            return true
        } finally {
            if (this@ExpertsOnlineService.connection === connection) {
                this@ExpertsOnlineService.connection = null
            }
            connection.disconnect()
        }
    }

    /** Build the tray entry exactly like the push path, then report delivery. */
    private fun onNotice(context: Context, json: String) {
        val notice = try {
            JSONObject(json)
        } catch (_: Exception) {
            return
        }
        val id = notice.optString("id")
        if (id.isBlank()) return
        // The stream replays every notice this device has not confirmed yet on
        // each (re)connect — that is the rescue path, but it must not re-alert
        // for something the tray already showed. Same rule as the poll path:
        // dedupe on id:revision, remember the last 100.
        val revision = notice.optInt("revision", 1)
        val seenKey = "$id:$revision"
        if (ExpertsOnline.wasRecentlyShown(context, seenKey)) {
            // Already in the shade: report it again so the pending queue drains.
            ExpertsOnline.postAck(context, id)
            return
        }
        // Omit an empty tag: PushRenderer falls back to the notification id in
        // that case, and a bare empty tag would collapse every notice onto one
        // tray row.
        val data = mutableMapOf(
            "title" to notice.optString("title"),
            "body" to notice.optString("body"),
            "link" to notice.optString("link"),
            "kind" to notice.optString("kind").ifBlank { "info" },
            "notificationId" to id,
        )
        notice.optString("tag").takeIf { it.isNotBlank() }?.let { data["tag"] = it }
        val shown = PushRenderer.show(context, data)
        if (shown.isBlank()) return // tray disabled (POST_NOTIFICATIONS revoked): say nothing
        ExpertsOnline.rememberShown(context, seenKey)
        ExpertsOnline.postAck(context, shown)
    }

    companion object {
        const val CHANNEL_ID = "pishkan_online_v1"
        const val NOTIFICATION_ID = 4711
        const val ACTION_DISMISS = "ir.takpishkhan.app.ACTION_DISMISS_EXPERTS"

        internal fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            // LOW forever: visible in the shade, silent, never vibrates. A
            // channel's importance is fixed at first creation — this is the
            // boring decision and stays that way.
            val channel = NotificationChannel(
                CHANNEL_ID,
                "کارشناسان آنلاین",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "اعلان همیشگی؛ با کشیدنش به طرفین حذف می‌شود"
                setShowBadge(false)
                setSound(null, null)
                enableVibration(false)
                enableLights(false)
            }
            manager.createNotificationChannel(channel)
        }

        internal fun buildNotification(context: Context): Notification {
            val tap = Intent(context, MainActivity::class.java).apply {
                // Same deep link every push uses; the app opens the support
                // tab, which is what «اگر سوالی داری بپرس» promises.
                putExtra("pishkan.push.link", "/app/support")
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val tapIntent = PendingIntent.getActivity(
                context, NOTIFICATION_ID, tap,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val dismiss = Intent(context, ExpertsOnlineDismissReceiver::class.java).apply {
                action = ACTION_DISMISS
            }
            val dismissIntent = PendingIntent.getBroadcast(
                context, NOTIFICATION_ID, dismiss,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            return NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_pishkan)
                .setContentTitle("تک پیشخوان")
                .setContentText("کارشناسان آنلاین پاسخگوی سوالات شما هستند")
                .setStyle(NotificationCompat.BigTextStyle().bigText("کارشناسان آنلاین پاسخگوی سوالات شما هستند"))
                .setContentIntent(tapIntent)
                .setDeleteIntent(dismissIntent)
                .setOngoing(false)
                .setOnlyAlertOnce(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build()
        }
    }
}

/**
 * Swipe-away handling. Explicitly NOT exported; the only thing it does is
 * remember «the customer dismissed the experts notice» and stop the service,
 * so there is nothing worth triggering from outside the app.
 */
class ExpertsOnlineDismissReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != ExpertsOnlineService.ACTION_DISMISS) return
        ExpertsOnline.markDismissed(context)
        context.stopService(Intent(context, ExpertsOnlineService::class.java))
    }
}

/**
 * State and lifecycle for the experts-online notice, shared by the service,
 * the activity and the method channel the Dart side talks to.
 *
 * Two tiny preference files, both MODE_PRIVATE:
 *  - `pishkan_experts_online` — the one boolean the customer's swipe sets;
 *  - `pishkan_experts_online_session` — server URL + token for the native
 *    socket. Wiped on sign-out and on a 401. Never logged.
 */
object ExpertsOnline {
    private const val PREFS = "pishkan_experts_online"
    private const val KEY_DISMISSED = "dismissed"
    private const val SESSION_PREFS = "pishkan_experts_online_session"
    private const val KEY_SERVER = "serverUrl"
    private const val KEY_TOKEN = "token"

    // AtomicBoolean already guarantees visibility; @Volatile is only legal on
    // mutable (`var`) properties and is a compile error on a `val`.
    internal val running = AtomicBoolean(false)

    fun isDismissed(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_DISMISSED, false)

    fun isEnabled(context: Context): Boolean = !isDismissed(context)

    fun markDismissed(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putBoolean(KEY_DISMISSED, true).apply()
        running.set(false)
    }

    fun clearDismissed(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putBoolean(KEY_DISMISSED, false).apply()
    }

    fun hasSession(context: Context): Boolean = session(context) != null

    /** The (server, token) pair, or null when there is nothing to connect with. */
    fun session(context: Context): Pair<String, String>? {
        val prefs = context.getSharedPreferences(SESSION_PREFS, Context.MODE_PRIVATE)
        val server = prefs.getString(KEY_SERVER, "").orEmpty().trim()
        val token = prefs.getString(KEY_TOKEN, "").orEmpty()
        if (server.isEmpty() || token.isEmpty()) return null
        return server to token
    }

    fun setSession(context: Context, serverUrl: String, token: String) {
        // A sign-in that changes the account may arrive while the native
        // socket is still open on the previous one; bounce the connection so
        // notices stop flowing to (and from) the old session. A restart is
        // only forced when the pair actually changed.
        val previous = session(context)
        context.getSharedPreferences(SESSION_PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_SERVER, serverUrl.trim())
            .putString(KEY_TOKEN, token)
            .apply()
        val next = session(context)
        if (previous != null && next != null && previous != next) {
            stop(context)
        }
        // A fresh sign-in may have been sitting on a stopped notice.
        startIfAllowed(context)
    }

    fun clearSession(context: Context) {
        context.getSharedPreferences(SESSION_PREFS, Context.MODE_PRIVATE).edit().clear().apply()
        stop(context)
    }

    fun status(context: Context): Map<String, Boolean> = mapOf(
        "enabled" to isEnabled(context),
        "running" to running.get(),
    )

    /**
     * Start the notice unless the customer dismissed it. Safe to call on every
     * app entry; a no-op when already running, when dismissed, or when there is
     * no session (a notice with no delivery path behind it must not be shown).
     */
    fun startIfAllowed(context: Context) {
        if (isDismissed(context)) return
        if (!hasSession(context)) return
        try {
            context.startForegroundService(Intent(context, ExpertsOnlineService::class.java))
        } catch (_: Exception) {
            // Android 12+ restricts background starts; the next app entry
            // tries again. The notice is an enhancement, never a crash.
        }
    }

    fun stop(context: Context) {
        context.stopService(Intent(context, ExpertsOnlineService::class.java))
    }

    /** The Dart side flips the same switch the customer sees. */
    fun setEnabled(context: Context, enabled: Boolean): Map<String, Boolean> {
        if (enabled) {
            clearDismissed(context)
            startIfAllowed(context)
        } else {
            markDismissed(context)
            stop(context)
        }
        return status(context)
    }

    // --- replay dedupe -------------------------------------------------------

    private const val SEEN_PREFS = "pishkan_experts_seen"
    private const val SEEN_KEY = "ids"
    private const val SEEN_CAP = 100

    /** True when this device already announced `id:revision` to the tray. */
    fun wasRecentlyShown(context: Context, key: String): Boolean =
        loadSeen(context).contains(key)

    /** Remember a shown notice; the seen list is capped, newest wins. */
    fun rememberShown(context: Context, key: String) {
        val ids = (loadSeen(context) + key).takeLast(SEEN_CAP)
        context.getSharedPreferences(SEEN_PREFS, Context.MODE_PRIVATE)
            .edit().putString(SEEN_KEY, ids.joinToString("\n")).apply()
    }

    private fun loadSeen(context: Context): List<String> =
        context.getSharedPreferences(SEEN_PREFS, Context.MODE_PRIVATE)
            .getString(SEEN_KEY, "").orEmpty()
            .split('\n').map { it.trim() }.filter { it.isNotEmpty() }

    /**
     * Report a shown notice to the delivery ledger. Best effort: a failure
     * means the row stays «waiting» and the server's retry sweeper re-sends
     * later — the tag makes the duplicate collapse onto one tray row.
     */
    internal fun postAck(context: Context, noticeId: String) {
        val creds = session(context) ?: return
        val (server, token) = creds
        try {
            val connection = (URL(server.trimEnd('/') + "/api/notifications/ack").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10_000
                readTimeout = 10_000
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Content-Type", "application/json")
                OfficeGate.cookieHeader(context)?.let { setRequestProperty("Cookie", it) }
                doOutput = true
            }
            val body = JSONObject()
                .put("ids", org.json.JSONArray().put(noticeId))
                .put("channel", "live")
                .put("deviceRef", "experts-fgs")
                .toString()
            OutputStreamWriter(connection.outputStream, StandardCharsets.UTF_8).use { it.write(body) }
            // Drain: completing the request; the value itself is meaningless here.
            val drained = connection.responseCode
            connection.disconnect()
        } catch (_: Exception) {
            // The sweeper covers this later; never fail the notice itself.
        }
    }
}
