package com.jmsocean.supervisor

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.GeolocationPermissions
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat

/**
 * Full-screen shell around the Supervisor page of the server picked on this phone:
 * Main (internet), a factory LOCAL server, or a custom LOCAL address. All screens,
 * data and saving come from the page itself, so page updates need no new APK.
 */
class MainActivity : ComponentActivity() {

    private lateinit var web: WebView
    private lateinit var progress: ProgressBar
    private lateinit var errorView: View
    private lateinit var errorText: TextView
    private lateinit var errorAddress: TextView
    private lateinit var setupView: View
    private lateinit var setupGroup: RadioGroup
    private lateinit var customInput: EditText
    private lateinit var setupStatus: TextView
    private lateinit var connectButton: Button
    private val choiceIds = mutableMapOf<Int, ServerChoice>()
    private var customRadioId = 0

    // Geolocation request waiting for the Android permission answer
    private var geoOrigin: String? = null
    private var geoCallback: GeolocationPermissions.Callback? = null

    private val locationPermission = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { result ->
        val granted = result.values.any { it }
        geoCallback?.invoke(geoOrigin, granted, false)
        geoOrigin = null
        geoCallback = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = FrameLayout(this)
        web = WebView(this)
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            visibility = View.GONE
        }
        errorView = buildErrorView()
        setupView = buildSetupView()

