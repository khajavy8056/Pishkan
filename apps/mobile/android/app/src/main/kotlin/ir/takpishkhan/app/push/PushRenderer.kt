package ir.takpishkhan.app.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import ir.takpishkhan.app.R
import io.flutter.FlutterInjector
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.dart.DartExecutor
import io.flutter.plugin.common.MethodChannel
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.roundToInt

/**
 * Builds and posts the tray notification for one push message.
 *
 * ## Why the rendering lives in Kotlin
 *
 * The message arrives as a *data-only* FCM message, so Flutter is not
 * guaranteed to be running: when the app is closed, Android starts a background
 * isolate for the receiver and stops it again a few seconds later. Doing the
 * tray work natively means the notification appears immediately and correctly
 * even if the Dart isolate never reaches a `runApp()`.
 *
 * ## What makes it look like a real app's notification
 *
 * - a colour accent, so the icon does not render as a grey blob on Android 6+;
 * - `setProgress` for case stages, which draws the same determinate bar a
 *   delivery app uses;
 * - the same tag for the same case, so stage 4 *replaces* stage 3 instead of
 *   stacking a column of stale rows;
 * - an inbox-style expanded view for longer bodies;
 * - a deep link carried in the payload, so a tap lands on the case, not on the
 *   home screen.
 */
object PushRenderer {
    const val CHANNEL_STAGE = "pishkan_requests_v4"
    const val CHANNEL_MESSAGE = "pishkan_messages_v4"
    const val CHANNEL_INVOICE = "pishkan_invoices_v4"
    const val CHANNEL_ANNOUNCE = "pishkan_stories_v4"
    const val CHANNEL_GENERAL = "pishkan_general_v4"

    private const val ACCENT = 0xFF1D4ED8.toInt()

    /**
     * Sounds this build can actually play.
     *
     * The server now decides the sound per notification category (see
     * `notification_templates`), and sends its key in the payload. Only keys in
     * this list are honoured: a channel id is permanent in Android, so an
     * arbitrary value from the network would otherwise create a channel per
     * value and leave them in the customer's settings forever.
     */
    private val KNOWN_SOUNDS = setOf(
        "notify_warm_rise", "notice_soft", "message_soft", "invoice_soft", "action_success", "action_error",
    )

    /** Persian name for each channel's notification-settings entry. */
    private fun channelName(channel: String): String = when (channel) {
        CHANNEL_STAGE -> "تغییرات پرونده‌ها"
        CHANNEL_MESSAGE -> "پیام‌ها"
        CHANNEL_INVOICE -> "فاکتورها"
        CHANNEL_ANNOUNCE -> "اطلاعیه‌ها و بنرها"
        else -> "اطلاع‌رسانی سامانه"
    }

    /** Latin digits → Persian digits, mirroring `faDigits` in Dart. */
    internal fun faDigits(value: Int): String {
        val text = value.toString()
        val out = StringBuilder(text.length)
        for (ch in text) out.append(if (ch in '0'..'9') '۰' + (ch - '0') else ch)
        return out.toString()
    }

    /** Which channel a message belongs on; mirrors NotifierService in Dart. */
    fun channelFor(data: Map<String, String>): String {
        val link = data["link"] ?: ""
        val kind = data["kind"] ?: ""
        // Order matters: a message link also contains `requests/`, so messages
        // must be matched before stages or every chat reply would ring on the
        // case channel.
        return when {
            link.contains("/app/banners") -> CHANNEL_ANNOUNCE
            link.contains("messages") || link.contains("support") || link.startsWith("chat:") -> CHANNEL_MESSAGE
            link.contains("invoice") -> CHANNEL_INVOICE
            link.contains("requests/") || kind == "stage" -> CHANNEL_STAGE
            else -> CHANNEL_GENERAL
        }
    }

