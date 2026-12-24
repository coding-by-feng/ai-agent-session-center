// ComputerViewsPlugin.kt — one kept-loaded page per paired computer (Dec 16 2026), the Android twin of
// ComputerViewsPlugin.swift. Each computer's page lives in its own WebView over the shell's, kept loaded when hidden,
// so a chip on the page's devices switcher brings another computer to the front without a reload.
//   open({ id, url })     load `url` in computer `id`'s view (made when needed) and bring it to the front
//   preload({ id, url })  load it hidden; a view already on that origin is left as it is
//   show({ id })          bring a loaded view to the front → { shown }
//   hideAll()             the shell's own page shows
//   drop({ id })          forget a view
//   event `shell` { url } a view's page went to the app's own page: every view is hidden and the shell takes the URL
// A chip (`?tap=1&open=<id>`) for a loaded view is answered here. Each view stays on its origin (other links open in
// the browser), shares the app's cookies (the shell sets each computer's session cookie first) and the shell WebView's
// user agent. Downloads go through MainActivity's rules for every view; the hold-to-talk mic only for the view in
// front. MainActivity sends Back here first (handleBack), checks the lock here on resume (checkLock), and hides the
// views when it sends the shell WebView to the app's page itself (a share, a notification tap). At most MAX_VIEWS
// views: the one used longest ago is dropped. Shell page only (ShellOnly.kt).
package work.aasc.mobile

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.view.View
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "ComputerViews")
class ComputerViewsPlugin : Plugin() {
    companion object {
        /** Views kept at once (each costs the phone about 100–150 MB). */
        const val MAX_VIEWS = 4
        /** Longest computers list `tell` passes on (the shell's list of at most 20 entries is far shorter). */
        const val MAX_TOLD = 16_384
        private val ID = Regex("^[A-Za-z0-9-]{8,64}$")

        /** The loaded plugin, for MainActivity's Back, resume and its own trips to the app's page. Main thread only. */
        @JvmField
        @Volatile
        var active: ComputerViewsPlugin? = null
    }

    private class Entry(val view: WebView, val origin: String)

    private val entries = HashMap<String, Entry>()
    /** Least recently shown first. */
    private val order = ArrayList<String>()
    private var front: String? = null
    /** Dec 19 2026: what a hidden view's page asked of the app's page (a reauth), kept until that view is wanted.
     *  Acting at once hid the view in front for a page nobody was looking at. */
    private val parked = HashMap<String, String>()

    override fun load() {
        active = this
    }

    @PluginMethod
    fun open(call: PluginCall) = fromShellOnly(call) {
        val (id, url, origin) = target(call) ?: return@fromShellOnly
        val view = view(id, origin, url, reloadIfLoaded = true)
        if (view == null) {
            call.reject("The phone couldn't do that.", "FAILED")
            return@fromShellOnly
        }
        parked.remove(id)
        bringToFront(id, view)
        call.resolve()
    }

    @PluginMethod
    fun preload(call: PluginCall) = fromShellOnly(call) {
        val (id, url, origin) = target(call) ?: return@fromShellOnly
        if (view(id, origin, url, reloadIfLoaded = false) == null) {
            call.reject("The phone couldn't do that.", "FAILED")
            return@fromShellOnly
        }
        call.resolve()
    }

    @PluginMethod
    fun show(call: PluginCall) = fromShellOnly(call) {
        val id = call.getString("id")
        val entry = id?.let { entries[it] }
        if (id == null || entry == null) {
            call.resolve(JSObject().put("shown", false))
            return@fromShellOnly
        }
        bringForward(id, entry.view)
        call.resolve(JSObject().put("shown", true))
    }

    @PluginMethod
    fun hideAll(call: PluginCall) = fromShellOnly(call) {
        hideEvery()
        call.resolve()
    }

    @PluginMethod
    fun drop(call: PluginCall) = fromShellOnly(call) {
        call.getString("id")?.let { dropView(it) }
        call.resolve()
    }