        root.addView(web, FrameLayout.LayoutParams(MATCH, MATCH))
        root.addView(progress, FrameLayout.LayoutParams(MATCH, dp(4), Gravity.TOP))
        root.addView(errorView, FrameLayout.LayoutParams(MATCH, MATCH))
        root.addView(setupView, FrameLayout.LayoutParams(MATCH, MATCH))
        setContentView(root)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true // the page keeps its login session in localStorage
            setGeolocationEnabled(true)
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = true
            builtInZoomControls = false
            displayZoomControls = false
            userAgentString = "$userAgentString JMSSupervisorApp/${BuildConfig.VERSION_NAME}"
        }

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                val scheme = url.scheme ?: return false
                if (scheme == "http" || scheme == "https") return false
                // tel:, mailto: and other links open in their own apps
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, url))
                } catch (_: ActivityNotFoundException) {
                }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                progress.visibility = View.VISIBLE
            }

            override fun onPageFinished(view: WebView, url: String?) {
                progress.visibility = View.GONE
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) showError(error.description?.toString())
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            override fun onGeolocationPermissionsShowPrompt(
                origin: String?,
                callback: GeolocationPermissions.Callback?
            ) {
                if (hasLocationPermission()) {
                    callback?.invoke(origin, true, false)
                } else {
                    geoOrigin = origin
                    geoCallback = callback
                    locationPermission.launch(
                        arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
                    )
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val hasServer = ServerConfig.savedBaseUrl(this@MainActivity) != null
                when {
                    setupView.visibility == View.VISIBLE && hasServer -> setupView.visibility = View.GONE
                    setupView.visibility == View.VISIBLE -> finish()
                    errorView.visibility != View.VISIBLE && web.canGoBack() -> web.goBack()
                    else -> finish()
                }
            }
        })

        val base = ServerConfig.savedBaseUrl(this)
        if (base == null) {
            showSetup()
        } else {
            if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
                web.loadUrl(ServerConfig.pageUrl(base))
            }
            if (intent?.action == ACTION_CHANGE_SERVER) showSetup()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == ACTION_CHANGE_SERVER) showSetup()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    private var pausedAt = 0L

    override fun onResume() {
        super.onResume()
        web.onResume()
        // After a long time in the background, reload so the newest page release shows,
        // but only when nothing is being typed and no popup is open.
        if (pausedAt > 0 && System.currentTimeMillis() - pausedAt > 10 * 60 * 1000L && web.url != null) {
            val js = "(function(){try{var a=document.activeElement;" +
                "if(a&&/INPUT|TEXTAREA|SELECT/.test(a.tagName))return 'busy';" +
                "if(document.querySelector('.modal:not(.hidden)'))return 'busy';" +
                "var f=['d-shots','jar-reason'];for(var i=0;i<f.length;i++){var e=document.getElementById(f[i]);if(e&&e.value)return 'busy';}" +
                "return 'ok';}catch(e){return 'busy';}})()"
            web.evaluateJavascript(js) { r -> if (r == "\"ok\"") web.reload() }
        }
        pausedAt = 0L
    }

    override fun onPause() {
        pausedAt = System.currentTimeMillis()
        web.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    private fun hasLocationPermission(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    /* ---------- Error screen ---------- */

    private fun showError(detail: String?) {
        progress.visibility = View.GONE
        val base = ServerConfig.savedBaseUrl(this).orEmpty()
        errorText.text = buildString {
            if (base.startsWith("https")) append("Check this phone's internet connection, then try again.")
            else append("Check that this phone is on the factory Wi-Fi, then try again.")
            if (!detail.isNullOrBlank()) append("\n\n(").append(detail).append(")")
        }
        errorAddress.text = base.removeSuffix("/")
        errorView.visibility = View.VISIBLE
    }

    private fun retry() {
        errorView.visibility = View.GONE
        val base = ServerConfig.savedBaseUrl(this) ?: return showSetup()
        val current = web.url
        if (current.isNullOrBlank() || current == "about:blank" || !current.startsWith(base)) {
            web.loadUrl(ServerConfig.pageUrl(base))
        } else {
            web.reload()
        }
    }

    private fun buildErrorView(): View {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(32), dp(32), dp(32), dp(32))
            setBackgroundColor(BG)
            visibility = View.GONE
            isClickable = true
        }
        val title = TextView(this).apply {
            text = "Can't reach the server"
            textSize = 20f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(INK)
            gravity = Gravity.CENTER
        }
        errorText = TextView(this).apply {
            textSize = 15f
            setTextColor(MUTED)
            gravity = Gravity.CENTER
            setPadding(0, dp(12), 0, dp(16))
        }
        errorAddress = TextView(this).apply {
            textSize = 13f
            setTextColor(MUTED)
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(20))
        }
        val button = primaryButton("Try again") { retry() }
        val change = Button(this).apply {
            text = "Change server"
            textSize = 15f
            isAllCaps = false
            setTextColor(BLUE)
            setBackgroundColor(Color.TRANSPARENT)
            setOnClickListener { showSetup() }
        }
        box.addView(title, LinearLayout.LayoutParams(WRAP, WRAP))
        box.addView(errorText, LinearLayout.LayoutParams(MATCH, WRAP))
        box.addView(errorAddress, LinearLayout.LayoutParams(WRAP, WRAP))
        box.addView(button, LinearLayout.LayoutParams(WRAP, WRAP))
        box.addView(change, LinearLayout.LayoutParams(WRAP, WRAP).apply { topMargin = dp(12) })
        return box
    }

    /* ---------- Server setup ---------- */

    private fun showSetup() {
        errorView.visibility = View.GONE
        val id = ServerConfig.savedId(this)
        val match = choiceIds.entries.firstOrNull { it.value.id == id }?.key
        when {
            match != null -> setupGroup.check(match)
            id == "custom" -> setupGroup.check(customRadioId)
            else -> setupGroup.clearCheck()
        }
        customInput.setText(ServerConfig.savedCustom(this))
        customInput.visibility = if (setupGroup.checkedRadioButtonId == customRadioId) View.VISIBLE else View.GONE
        setupStatus.text = ""
        connectButton.isEnabled = true
        setupView.visibility = View.VISIBLE
    }

    private fun setStatus(text: String, error: Boolean) {
        setupStatus.setTextColor(if (error) RED else MUTED)
        setupStatus.text = text
    }

    private fun connect() {
        val checked = setupGroup.checkedRadioButtonId
        var custom: String? = null
        val choice: ServerChoice
        if (checked == customRadioId) {
            custom = customInput.text.toString().trim()
            val parsed = ServerConfig.parseCustom(custom)
            if (parsed == null) {
                setStatus("Enter the factory server address, for example 192.168.1.173:3001", true)
                return
            }
            choice = ServerChoice("custom", "Other factory", parsed.first, parsed.second)
        } else {
            val picked = choiceIds[checked]
            if (picked == null) {
                setStatus("Choose a server first.", true)
                return
            }
            choice = picked
        }
        connectButton.isEnabled = false
        setStatus("Connecting to ${choice.host}…", false)
        Thread {
            val base = ServerConfig.findBaseUrl(choice.host, choice.ports)
            runOnUiThread {
                connectButton.isEnabled = true
                if (base == null) {
                    setStatus(
                        if (choice.isMain) "Can't reach the Main server. Check the internet connection."
                        else "No JMS server found at ${choice.host}. Check the factory Wi-Fi and the address.",
                        true
                    )
                } else {
                    ServerConfig.save(this, choice.id, base, custom)
                    setupView.visibility = View.GONE
                    errorView.visibility = View.GONE
                    web.loadUrl(ServerConfig.pageUrl(base))
                    web.clearHistory()
                }
            }
        }.start()
    }

    private fun buildSetupView(): View {
        val scroll = ScrollView(this).apply {
            setBackgroundColor(BG)
            visibility = View.GONE
            isFillViewport = true
            isClickable = true
        }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(40), dp(24), dp(32))
        }
        val title = TextView(this).apply {
            text = "Choose your server"
            textSize = 24f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(INK)
        }
        val sub = TextView(this).apply {
            text = "Pick your factory's Local server (on the factory Wi-Fi) or the Main server (internet). " +
                "To change it later, hold the app icon and tap Change server, or use the button on the error screen."
            textSize = 14f
            setTextColor(MUTED)
            setPadding(0, dp(8), 0, dp(20))
        }
        setupGroup = RadioGroup(this).apply { orientation = RadioGroup.VERTICAL }
        ServerConfig.PRESETS.forEach { c ->
            val detail = if (c.isMain) c.host else "${c.host}:${c.ports.first()}"
            val rb = radio(c.label, detail)
            choiceIds[rb.id] = c
            setupGroup.addView(rb)
        }
        val customRb = radio("Other factory (Local)", "Type the server IP address")
        customRadioId = customRb.id
        setupGroup.addView(customRb)

        customInput = EditText(this).apply {
            hint = "192.168.1.173:3001"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            textSize = 17f
            setSingleLine(true)
            visibility = View.GONE
        }
        setupStatus = TextView(this).apply {
            textSize = 14f
            setPadding(0, dp(12), 0, dp(12))
        }
        setupGroup.setOnCheckedChangeListener { _, checkedId ->
            customInput.visibility = if (checkedId == customRadioId) View.VISIBLE else View.GONE
            setupStatus.text = ""
        }
        connectButton = primaryButton("Connect") { connect() }

        box.addView(title)
        box.addView(sub)
        box.addView(setupGroup, LinearLayout.LayoutParams(MATCH, WRAP))
        box.addView(customInput, LinearLayout.LayoutParams(MATCH, WRAP))
        box.addView(setupStatus, LinearLayout.LayoutParams(MATCH, WRAP))
        box.addView(connectButton, LinearLayout.LayoutParams(MATCH, WRAP))
        scroll.addView(box, FrameLayout.LayoutParams(MATCH, WRAP))
        return scroll
    }

    private fun radio(label: String, detail: String): RadioButton = RadioButton(this).apply {
        id = View.generateViewId()
        text = "$label\n$detail"
        textSize = 16f
        setTextColor(INK)
        setPadding(dp(8), dp(14), dp(8), dp(14))
    }

    private fun primaryButton(label: String, onClick: () -> Unit): Button = Button(this).apply {
        text = label
        textSize = 17f
        isAllCaps = false
        setTextColor(Color.WHITE)
        setBackgroundColor(BLUE)
        setPadding(dp(32), dp(14), dp(32), dp(14))
        setOnClickListener { onClick() }
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    companion object {
        const val ACTION_CHANGE_SERVER = "com.jmsocean.supervisor.CHANGE_SERVER"
        private const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
        private const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT
        private val BG = Color.parseColor("#EEF3FB")
        private val INK = Color.parseColor("#0F172A")
        private val MUTED = Color.parseColor("#475569")
        private val BLUE = Color.parseColor("#2563EB")
        private val RED = Color.parseColor("#DC2626")
    }
}
