// UnifiedPush for the phone app (issue 177): picks the distributor installed on the phone (ntfy, for example),
// registers, and hands the endpoint and messages to the web layer. The official connector library does the work.
package com.smartyprompts.app

import android.Manifest
import android.content.Context
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.unifiedpush.android.connector.UnifiedPush

@CapacitorPlugin(
    name = "UnifiedPush",
    permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
class UnifiedPushPlugin : Plugin() {
    override fun load() {
        current = this
    }

    override fun handleOnDestroy() {
        if (current === this) current = null
    }

    /** Asks for the notification permission (Android 13+), then registers with a distributor. */
    @PluginMethod
    fun register(call: PluginCall) {
        if (android.os.Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterPermission")
        } else {
            linkAndRegister(call)
        }
    }

    @PermissionCallback
    private fun afterPermission(call: PluginCall) {
        // Without it notifications don't show, but the endpoint still works: register anyway.
        linkAndRegister(call)
    }

    private fun linkAndRegister(call: PluginCall) {
        val activity = activity
        if (activity == null) {
            call.reject("The app isn't in front.")
            return
        }
        UnifiedPush.tryUseCurrentOrDefaultDistributor(activity) { found ->
            if (found) UnifiedPush.register(activity)
            val result = JSObject()
            result.put("distributor", found)
            call.resolve(result)
        }
    }

    /** The last endpoint the distributor gave, if any. */
    @PluginMethod
    fun endpoint(call: PluginCall) {
        val result = JSObject()
        result.put("url", savedEndpoint(context))
        call.resolve(result)
    }

    @PluginMethod
    fun unregister(call: PluginCall) {
        UnifiedPush.unregister(context)
        saveEndpoint(context, null)
        call.resolve()
    }

    fun emit(event: String, data: JSObject) = notifyListeners(event, data, true)

    companion object {
        private const val PREFS = "smartyprompts.push"
        private const val KEY_ENDPOINT = "endpoint"

        /** The plugin while the app is running, for the receiver to tell. */
        @Volatile
        var current: UnifiedPushPlugin? = null

        fun savedEndpoint(context: Context): String? =
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_ENDPOINT, null)

        fun saveEndpoint(context: Context, url: String?) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().apply {
                if (url == null) remove(KEY_ENDPOINT) else putString(KEY_ENDPOINT, url)
                apply()
            }
        }
    }
}
