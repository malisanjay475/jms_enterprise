package com.cctvviewer.tv

import android.app.Activity
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast

class SettingsActivity : Activity() {

    private val profile by lazy { Prefs(this, intent.getStringExtra("profile") ?: "cctv") }
    private val layouts = listOf(1, 4, 9, 16)
    private val rotations = listOf(0, 10, 20, 30, 60)

    private lateinit var brand: Spinner
    private lateinit var ip: EditText
    private lateinit var port: EditText
    private lateinit var user: EditText
    private lateinit var pass: EditText
    private lateinit var channels: EditText
    private lateinit var startCh: EditText
    private lateinit var layout: Spinner
    private lateinit var rotate: Spinner
    private lateinit var tcp: CheckBox
    private lateinit var customBox: View
    private lateinit var customMain: EditText
    private lateinit var customSub: EditText
    private lateinit var preview: TextView
    private lateinit var updateUrl: EditText

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_settings)
        val p = profile
        findViewById<EditText>(R.id.recorderName).setText(if (p.isConfigured) p.name else "NVR " + (p.profiles().size + 1))
        findViewById<Button>(R.id.removeRecorder).apply {
            visibility = if (p.isConfigured) View.VISIBLE else View.GONE
            setOnClickListener {
                android.app.AlertDialog.Builder(this@SettingsActivity).setTitle("Remove " + p.name + "?")
                    .setPositiveButton("Remove") { _, _ -> p.remove(); finish() }
                    .setNegativeButton("Cancel", null).show()
            }
        }

        brand = findViewById(R.id.brand)
        ip = findViewById(R.id.ip)
        port = findViewById(R.id.port)
        user = findViewById(R.id.user)
        pass = findViewById(R.id.pass)
        channels = findViewById(R.id.channels)
        startCh = findViewById(R.id.startCh)
        layout = findViewById(R.id.layout)
        rotate = findViewById(R.id.rotate)
        tcp = findViewById(R.id.tcp)
        customBox = findViewById(R.id.customBox)
        customMain = findViewById(R.id.customMain)
        customSub = findViewById(R.id.customSub)
        preview = findViewById(R.id.preview)

        brand.adapter = adapter(Brand.values().map { it.label })
        layout.adapter = adapter(layouts.map { "$it camera${if (it > 1) "s" else ""} per screen" })
        rotate.adapter = adapter(rotations.map { if (it == 0) "Off" else "Every $it seconds" })

        brand.setSelection(p.brand.ordinal)
        ip.setText(p.ip)
        port.setText(p.port.toString())
        user.setText(p.user)
        pass.setText(p.pass)
        channels.setText(p.channels.toString())
        startCh.setText(p.startChannel.toString())
        layout.setSelection(layouts.indexOf(p.layout).coerceAtLeast(0))
        rotate.setSelection(rotations.indexOf(p.rotateSec).coerceAtLeast(0))
        tcp.isChecked = p.forceTcp
        customMain.setText(p.customMain)
        customSub.setText(p.customSub)

        brand.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, pos: Int, id: Long) = refresh()
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
        val watcher = object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun afterTextChanged(s: Editable?) = refresh()
        }
        listOf(ip, port, user, customMain, customSub, startCh).forEach { it.addTextChangedListener(watcher) }

        updateUrl = findViewById(R.id.updateUrl)
        updateUrl.setText(p.updateUrl)
        findViewById<TextView>(R.id.version).text = "Installed version: v${Updater.installedVersion(this).second}"
        findViewById<Button>(R.id.checkUpdate).setOnClickListener {
            Prefs(this).updateUrl = updateUrl.text.toString().trim()
            Updater.check(this, manual = true)
        }

        findViewById<Button>(R.id.save).setOnClickListener { save() }
        refresh()
        if (p.ip.isBlank()) ip.requestFocus()
    }

    private fun adapter(items: List<String>) =
        ArrayAdapter(this, android.R.layout.simple_spinner_item, items).apply {
            setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }

    /** Writes the form into prefs. */
    private fun apply(p: Prefs) {
        p.brand = Brand.values()[brand.selectedItemPosition]
        p.ip = ip.text.toString().trim()
        p.port = port.text.toString().toIntOrNull() ?: 554
        p.user = user.text.toString().trim()
        p.pass = pass.text.toString()
        p.channels = (channels.text.toString().toIntOrNull() ?: 4).coerceIn(1, 128)
        p.startChannel = (startCh.text.toString().toIntOrNull() ?: 1).coerceAtLeast(0)
        p.layout = layouts[layout.selectedItemPosition]
        p.rotateSec = rotations[rotate.selectedItemPosition]
        p.forceTcp = tcp.isChecked
        p.customMain = customMain.text.toString().trim()
        p.customSub = customSub.text.toString().trim()
        p.updateUrl = updateUrl.text.toString().trim()
    }

    private fun refresh() {
        val isCustom = brand.selectedItemPosition == Brand.CUSTOM.ordinal
        customBox.visibility = if (isCustom) View.VISIBLE else View.GONE
        val b = Brand.values()[brand.selectedItemPosition]
        val ipTxt = ip.text.toString().trim().ifEmpty { "<ip>" }
        val portTxt = port.text.toString().ifEmpty { "554" }
        val ch = startCh.text.toString().toIntOrNull() ?: 1
        val auth = "${user.text.toString().trim().ifEmpty { "user" }}:****@"
        val sample = when (b) {
            Brand.HIKVISION -> "rtsp://$auth$ipTxt:$portTxt/Streaming/Channels/${ch}01  (grid: ${ch}02)"
            Brand.DAHUA -> "rtsp://$auth$ipTxt:$portTxt/cam/realmonitor?channel=$ch&subtype=0  (grid: subtype=1)"
            Brand.CUSTOM -> customMain.text.toString()
                .replace("{ip}", ipTxt).replace("{port}", portTxt)
                .replace("{ch}", ch.toString()).replace("{pass}", "****")
                .replace("{user}", user.text.toString().trim())
        }
        preview.text = if (b == Brand.HIKVISION && portTxt == "8000")
            "Use the recorder's RTSP port (usually 554). Port 8000 normally serves the Windows client."
        else "Camera $ch URL: $sample"
    }

    private fun save() {
        if (ip.text.toString().isBlank()) {
            Toast.makeText(this, "Please enter the DVR IP address", Toast.LENGTH_LONG).show()
            ip.requestFocus()
            return
        }
        if (port.text.toString().toIntOrNull() !in 1..65535) {
            port.error = "Use a port from 1 to 65535"
            return
        }
        apply(profile)
        profile.name = findViewById<EditText>(R.id.recorderName).text.toString().trim().ifEmpty { profile.ip }
        profile.register()
        Toast.makeText(this, "Saved", Toast.LENGTH_SHORT).show()
        finish()
    }
}