    /**
     * Channels are created before the first post, and once created their
     * importance cannot be raised by the app. Getting them right at install
     * time is the difference between "buzzed once and then silent" and working
     * notifications.
     */
    /**
     * Channels Android can never un-create on our behalf: anything an older
     * build registered stays visible in the phone's per-app notification
     * settings forever unless we delete it. The v2 generation and its silent
     * twins are the only ones this lineage ever shipped, so retire exactly
     * those — deleting by name keeps us honest if a future id is added here by
     * mistake while this code is stale.
     */
    private val LEGACY_CHANNEL_IDS = listOf(
        "pishkan_requests_v2", "pishkan_messages_v2", "pishkan_invoices_v2",
        "pishkan_stories_v2", "pishkan_general_v2",
        "pishkan_requests_v2_silent", "pishkan_messages_v2_silent", "pishkan_invoices_v2_silent",
        "pishkan_stories_v2_silent", "pishkan_general_v2_silent",
        // v3 carried the old `notice_soft`/`message_soft`/`invoice_soft` sounds;
        // Android never lets a channel's sound change after creation, so the
        // office's own notification sound arrives with the v4 channels.
        "pishkan_requests_v3", "pishkan_messages_v3", "pishkan_invoices_v3",
        "pishkan_stories_v3", "pishkan_general_v3",
    )

    private fun retireLegacyChannels(manager: NotificationManager) {
        for (id in LEGACY_CHANNEL_IDS) {
            try {
                manager.deleteNotificationChannel(id)
            } catch (_: Exception) {
                // Best effort; a missing channel deletes nothing.
            }
        }
    }

