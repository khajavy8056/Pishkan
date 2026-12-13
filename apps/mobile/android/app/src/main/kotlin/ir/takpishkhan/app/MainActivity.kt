package ir.takpishkhan.app

import android.content.Intent
import android.media.AudioAttributes
import android.media.SoundPool
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import ir.takpishkhan.app.push.ExpertsOnline
import ir.takpishkhan.app.push.FirebaseBootstrap
import ir.takpishkhan.app.push.MainActivityClass
import ir.takpishkhan.app.push.PushBridge
import ir.takpishkhan.app.push.PushRenderer

// FragmentActivity host so biometric prompts (local_auth) can attach.
class MainActivity : FlutterFragmentActivity() {
    private var sounds: SoundPool? = null
    private val soundIds = mutableMapOf<String, Int>()

    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        MainActivityClass.set(MainActivity::class.java)
        // Firebase from string resources, not google-services.json; a blank
        // config simply leaves push disabled and polling takes over.
        FirebaseBootstrap.ensure(this)
        PushRenderer.ensureChannels(this)
        // The «کارشناسان آنلاین» notice. onCreate is the one moment we know
        // the customer is in the app, which is what Android 12+ asks of a
        // foreground-service start; if they swiped it away, nothing starts.
        ExpertsOnline.startIfAllowed(this)
        // A notification tap that cold-started the app arrives as an Intent.
        handlePushIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handlePushIntent(intent)
    }

    /**
     * Carry the deep link from a tapped notification into Dart.
     *
     * The link is stashed rather than sent straight away: on a cold start the
     * Flutter engine is not running yet, and invoking a method on a missing
     * channel throws away the very tap the customer made.
     */
    private fun handlePushIntent(intent: Intent?) {
        val link = intent?.getStringExtra("pishkan.push.link").orEmpty()
        if (link.isNotEmpty()) {
            PushBridge.deliver(link)
            // Do not let a stale link survive a configuration change.
            intent?.removeExtra("pishkan.push.link")
        }
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        PushBridge.attach(flutterEngine, this)
        // «کارشناسان آنلاین»: the one switch the customer sees for the
        // persistent notice — enable clears the swiped-away flag and starts
        // the service; disable stops it and remembers the choice forever.
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "ir.takpishkhan.app/experts")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "status" -> result.success(ExpertsOnline.status(this))
                    "setEnabled" -> {
                        val enabled = call.argument<Boolean>("enabled") ?: true
                        result.success(ExpertsOnline.setEnabled(this, enabled))
                    }
                    // The session hand-off for the native socket. Called on
                    // every app start and after sign-in; sign-out clears it.
                    "setSession" -> {
                        val serverUrl = call.argument<String>("serverUrl").orEmpty()
                        val token = call.argument<String>("token").orEmpty()
                        if (serverUrl.isNotEmpty() && token.isNotEmpty()) {
                            ExpertsOnline.setSession(this, serverUrl, token)
                        }
                        result.success(null)
                    }
                    "clearSession" -> {
                        ExpertsOnline.clearSession(this)
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            }
        sounds = SoundPool.Builder().setMaxStreams(3).setAudioAttributes(
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
        ).build().also {
            // One stream per semantic event; the Dart side names the kind.
            soundIds["success"] = it.load(this, R.raw.action_success, 1)
            soundIds["error"] = it.load(this, R.raw.action_error, 1)
            soundIds["tap"] = it.load(this, R.raw.ui_tap, 1)
            soundIds["notice"] = it.load(this, R.raw.notice_soft, 1)
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "ir.takpishkhan.app/sounds")
            .setMethodCallHandler { call, result ->
                if (call.method == "play") {
                    val kind = call.argument<String>("kind") ?: ""
                    // Taps stay quieter than confirmations; one stream at a time
                    // so rapid tapping cannot stack into noise.
                    val volume = if (kind == "tap") 0.28f else 0.55f
                    soundIds[kind]?.let { sounds?.play(it, volume, volume, 1, 0, 1f) }
                    result.success(null)
                } else result.notImplemented()
            }
    }

    override fun onDestroy() {
        sounds?.release()
        sounds = null
        super.onDestroy()
    }
}
