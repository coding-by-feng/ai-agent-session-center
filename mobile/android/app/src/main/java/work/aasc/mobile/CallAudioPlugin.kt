// CallAudioPlugin.kt — background calls (Dec 15 2026), the Android twin of CallAudioPlugin.swift. It runs
// CallService, the microphone foreground service that keeps a live call's mic going with the app in the background or
// the phone locked (Capacitor keeps the WebView itself running: KeepRunning is on by default).
//   start()          → { started }  the service was asked to start (the shell calls it once the mic is open)
//   stop()           stop it
//   event `end`      the notification's End: the shell hangs up
// No `interruption` event here: the WebView asks for audio focus itself when AASC speaks, so a focus listener of our
// own would read AASC's voice as an interruption. A phone call silences the mic meanwhile, and the call goes on after.
// Only the shell page may call this (ShellOnly.kt).
package work.aasc.mobile

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "CallAudio")
class CallAudioPlugin : Plugin() {
    companion object {
        /** The loaded plugin, for CallService's End. Main thread only. */
        @JvmField
        @Volatile
        var active: CallAudioPlugin? = null
    }

    override fun load() {
        active = this
    }

    @PluginMethod
    fun start(call: PluginCall) = fromShellOnly(call) {
        call.resolve(JSObject().put("started", CallService.start(context)))
    }

    @PluginMethod
    fun stop(call: PluginCall) = fromShellOnly(call) {
        CallService.stop(context)
        call.resolve()
    }

    /** The notification's End (CallService). */
    fun endRequested() {
        bridge.executeOnMainThread { notifyListeners("end", JSObject()) }
    }

    override fun handleOnDestroy() {
        // The app is going away: no call survives it, so neither does the service.
        CallService.stop(context)
        if (active === this) active = null
    }
}