    /**
     * Return the channel this notification should post on, creating it once.
     *
     * `""` keeps the category channel (the pre-template behaviour), `"silent"`
     * mutes this category, and a known key selects that bundled sound. Creating a
     * channel is idempotent; an existing one keeps the sound it was born with,
     * which is why the id encodes the sound.
     */
    fun soundChannel(context: Context, baseChannel: String, sound: String): String {
        val key = sound.trim()
        if (key.isEmpty()) return baseChannel
        val silent = key == "silent"
        if (!silent && !KNOWN_SOUNDS.contains(key)) return baseChannel
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return baseChannel
        val id = if (silent) "${baseChannel}_silent" else "${baseChannel}_snd_$key"
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            id,
            "${channelName(baseChannel)} ${if (silent) "(بی‌صدا)" else "(صدا: $key)"}",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = channelName(baseChannel)
            enableVibration(!silent)
            enableLights(!silent)
            lightColor = ACCENT
            if (silent) {
                setSound(null, null)
            } else {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                setSound(Uri.parse("android.resource://${context.packageName}/raw/$key"), attrs)
            }
        }
        manager.createNotificationChannel(channel)
        return id
    }

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        retireLegacyChannels(manager)
        // One sound for every ping the app can make: the office-approved
        // `notify_warm_rise` raw resource, independent of the system default
        // notification sound the customer may have set.
        val definitions = listOf(
            Triple(CHANNEL_STAGE, "تغییرات پرونده‌ها", "notify_warm_rise"),
            Triple(CHANNEL_MESSAGE, "پیام‌ها", "notify_warm_rise"),
            Triple(CHANNEL_INVOICE, "فاکتورها", "notify_warm_rise"),
            Triple(CHANNEL_ANNOUNCE, "اطلاعیه‌ها و بنرها", "notify_warm_rise"),
            Triple(CHANNEL_GENERAL, "اطلاع‌رسانی سامانه", "notify_warm_rise"),
        )
        for ((id, name, sound) in definitions) {
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            val soundUri = Uri.parse("android.resource://${context.packageName}/raw/$sound")
            val channel = NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH).apply {
                description = name
                enableVibration(true)
                enableLights(true)
                lightColor = ACCENT
                setSound(soundUri, attrs)
            }
            manager.createNotificationChannel(channel)
        }
    }

    /**
     * Posts the notification and returns the notice it stands for, or `""` when
     * nothing reached the tray.
     *
     * The return value is not decoration: the caller hands it to Dart, which
     * reports it to the delivery ledger. An ack taken for a notice the system
     * dropped would stop the retries for something nobody ever saw, so the
     * answer here has to be exactly "did the OS accept this".
     */
    fun show(
        context: Context,
        data: Map<String, String>,
        largeIcon: Bitmap? = null,
    ): String {
        ensureChannels(context)
        val title = data["title"].orEmpty().ifBlank { "تک پیشخوان" }
        val body = data["body"].orEmpty()
        val link = data["link"].orEmpty()
        val notificationId = data["notificationId"].orEmpty()
        // The server sends `progress` already scaled to 0..100, because
        // NotificationCompat.setProgress(max, value) takes an integer
        // percentage. Reading it back as a 0..1 fraction here would show "٪۶۰"
        // as "٪0.6" and draw an empty bar. Clamped because a malformed value
        // from a proxy must not throw inside the notification path.
        val progress = data["progress"]?.toDoubleOrNull()?.let { value ->
            if (value.isNaN()) null else value.roundToInt().coerceIn(0, 100)
        }
        val stageLabel = data["stageLabel"].orEmpty()
        val baseChannel = channelFor(data)
        // The office's per-category sound choice, applied on top of the category
        // channel. Android fixes a channel's sound at creation, so the choice is
        // realised as a channel per (category, sound) — an unknown or absent key
        // simply keeps the category channel's own sound.
        val channelId = soundChannel(context, baseChannel, data["sound"].orEmpty())

        val intent = Intent(context, MainActivityClass.get()).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra("pishkan.push.link", link)
            putExtra("pishkan.push.notificationId", notificationId)
            // A cold start must not reuse the previous intent's extras.
            action = "ir.takpishkhan.app.PUSH_${System.currentTimeMillis()}"
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        // One request code per tag: two notifications must open two different
        // cases, and PendingIntent identity is what decides that.
        // Derived from the tag, NOT from notificationId: `notify(tag, id)` uses
        // the id as the second half of the notification's identity, so a value
        // that is 0 (absent) or that changes per message would either replace
        // unrelated notifications or turn "one row per case" into a row per
        // message. The tag already encodes the case, so it is the right key for
        // both.
        val requestCode = (data["tag"] ?: notificationId.ifBlank { title }).hashCode()
        val pending = PendingIntent.getActivity(context, requestCode, intent, flags)

        // Persian numerals, like every number in the app: a notification that
        // reads "٪60" next to "مرحلهٔ ۳ از ۵" looks like a different app wrote it.
        val percent = progress?.let { "${faDigits(it)}٪" }.orEmpty()
        val bigText = if (progress != null && stageLabel.isNotBlank()) {
            buildString {
                if (body.isNotBlank()) append(body).append('\n')
                append("مرحلهٔ فعلی: ").append(stageLabel)
                if (percent.isNotEmpty()) append(" (").append(percent).append(')')
            }
        } else body

        // The monochrome silhouette of the launcher mark; Android tints it.
        // Referenced through R (compile-time checked) because a small icon that
        // resolves to 0 makes NotificationManager silently drop the whole
        // notification — no exception, and the customer simply never gets told.
        val smallIcon = R.drawable.ic_stat_pishkan

        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(smallIcon)
            .setContentTitle(title)
            .setContentText(body.ifBlank { stageLabel })
            .setStyle(NotificationCompat.BigTextStyle().bigText(bigText))
            .setAutoCancel(true)
            .setContentIntent(pending)
            .setColor(ACCENT)
            .setColorized(false)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setWhen(System.currentTimeMillis())
            .setShowWhen(true)

        // A determinate bar on a case update is the detail that makes it read
        // as "my case is 60% done" at a glance instead of another text row.
        if (progress != null) {
            builder.setProgress(100, progress, false)
            builder.setSubText("مرحله: $stageLabel")
        }
        // The customer recognises the app by its icon, not by whatever a
        // generic glyph happens to sit in the small-icon slot — so the large
        // icon always resolves to the app mark unless a message-specific image
        // was fetched. Compile-time R so a renamed drawable breaks the build,
        // not the customer's shade.
        val effectiveLarge = largeIcon
            ?: BitmapFactory.decodeResource(context.resources, R.drawable.ic_notif_large)
        effectiveLarge?.let { builder.setLargeIcon(it) }

        val tag = data["tag"]
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) {
            // The app's tray is switched off at the OS level (the user's app
            // setting, or POST_NOTIFICATIONS revoked on Android 13+). `notify`
            // would drop this silently and return normally, which is precisely
            // the case that must not be reported as delivered.
            return ""
        }
        return try {
            manager.notify(tag, requestCode, builder.build())
            notificationId
        } catch (_: SecurityException) {
            // POST_NOTIFICATIONS revoked between checks: nothing to do, and
            // crashing the receiver would lose the message entirely.
            ""
        }
    }

    /**
     * Fetch a picture for the notification's large icon.
     *
     * Slower than using a bundled asset, so it is only attempted for messages
     * that carry an image URL, and only with a short timeout: a notification
     * that arrives three seconds late is worse than one without a picture.
     */
    fun fetchLargeIcon(url: String?, context: Context? = null): Bitmap? {
        if (url.isNullOrBlank() || !url.startsWith("http")) return null
        return try {
            val connection = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 2500
                readTimeout = 2500
                instanceFollowRedirects = true
                context?.let { ctx -> OfficeGate.cookieHeader(ctx)?.let { setRequestProperty("Cookie", it) } }
            }
            connection.inputStream.use { BitmapFactory.decodeStream(it) }
        } catch (_: Exception) {
            null
        }
    }
}