    /**
     * Dec 19 2026: hand a kept page the phone's computers again (names and needs-you counts) as an `aasc-computers`
     * event; the page checks it as it checks the URL's list. Only the shell may ask. Answers whether `id` had a page.
     */
    @PluginMethod
    fun tell(call: PluginCall) = fromShellOnly(call) {
        val entry = call.getString("id")?.let { entries[it] }
        val computers = call.getString("computers")
        if (entry == null || computers == null || computers.length > MAX_TOLD) {
            call.resolve(JSObject().put("told", false))
            return@fromShellOnly
        }
        entry.view.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('aasc-computers',{detail:${JSONObject.quote(computers)}}))", null,
        )
        call.resolve(JSObject().put("told", true))
    }

    // ── Views ────────────────────────────────────────────────────────────────────────────────────────────────────

    /** The call's id, page URL and origin, or null after rejecting it. */
    private fun target(call: PluginCall): Triple<String, String, String>? {
        val id = call.getString("id")
        val raw = call.getString("url")
        val origin = CallLayerRules.pageOrigin(raw)
        if (id == null || !ID.matches(id) || raw == null || origin == null) {
            call.reject("Bad page", "BAD_URL")
            return null
        }
        return Triple(id, raw, origin)
    }

    private fun view(id: String, origin: String, url: String, reloadIfLoaded: Boolean): WebView? {
        val main = bridge.webView ?: return null
        val parent = main.parent as? ViewGroup ?: return null
        entries[id]?.let {
            if (it.origin == origin) {
                if (reloadIfLoaded) it.view.loadUrl(url)
                return it.view
            }
        }
        dropView(id)
        val view = makeView(main, parent)
        entries[id] = Entry(view, origin)
        order.add(id)
        view.loadUrl(url)
        evict(id)
        return view
    }

    private fun shellBackground(): Int {
        val night = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return if (night == Configuration.UI_MODE_NIGHT_YES) Color.parseColor("#0B0E19") else Color.parseColor("#F4F6FA")
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun makeView(main: WebView, parent: ViewGroup): WebView {
        val web = WebView(activity)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            // The shell WebView's user agent: the Mac's UI sees the phone app exactly as there.
            userAgentString = main.settings.userAgentString
            setSupportMultipleWindows(false)  // target=_blank and window.open come through shouldOverrideUrlLoading
        }
        // Dec 19 2026: the shell's own background (styles.css --bg), not white: a page loading in the dark no longer
        // flashes white before its first paint.
        web.setBackgroundColor(shellBackground())
        web.visibility = View.GONE
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return false
                val url = request.url.toString()
                if (ShellRules.originOf(url) == originOf(view)) return false
                leave(url, idOf(view))
                return true
            }

            // A Mac's pinned https origin: its self-signed certificate passes only when it matches the pin (PinStore.kt).
            override fun onReceivedSslError(view: WebView?, handler: android.webkit.SslErrorHandler, error: android.net.http.SslError?) {
                PinSsl.decide(handler, error)
            }

            override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                // The view's renderer died: drop it (a dead WebView can't be used); the chip opens it again.
                val id = idOf(view)
                val wasFront = id != null && id == front
                if (id != null) dropView(id)
                if (wasFront) notifyListeners("shell", JSObject().put("url", bridge.localUrl).put("from", id))
                return true
            }
        }
        // MainActivity's download rules, judged on this view's own page.
        web.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            (activity as? MainActivity)?.downloadFrom(web.url, url, userAgent, contentDisposition, mimeType)
        }
        // Same place and size as the shell's WebView, just above it.
        val lp = (main.layoutParams as? ViewGroup.MarginLayoutParams)?.let { ViewGroup.MarginLayoutParams(it) }
            ?: ViewGroup.MarginLayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        parent.addView(web, parent.indexOfChild(main) + 1, lp)
        return web
    }

    private fun originOf(view: WebView): String? = idOf(view)?.let { entries[it]?.origin }

    private fun idOf(view: WebView): String? = entries.entries.firstOrNull { it.value.view === view }?.key

    private fun bringToFront(id: String, view: WebView) {
        for ((other, entry) in entries) {
            if (other == id) continue
            entry.view.visibility = View.GONE
            DictationBridge.current?.detach(entry.view)
            FullControlBridge.current?.detach(entry.view)
        }
        view.visibility = View.VISIBLE
        view.bringToFront()
        if (front != id) {
            DictationBridge.current?.attach(bridge, view)
            FullControlBridge.current?.attach(bridge, view)
        }
        front = id
        order.remove(id)
        order.add(id)
        // The shell keeps the Mac in use (its last-Mac record) right, also for a chip answered here.
        notifyListeners("front", JSObject().put("id", id))
    }

    /** A view wanted in front: its parked question goes to the shell first (its page can't show until answered). */
    private fun bringForward(id: String, view: WebView) {
        val asked = parked.remove(id)
        if (asked != null) {
            toShell(asked, id)
            return
        }
        bringToFront(id, view)
    }

    private fun toShell(url: String, from: String?) {
        hideEvery()
        notifyListeners("shell", JSObject().put("url", url).put("from", from))
    }

    /** Every view hidden: the shell's page shows. */
    fun hideEvery() {
        for (entry in entries.values) {
            entry.view.visibility = View.GONE
            DictationBridge.current?.detach(entry.view)
            FullControlBridge.current?.detach(entry.view)
        }
        front = null
    }

    private fun dropView(id: String) {
        val entry = entries.remove(id) ?: return
        DictationBridge.current?.detach(entry.view)
        FullControlBridge.current?.detach(entry.view)
        entry.view.stopLoading()
        (entry.view.parent as? ViewGroup)?.removeView(entry.view)
        entry.view.destroy()
        order.remove(id)
        parked.remove(id)
        if (front == id) front = null
    }

    /** Past MAX_VIEWS, the view shown longest ago goes (never the one in front or the one just made). */
    private fun evict(keep: String) {
        while (entries.size > MAX_VIEWS) {
            val oldest = order.firstOrNull { it != keep && it != front } ?: return
            dropView(oldest)
        }
    }

    /** A chip for a loaded computer → that view; the app's page → the shell; the web → a browser. */
    private fun leave(url: String, from: String?) {
        if (ShellRules.isShellPage(url, bridge.localUrl)) {
            val uri = Uri.parse(url)
            val open = if (uri.getQueryParameter("tap") == "1") uri.getQueryParameter("open") else null
            val entry = open?.let { entries[it] }
            if (open != null && entry != null) {
                bringForward(open, entry.view)
                return
            }
            // A hidden page's question waits for its view (Dec 19 2026): nobody is looking at that page.
            if (from != null && from != front && entries[from]?.view?.visibility != View.VISIBLE) {
                parked[from] = url
                return
            }
            toShell(url, from)
            return
        }
        val uri = Uri.parse(url)
        if (uri.scheme != "http" && uri.scheme != "https") return
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (e: Exception) {
            // No browser: nothing to open it with.
        }
    }

    /** MainActivity's Back while a view shows: the page's own back (BackRules), else its history, else away. */
    fun handleBack(): Boolean {
        val id = front ?: return false
        val web = entries[id]?.view ?: return false
        if (web.visibility != View.VISIBLE) return false
        web.evaluateJavascript(BackRules.ASK_PAGE) { result ->
            when (BackRules.answer(result)) {
                BackRules.Answer.HANDLED -> Unit
                BackRules.Answer.LEAVE -> activity.moveTaskToBack(true)
                BackRules.Answer.NONE -> if (web.canGoBack()) web.goBack() else activity.moveTaskToBack(true)
            }
        }
        return true
    }

    /** With the lock on and the relock time passed, the shell (and its lock) shows before any computer's page. */
    fun checkLock(pausedAt: Long, now: Long) {
        val id = front ?: return
        val web = entries[id]?.view ?: return
        if (web.visibility != View.VISIBLE) return
        val settings = activity.getSharedPreferences(LockRules.PREFS, Context.MODE_PRIVATE).getString(LockRules.SETTINGS_KEY, null)
        val target = LockRules.resumeUrl(settings, bridge.localUrl, web.url, pausedAt, now) ?: return
        hideEvery()
        bridge.webView?.loadUrl(target)
    }
}
