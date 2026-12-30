package ir.takpishkhan.app.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Receives a push from the Pushy network.
 *
 * Pushy invokes this receiver for every push, whether the app is in the
 * foreground, in the background or not running at all — the SDK starts the
 * process itself. The payload is data-only, exactly like the FCM path, and is
 * carried in the Intent's extras (String extras, because our server sends only
 * strings; anything else is stringified rather than dropped).
 *
 * The notification itself is drawn by [PushRenderer], so a notice arriving
 * through Pushy looks identical to one arriving through Firebase: same channel
 * per category, same sound, same deep link, same progress bar.
 */
class PushyReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val extras = intent.extras ?: return
        val data = buildMap {
            for (key in extras.keySet()) {
                // Only the values we render; `Bundle` also carries the SDK's own
                // bookkeeping keys (`_pushy`), which must not reach the renderer.
                if (key.startsWith("_pushy")) continue
                val value = extras.get(key) ?: continue
                put(key, if (value is String) value else value.toString())
            }
        }
        if (data["title"].isNullOrBlank() && data["body"].isNullOrBlank()) return

        try {
            val icon = PushRenderer.fetchLargeIcon(data["image"], context)
            val shown = PushRenderer.show(context, data, largeIcon = icon)
            // Report what was actually posted, so the server can tell «reached the
            // phone» from «the SDK accepted it». '' means the tray refused us and
            // the notice must stay unconfirmed.
            HeadlessPush.ensureRunning(context)
            PushBridge.currentEngine()?.let { engine ->
                try {
                    io.flutter.plugin.common.MethodChannel(engine.dartExecutor.binaryMessenger, "ir.takpishkhan.app/push")
                        .invokeMethod("synchronisePushy", shown)
                } catch (_: Exception) {
                    // Best effort: the app reconciles the feed when it opens.
                }
            }
        } catch (error: Exception) {
            // Never crash Pushy's delivery path: a rendering failure must not take
            // the app down, and the notice stays unconfirmed either way.
            Log.w("PushyReceiver", "render failed: ${error.javaClass.simpleName}")
        }
    }
}