/**
 * Indirection so PushRenderer does not need a compile-time reference to the
 * activity, which keeps it usable from a unit test and from the receiver.
 */
object MainActivityClass {
    private var holder: Class<*>? = null
    fun set(clazz: Class<*>) { holder = clazz }
    fun get(): Class<*> = holder ?: Class.forName("ir.takpishkhan.app.MainActivity")
}

/**
 * Delivers the tap into Dart once the engine is up.
 *
 * A cold start has no Flutter engine yet, so the link is stashed in a static and
 * drained by the plugin when Dart registers its handler; a warm start gets it
 * immediately.
 */
object PushBridge {
    @Volatile private var pendingLink: String? = null
    @Volatile private var channel: MethodChannel? = null
    @Volatile private var engine: FlutterEngine? = null
    /**
     * The engine that has a UI attached, as opposed to the headless one the
     * service starts to upload a token.
     *
     * Without this distinction a tap could be delivered to a headless isolate:
     * the process is alive (so the tap does not cold-start anything), the link
     * is invoked on the channel, and no Dart code is listening for navigation —
     * the tap is swallowed and the customer sees the app not reacting. A
     * pending link is therefore only drained by the UI engine.
     */
    @Volatile private var uiEngine: FlutterEngine? = null

    fun attach(engine: FlutterEngine, context: Context? = null) {
        this.engine = engine
        channel = MethodChannel(engine.dartExecutor.binaryMessenger, "ir.takpishkhan.app/push").apply {
            setMethodCallHandler { call, result ->
                when (call.method) {
                    // Sent only by the UI isolate, once its method handler is
                    // installed. That is the exact moment this engine can act on
                    // a tap; the headless entrypoint never sends it, so a link
                    // is never handed to an isolate that cannot navigate.
                    "ready" -> {
                        uiEngine = engine
                        result.success(null)
                    }
                    "takeInitialLink" -> result.success(takeInitialLink())
                    // Fetched on sign-in so the first registration does not have
                    // to wait for the next token rotation.
                    "getToken" -> {
                        when {
                            context == null -> result.error(
                                "PUSH_CONTEXT_UNAVAILABLE",
                                "سرویس اعلان آماده نیست؛ برنامه را ببندید و دوباره باز کنید.",
                                null,
                            )
                            !FirebaseBootstrap.isConfigured(context) -> result.error(
                                "FIREBASE_NOT_CONFIGURED",
                                FirebaseBootstrap.failureMessage(),
                                null,
                            )
                            !playServicesReady(context) -> result.error(
                                "PLAY_SERVICES_UNAVAILABLE",
                                "سرویس اعلان گوگل (Google Play services) روی این گوشی نصب یا فعال نیست؛ اعلان‌ها با کمی تأخیر داخل برنامه می‌رسند.",
                                playServicesStatus(context),
                            )
                            else -> {
                                // A failed or silent fetch must reach the customer as
                                // a sentence, not as a mystery: the Dart side stores
                                // the message in pishkan.push.lastError and the
                                // «اعلان‌ها» screen shows it. The 20s watchdog exists
                                // because a Play Services call that never answers
                                // would otherwise strand the Dart future forever and
                                // registration would silently never run.
                                val replied = java.util.concurrent.atomic.AtomicBoolean(false)
                                val handler = android.os.Handler(android.os.Looper.getMainLooper())
                                val watchdog = Runnable {
                                    if (replied.compareAndSet(false, true)) {
                                        result.error("TOKEN_TIMEOUT", "دریافت توکن فایربیس بیش از حد طول کشید؛ دسترسی Google Play services به اینترنت/VPN را بررسی کنید.", null)
                                    }
                                }
                                handler.postDelayed(watchdog, 20_000)
                                try {
                                    com.google.firebase.messaging.FirebaseMessaging.getInstance().token
                                        .addOnCompleteListener { task ->
                                            handler.removeCallbacks(watchdog)
                                            if (!replied.compareAndSet(false, true)) return@addOnCompleteListener
                                            if (task.isSuccessful) {
                                                val token = task.result
                                                if (token.isNullOrBlank()) {
                                                    result.error(
                                                        "TOKEN_EMPTY",
                                                        "Google Play services توکن اعلان برنگرداند؛ دسترسی خود سرویس به اینترنت/VPN را بررسی کنید.",
                                                        null,
                                                    )
                                                } else {
                                                    result.success(token)
                                                }
                                            } else {
                                                // Never the exception's own message:
                                                // it reads «java.util.concurrent.
                                                // ExecutionException: ... SERVICE_
                                                // NOT_INTERNAL» and that is what the
                                                // customer saw in place of a reason.
                                                // The code alone goes to `details` —
                                                // it is greppable in logcat, and the
                                                // person gets a sentence.
                                                val error = task.exception
                                                result.error(
                                                    "TOKEN_FAILED",
                                                    tokenFailureMessage(error),
                                                    tokenFailureCode(error),
                                                )
                                            }
                                        }
                                } catch (e: Exception) {
                                    handler.removeCallbacks(watchdog)
                                    if (replied.compareAndSet(false, true)) {
                                        result.error(
                                            "NOT_INITIALISED",
                                            "سرویس اعلان گوگل روی این گوشی آماده نیست؛ اعلان‌ها با کمی تأخیر داخل برنامه می‌رسند.",
                                            e.javaClass.simpleName,
                                        )
                                    }
                                }
                            }
                        }
                    }
                    // The second network's token. Answers immediately with what is
                    // known (the SDK registers in the background); '' means "not
                    // yet", and Dart then registers the feed identity so the
                    // phone is never invisible while that is pending.
                    "getPushyToken" -> {
                        val known = PushyBridge.deviceToken
                            ?: context?.let { PushyBridge.storedToken(it) }
                        result.success(known ?: "")
                    }
                    else -> result.notImplemented()
                }
            }
        }
    }

