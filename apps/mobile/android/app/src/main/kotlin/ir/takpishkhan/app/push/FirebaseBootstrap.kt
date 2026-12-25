package ir.takpishkhan.app.push

import android.content.Context
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions

/**
 * Initialises Firebase from string resources instead of `google-services.json`.
 *
 * The normal Google Services Gradle plugin fails builds where that JSON is
 * absent. This project also supports builds without push credentials, so the
 * small client configuration is loaded from resources and can be overridden
 * at build time. A service-account private key is never shipped in the app;
 * sending is server-side only.
 *
 * A failed Firebase initialisation is deliberately NOT cached as final. The
 * customer can retry from the notifications screen after restoring Google
 * Play services/network access; the previous implementation latched the first
 * failure for the entire process and every retry returned a null token without
 * trying to initialise Firebase again.
 */
object FirebaseBootstrap {
    @Volatile private var initialised = false
    @Volatile private var configured = false
    @Volatile private var lastFailure: String? = null

    fun isConfigured(context: Context): Boolean {
        ensure(context)
        return configured
    }

    /** A safe, customer-facing reason; never includes any Firebase key value. */
    fun failureMessage(): String = lastFailure
        ?: "Firebase آماده نیست؛ اتصال Google Play services به اینترنت را بررسی و دوباره تلاش کنید."

    @Synchronized
    fun ensure(context: Context) {
        if (configured || initialised) return

        val appContext = context.applicationContext
        val defaultApp = try {
            FirebaseApp.getInstance()
        } catch (_: IllegalStateException) {
            null
        }
        if (defaultApp != null) {
            configured = true
            initialised = true
            lastFailure = null
            return
        }

        val res = appContext.resources
        val pkg = appContext.packageName
        fun text(name: String): String {
            val id = res.getIdentifier(name, "string", pkg)
            return if (id == 0) "" else res.getString(id).trim()
        }

        val projectId = text("firebase_project_id")
        val appId = text("firebase_application_id")
        val apiKey = text("firebase_api_key")
        val senderId = text("firebase_sender_id")
        val missing = buildList {
            if (projectId.isBlank()) add("project id")
            if (appId.isBlank()) add("app id")
            if (apiKey.isBlank()) add("API key")
            if (senderId.isBlank()) add("sender id")
        }
        if (missing.isNotEmpty()) {
            configured = false
            // Missing build-time resources cannot be fixed during this process;
            // remember the state, but surface it instead of pretending that
            // Google Play services merely needs an update.
            initialised = true
            lastFailure = "تنظیمات Firebase در این نسخه کامل نیست؛ نسخهٔ رسمی تازه را نصب کنید."
            return
        }

        try {
            val options = FirebaseOptions.Builder()
                .setProjectId(projectId)
                .setApplicationId(appId)
                .setApiKey(apiKey)
                .setGcmSenderId(senderId)
                .build()
            val app = FirebaseApp.initializeApp(appContext, options)
            if (app == null) {
                configured = false
                // Do not latch a failed attempt. A later explicit retry can
                // initialise the default app after the Android process settles.
                initialised = false
                lastFailure = "راه‌اندازی Firebase انجام نشد؛ Google Play services و اینترنت/VPN را بررسی کنید."
                Log.w("FirebaseBootstrap", "Firebase initializeApp returned null")
            } else {
                configured = true
                initialised = true
                lastFailure = null
            }
        } catch (error: Exception) {
            configured = false
            // Keep this retryable: the «ثبت دوباره» action calls ensure again.
            initialised = false
            lastFailure = "راه‌اندازی Firebase با خطای ${error.javaClass.simpleName} ناموفق شد؛ اتصال Google Play services به اینترنت را بررسی کنید."
            // Do not print Firebase options or key material in logcat.
            Log.w("FirebaseBootstrap", "Firebase initialization failed (${error.javaClass.simpleName})")
        }
    }
}
