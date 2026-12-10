package com.jmsocean.chat.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.location.Location
import android.os.Build
import android.util.Base64
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.jmsocean.chat.data.Api
import com.jmsocean.chat.data.HrPunchStatus
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream

// My HR, phase 5: punch in / out from the phone. The server checks the GPS fix against HR's work
// locations (circle + GPS accuracy) and keeps the selfie for HR. Fake-GPS fixes are refused.

private val GREEN = Color(0xFF0E9F6E)
private val RED = Color(0xFFD92D20)
private val AMBER = Color(0xFFC27803)

/** Front-camera thumbnail (no CAMERA permission needed: the system camera app takes it). */
private class FrontCameraPreview : ActivityResultContracts.TakePicturePreview() {
    override fun createIntent(context: Context, input: Void?): Intent = super.createIntent(context, input).apply {
        putExtra("android.intent.extras.CAMERA_FACING", 1)
        putExtra("android.intent.extras.LENS_FACING_FRONT", 1)
        putExtra("android.intent.extra.USE_FRONT_CAMERA", true)
    }
}

private fun dataUrl(b: Bitmap): String {
    val max = 640
    val scaled = if (b.width > max || b.height > max) {
        val f = max.toFloat() / maxOf(b.width, b.height)
        Bitmap.createScaledBitmap(b, (b.width * f).toInt(), (b.height * f).toInt(), true)
    } else b
    val out = ByteArrayOutputStream()
    scaled.compress(Bitmap.CompressFormat.JPEG, 80, out)
    return "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
}

private fun mocked(l: Location): Boolean =
    if (Build.VERSION.SDK_INT >= 31) l.isMock else @Suppress("DEPRECATION") l.isFromMockProvider

private fun metres(m: Float): String = if (m >= 1000) String.format("%.1f km", m / 1000) else "${Math.round(m)} m"

@Composable
private fun PunchCard(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
        .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(16.dp))
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(16.dp))
        .padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) { content() }
}

@Composable
fun HrPunchTab() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var st by remember { mutableStateOf<HrPunchStatus?>(null) }
    var failed by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    var fix by remember { mutableStateOf<Location?>(null) }
    var reload by remember { mutableStateOf(0) }
    var result by remember { mutableStateOf<Pair<Boolean, String>?>(null) }

    LaunchedEffect(reload) {
        runCatching { Api.hrPunchStatus() }.onSuccess { st = it; failed = null }.onFailure { failed = it.message }
    }

    fun send(selfie: String?) {
        val l = fix ?: return
        busy = "Punching…"
        scope.launch {
            runCatching { Api.hrPunch(l.latitude, l.longitude, l.accuracy.toDouble(), mocked(l), selfie) }
                .onSuccess { r ->
                    st = r
                    val p = r.punched
                    result = if (p == null) true to "Punched" else
                        (p.inside) to ("Punched at ${p.time}" + (p.location?.let { " · $it" } ?: "") + (p.note?.let { "\n$it HR will check this punch." } ?: ""))
                }
                .onFailure { result = false to (it.message ?: "Not punched") }
            busy = null
        }
    }

    val camera = rememberLauncherForActivityResult(FrontCameraPreview()) { bmp ->
        if (bmp == null) { busy = null; Toast.makeText(ctx, "No photo taken. Punch again.", Toast.LENGTH_SHORT).show() }
        else send(dataUrl(bmp))
    }

    fun locate() {
        busy = "Getting your location…"
        result = null
        currentLocation(ctx) { loc ->
            if (loc == null) { busy = null; result = false to "Location not found. Turn on location (GPS) and try again."; return@currentLocation }
            fix = loc
            if (st?.settings?.selfie_required != false) { busy = "Take a selfie…"; camera.launch(null) } else send(null)
        }
    }

    val askLocation = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r ->
        if (r.values.any { it }) locate() else result = false to "Allow location so JMS can check you are at work."
    }

    val s = st
    when {
        s == null && failed != null -> PunchCard {
            Text(failed ?: "", color = RED)
            Button(onClick = { reload++ }) { Text("Try again") }
        }
        s == null -> LinearProgressIndicator(Modifier.fillMaxWidth().padding(12.dp))
        else -> {
            PunchCard {
                val isIn = s.next == "in"
                Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(if (isIn) "Not punched in" else "Punched in at ${s.today.firstOrNull()?.time ?: ""}",
                        fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Button(
                        onClick = { if (hasLocation(ctx)) locate() else askLocation.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)) },
                        enabled = s.allowed && busy == null,
                        shape = CircleShape,
                        colors = ButtonDefaults.buttonColors(containerColor = if (isIn) GREEN else RED),
                        modifier = Modifier.size(150.dp)
                    ) {
                        if (busy != null) CircularProgressIndicator(color = Color.White, strokeWidth = 3.dp, modifier = Modifier.size(36.dp))
                        else Text(if (isIn) "PUNCH\nIN" else "PUNCH\nOUT", fontSize = 22.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 26.sp,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                    }
                    busy?.let { Text(it, fontSize = 13.sp) }
                    if (!s.allowed) Text(s.reason ?: "Phone punch is not on for you.", color = AMBER, fontSize = 13.sp)
                    result?.let { (ok, msg) ->
                        Text(msg, color = if (ok) GREEN else RED, fontWeight = FontWeight.SemiBold, fontSize = 14.sp,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                    }
                }
            }
            PunchCard {
                Text("Today", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                if (s.today.isEmpty()) Text("No punches yet today.", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                s.today.forEachIndexed { i, p ->
                    if (i > 0) HorizontalDivider()
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(10.dp).background(if (i % 2 == 0) GREEN else RED, CircleShape))
                        Spacer(Modifier.width(10.dp))
                        Text(if (i % 2 == 0) "In" else "Out", fontWeight = FontWeight.SemiBold, modifier = Modifier.width(36.dp))
                        Text(p.time, fontWeight = FontWeight.Bold, modifier = Modifier.width(56.dp))
                        Text(listOfNotNull(when (p.source) { "mobile" -> "Phone"; "device" -> "Machine"; "manual" -> "HR"; else -> "Import" }, p.location).joinToString(" · "),
                            fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                        when (p.review) {
                            "pending" -> Text("HR check", color = AMBER, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                            "rejected" -> Text("Rejected", color = RED, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                            else -> Unit
                        }
                    }
                }
            }
            if (s.locations.isNotEmpty()) PunchCard {
                Text("Work locations", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                val here = fix
                s.locations.forEach { l ->
                    val d = here?.let { h -> FloatArray(1).also { Location.distanceBetween(h.latitude, h.longitude, l.lat, l.lng, it) }[0] }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("📍 ${l.name}", modifier = Modifier.weight(1f), fontSize = 14.sp)
                        Text(if (d == null) "within ${l.radius_m} m" else if (d <= l.radius_m) "You are here" else "${metres(d)} away",
                            fontSize = 12.sp, color = if (d != null && d <= l.radius_m) GREEN else MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Text("Punch only works inside one of these places." + if (s.settings.selfie_required) " A selfie is taken with each punch." else "",
                    fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}