    /**
     * Is Google Play services present and usable on this phone?
     *
     * `isGooglePlayServicesAvailable` returns ConnectionResult.SUCCESS (0) when
     * everything is in place, and a non-zero status otherwise (missing, outdated,
     * disabled, updating). It is called by reflection on purpose: the class lives
     * in play-services-base, which arrives transitively. A hard import would turn
     * a dependency reshuffle into a build failure of the whole app for a
     * diagnostic, and "the class is not even on the classpath" is itself a
     * perfectly good answer to "is Play services available here".
     */
    private fun playServicesStatus(context: Context): Int = try {
        val clazz = Class.forName("com.google.android.gms.common.GoogleApiAvailability")
        val instance = clazz.getMethod("getInstance").invoke(null)
        (clazz.getMethod("isGooglePlayServicesAvailable", Context::class.java)
            .invoke(instance, context) as? Int) ?: -1
    } catch (_: Throwable) {
        -1
    }

    private fun playServicesReady(context: Context): Boolean = playServicesStatus(context) == 0

    /**
     * The reason a token fetch failed, in Persian, with nothing internal in it.
     *
     * The interesting split is not "which exception" but "what can the person
     * do": SERVICE_NOT_AVAILABLE / SERVICE_NOT_INTERNAL mean Google is not
     * reachable from this phone right now (filtered network, VPN, stale Play
     * services) — the app still gets its notices from the feed, a few minutes
     * later. Everything else is a build/credential problem, which the person
     * cannot fix and should not be asked to debug.
     */
    private fun tokenFailureMessage(error: Throwable?): String {
        val text = (error?.message ?: "") + " " + (error?.cause?.message ?: "")
        val upper = text.uppercase()
        return when {
            upper.contains("SERVICE_NOT_AVAILABLE") || upper.contains("SERVICE_NOT_INTERNAL") ||
                upper.contains("TIMEOUT") || upper.contains("NETWORK") ->
                "سرویس اعلان گوگل (Firebase) از این گوشی یا شبکه در دسترس نیست؛ اعلان‌ها با کمی تأخیر داخل برنامه می‌رسند. برای اعلان فوری، VPN یا Google Play services را بررسی کنید."
            upper.contains("SENDER_ID_MISMATCH") || upper.contains("PROJECT") ->
                "تنظیمات فرستندهٔ اعلان با حساب Firebase این سامانه نمی‌خواند؛ نسخهٔ رسمی تازه را نصب کنید."
            upper.contains("API_KEY") || upper.contains("UNAUTHORIZED") || upper.contains("PERMISSION") ->
                "کلید Firebase این نسخه پذیرفته نشد؛ نسخهٔ رسمی تازه را نصب کنید."
            else ->
                "دریافت توکن اعلان از گوگل ناموفق شد؛ اتصال اینترنت/VPN گوشی و Google Play services را بررسی کنید. اعلان‌ها تا آن زمان با کمی تأخیر داخل برنامه می‌رسند."
        }
    }

