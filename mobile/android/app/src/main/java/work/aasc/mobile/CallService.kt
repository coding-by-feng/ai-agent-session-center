// CallService.kt — background calls (Dec 15 2026). A voice call runs in the shell's WebView (WebRTC), and Android
// cuts an app's microphone once it leaves the screen unless a foreground service of type `microphone` runs. This is
// that service: started by CallAudioPlugin once the call's mic is open (Android only allows it while the app is in
// front), stopped when the call ends. Its notification is the ongoing call: "On a call" with a running clock, a tap
// returns to the app, and End ends the call (the shell hangs up and tells the Mac).
//
// POST_NOTIFICATIONS stays out of the manifest until push is wired (lint.xml): on Android 13+ the notification is then
// listed only in the system's active-apps list, but the service, and with it the call, runs either way.
package work.aasc.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

class CallService : Service() {
    companion object {
        const val ACTION_END = "work.aasc.mobile.CALL_END"
        private const val CHANNEL_ID = "aasc-calls"
        private const val NOTIFICATION_ID = 4107

        /** Start the service for a live call. False when Android refused (the app was no longer in front). */
        fun start(context: Context): Boolean = try {
            context.startForegroundService(Intent(context, CallService::class.java))
            true
        } catch (e: Exception) {
            false
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, CallService::class.java))
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_END) {
            // The shell hangs up and stops this service; nothing more if the app is gone.
            CallAudioPlugin.active?.endRequested() ?: stopSelf()
            return START_NOT_STICKY
        }
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), foregroundType())
        } catch (e: Exception) {
            // Refused (no microphone permission, or the app left the screen first): no background call this time.
            stopSelf()
        }
        // A call can't be picked up again after the process dies: never restart on its own.
        return START_NOT_STICKY
    }

    private fun foregroundType(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0

    private fun notification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Calls to AASC", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Shown while a voice call to AASC goes on in the background"
                    setShowBadge(false)
                },
            )
        }
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val end = PendingIntent.getService(
            this, 1,
            Intent(this, CallService::class.java).setAction(ACTION_END),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_phone_call)
            .setContentTitle("On a call to AASC")
            .setContentText("Tap to return")
            .setOngoing(true)
            .setUsesChronometer(true)
            .setWhen(System.currentTimeMillis())
            .setShowWhen(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(open)
            .addAction(0, "End", end)
            .build()
    }
}
