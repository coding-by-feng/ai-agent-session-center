// PinnedDownload.kt — the file view's Download button on a Mac's pinned https origin (Nov 28 2026). DownloadManager
// trusts only the system's CAs, so it can't fetch from the Mac's self-signed listener; the app fetches the file itself
// over PinnedHttp (the certificate must match the origin's pin) with the page's cookie, and writes it to Downloads
// through MediaStore (API 29+, no storage permission). MainActivity calls this only after DownloadRules accepted the
// URL. Never logs the URL, the cookie or the file.
package work.aasc.mobile

import android.app.Activity
import android.content.ContentValues
import android.net.Uri
import android.provider.MediaStore
import android.widget.Toast
import java.net.URL

internal object PinnedDownload {
    private const val CONNECT_MS = 15_000
    private const val READ_MS = 30_000

    fun start(activity: Activity, url: String, pin: String, cookie: String?, userAgent: String?, mimeType: String?, name: String) {
        val app = activity.applicationContext
        Thread {
            var item: Uri? = null
            val ok = try {
                val conn = PinnedHttp.open(URL(url), pin, CONNECT_MS, READ_MS)
                try {
                    if (cookie != null) conn.setRequestProperty("Cookie", cookie)
                    if (userAgent != null) conn.setRequestProperty("User-Agent", userAgent)
                    if (conn.responseCode != 200) throw java.io.IOException("Status ${conn.responseCode}")
                    val type = mimeType?.takeIf { it.isNotEmpty() } ?: conn.contentType?.substringBefore(';')?.trim()
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, name)
                        if (!type.isNullOrEmpty()) put(MediaStore.Downloads.MIME_TYPE, type)
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val resolver = app.contentResolver
                    item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: throw java.io.IOException("No Downloads entry")
                    resolver.openOutputStream(item!!)?.use { out -> conn.inputStream.use { it.copyTo(out) } }
                        ?: throw java.io.IOException("No output")
                    resolver.update(item!!, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
                    true
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                item?.let { runCatching { app.contentResolver.delete(it, null, null) } }
                false
            }
            activity.runOnUiThread {
                val text = if (ok) "Saved $name to Downloads" else "Couldn't save $name"
                Toast.makeText(app, text, Toast.LENGTH_LONG).show()
            }
        }.start()
    }
}
