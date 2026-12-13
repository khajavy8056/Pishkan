package ir.takpishkhan.app.push

import android.content.Context

/**
 * The office handset's maintenance bypass, as the nginx gate understands it.
 *
 * Flutter's shared_preferences writes to the same file family every Dart pref
 * uses, with a `flutter.` prefix. The bypass code the office types on the
 * holding page is stored there by the Dart side under
 * `pishkan.pref.maintenanceBypass`; this reader lets the native delivery
 * paths (SSE stream, delivery ack, large icon) carry the same cookie, so the
 * office phone is treated exactly like the office browser during an armed
 * gate — never more, never less. Customers never hold this value.
 */
object OfficeGate {
    private const val FILE = "FlutterSharedPreferences"
    private const val BYPASS = "flutter.pishkan.pref.maintenanceBypass"

    fun bypassCode(context: Context): String? =
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
            .getString(BYPASS, null)
            ?.takeIf { it.isNotBlank() }

    fun cookieHeader(context: Context): String? =
        bypassCode(context)?.let { "pishkan_maintenance_bypass=$it" }
}