    /** A fixed, safe code for logcat — never the provider's free text. */
    private fun tokenFailureCode(error: Throwable?): String {
        val upper = ((error?.message ?: "") + " " + (error?.cause?.message ?: "")).uppercase()
        return when {
            upper.contains("SERVICE_NOT_AVAILABLE") -> "SERVICE_NOT_AVAILABLE"
            upper.contains("SERVICE_NOT_INTERNAL") -> "SERVICE_NOT_INTERNAL"
            upper.contains("SENDER_ID_MISMATCH") -> "SENDER_ID_MISMATCH"
            upper.contains("API_KEY") -> "API_KEY_INVALID"
            upper.contains("UNAUTHORIZED") -> "UNAUTHORIZED"
            upper.contains("TIMEOUT") -> "TIMEOUT"
            else -> "TOKEN_FETCH_FAILED"
        }
    }

    fun deliver(link: String) {
        val target = channel
        // No engine at all, or only a headless one: keep the link for the UI
        // engine that the tap is about to start.
        if (target == null || uiEngine == null) {
            pendingLink = link
            return
        }
        try {
            target.invokeMethod("onPushLink", link)
        } catch (_: Exception) {
            pendingLink = link
        }
    }

    fun takeInitialLink(): String? {
        val link = pendingLink
        pendingLink = null
        return link
    }

    /**
     * Called once from [ir.takpishkhan.app.PishkanApplication] so that a tap which
     * cold-started the app is never handed to an engine that will not survive.
     *
     * Nothing to do beyond clearing the stale engine references: the previous
     * process may have left a channel pointing at a dead isolate, and a link
     * delivered there would be swallowed. Application.onCreate runs before any
     * Activity or Service, so this is the earliest point that can tell them
     * apart. It is intentionally cheap and allocation-free.
     */
    @Synchronized
    fun markProcessStarted() {
        channel = null
        engine = null
        uiEngine = null
    }

    /** Register the FCM token with the server using Dart's own HTTP stack. */
    fun currentEngine(): FlutterEngine? = engine
}

/**
 * A tiny headless engine for the case where a data message wakes the app while
 * it is closed and no engine exists.
 *
 * Flutter's `FlutterEngine` can run a Dart entrypoint without an Activity. The
 * entrypoint only registers the token and exits, so this costs a fraction of a
 * second and never shows UI.
 */
object HeadlessPush {
    @Volatile private var started = false

    @Synchronized
    fun ensureRunning(context: Context) {
        if (started || PushBridge.currentEngine() != null) return
        started = true
        try {
            val loader = FlutterInjector.instance().flutterLoader()
            loader.startInitialization(context)
            loader.ensureInitializationComplete(context, null)
            val engine = FlutterEngine(context)
            val entry = DartExecutor.DartEntrypoint(
                loader.findAppBundlePath(),
                "pushBackgroundMain",
            )
            engine.dartExecutor.executeDartEntrypoint(entry)
            PushBridge.attach(engine)
        } catch (_: Exception) {
            started = false
        }
    }
}
