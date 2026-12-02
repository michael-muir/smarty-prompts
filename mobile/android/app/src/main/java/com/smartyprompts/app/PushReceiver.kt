// Messages from the UnifiedPush distributor (issue 177). The gateway's payload has ids only, so the notification says
// what happened ("A bot needs your approval"); tapping it opens that chat at that entry, and the app fetches it then.
package com.smartyprompts.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.getcapacitor.JSObject
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

class PushReceiver : PushService() {
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        UnifiedPushPlugin.saveEndpoint(this, endpoint.url)
        UnifiedPushPlugin.current?.emit("endpoint", JSObject().put("url", endpoint.url))
    }

    override fun onMessage(message: PushMessage, instance: String) {
        val text = String(message.content, Charsets.UTF_8)
        UnifiedPushPlugin.current?.emit("message", JSObject().put("content", text))
        val payload = try {
            JSONObject(text)
        } catch (e: Exception) {
            android.util.Log.w("SmartyPrompts", "A push message that isn't JSON was ignored", e)
            return
        }
        show(payload)
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) {
        android.util.Log.w("SmartyPrompts", "Push registration failed: $reason")
    }

    override fun onUnregistered(instance: String) {
        UnifiedPushPlugin.saveEndpoint(this, null)
        UnifiedPushPlugin.current?.emit("unregistered", JSObject())
    }

    private fun show(payload: JSONObject) {
        val botId = payload.optString("botId")
        if (botId.isEmpty() || !Regex("^[\\w.-]{1,200}$").matches(botId)) return
        val entryId = payload.optString("entryId")
        val line = when (payload.optString("event")) {
            "approval" -> "A bot needs your approval"
            "question" -> "A bot has a question for you"
            "routine_result" -> "A routine has finished"
            else -> "A bot has finished"
        }
        val link = Uri.Builder().scheme("smartyprompts").authority("bot").appendPath(botId)
        if (entryId.isNotEmpty()) link.appendQueryParameter("entry", entryId)
        val open = Intent(Intent.ACTION_VIEW, link.build()).setPackage(packageName)
        val tap = PendingIntent.getActivity(
            this,
            (botId + entryId).hashCode(),
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, "Your bots", NotificationManager.IMPORTANCE_HIGH),
            )
        }
        val notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("SmartyPrompts")
            .setContentText(line)
            .setAutoCancel(true)
            .setContentIntent(tap)
            .build()
        try {
            NotificationManagerCompat.from(this).notify((botId + entryId).hashCode(), notification)
        } catch (e: SecurityException) {
            android.util.Log.w("SmartyPrompts", "Notifications aren't allowed for SmartyPrompts", e)
        }
    }

    companion object {
        private const val CHANNEL = "bots"
    }
}
