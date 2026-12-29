package com.jmsocean.store.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.util.Size
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.annotation.VisibleForTesting
import androidx.camera.core.CameraControl
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.FlashOff
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import com.jmsocean.store.StoreApp
import com.jmsocean.store.data.*
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import java.util.concurrent.Executors

/** Set only by the JVM tests, which have no camera. */
@VisibleForTesting
internal var testCamera: MutableSharedFlow<String>? = null

/**
 * The camera. As soon as a label is read its item opens by itself; for a list being
 * entered the item goes on the list.
 */
@Composable
fun ScanScreen(nav: Nav, type: MoveType?, onFound: (Item, String) -> Unit) {
    val app = StoreApp.instance
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val s by app.repo.stock.collectAsStateWithLifecycle()
    var typed by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var done by remember { mutableStateOf(false) }
    var last by remember { mutableStateOf("" to 0L) }

    fun read(text: String, byHand: Boolean) {
        val now = System.currentTimeMillis()
        // the camera sees the same label many times a second
        if (done || busy || text.isBlank() || (!byHand && last.first == text && now - last.second < 3000)) return
        last = text to now
        val scan = Scan.read(text)
        fun hit(x: Item) { done = true; SaveFeedback.success(ctx); onFound(x, scan.label) }
        s.of(scan)?.let { return hit(it) }
        // perhaps it was added a moment ago
        busy = true; error = null
        scope.launch {
            app.repo.refresh()
            busy = false
            val x = app.repo.stock.value.of(scan)
            if (x != null) hit(x) else { SaveFeedback.error(ctx); error = app.repo.stock.value.error ?: "${scan.item.take(40)} is not in the item master." }
        }
    }

    var allowed by remember { mutableStateOf(testCamera != null || ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    var refused by remember { mutableStateOf(false) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed = it; refused = !it }
    LaunchedEffect(Unit) { if (!allowed) ask.launch(Manifest.permission.CAMERA) }
    var torch by remember { mutableStateOf(false) }
    var control by remember { mutableStateOf<CameraControl?>(null) }

    Column(Modifier.fillMaxSize().imePadding()) {
        Band(if (type == null) "Scan label" else "Scan for ${type.label.lowercase()}", if (type == null) "The item opens by itself" else "The item goes on the list", onBack = nav::back)
        Box(Modifier.weight(1f).fillMaxWidth().background(Color.Black), contentAlignment = Alignment.Center) {
            if (allowed) {
                val now by rememberUpdatedState { t: String -> read(t, false) }
                Camera({ now(it) }, { control = it }, { error = it })
                Box(Modifier.size(240.dp).border(3.dp, Color.White, RoundedCornerShape(18.dp)))
                IconButton({ torch = !torch; control?.enableTorch(torch) }, Modifier.align(Alignment.TopEnd).padding(12.dp).size(52.dp).background(Color.Black.copy(alpha = 0.5f), RoundedCornerShape(50))) {
                    Icon(if (torch) Icons.Default.FlashOn else Icons.Default.FlashOff, "Light", tint = Color.White)
                }
            } else if (refused) Column(Modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text("The app may not use the camera. Allow it in the phone settings, or type the code below.", color = Color.White, textAlign = TextAlign.Center)
                TextButton({ ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", ctx.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }) { Text("Open settings", color = Color.White) }
            }
        }
        BusyLine(busy)
        Column(Modifier.background(MaterialTheme.colorScheme.surface).padding(16.dp).navigationBarsPadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            error?.let { NoticePanel(Notice(false, it)) }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(typed, { typed = it; error = null }, Modifier.weight(1f), singleLine = true, label = { Text("Or type the item code") },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false, imeAction = ImeAction.Go), keyboardActions = KeyboardActions(onGo = { read(typed, true) }))
                Button({ read(typed, true) }, Modifier.heightIn(min = 52.dp), enabled = typed.isNotBlank() && !busy, shape = MaterialTheme.shapes.medium) { Text("Open") }
            }
        }
    }
}

@OptIn(ExperimentalGetImage::class)
@Composable
private fun Camera(onCode: (String) -> Unit, onControl: (CameraControl) -> Unit, onError: (String) -> Unit) {
    testCamera?.let { t -> LaunchedEffect(Unit) { t.collect { onCode(it) } }; return }
    val ctx = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val worker = remember { Executors.newSingleThreadExecutor() }
    val scanner = remember { BarcodeScanning.getClient(BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE, Barcode.FORMAT_CODE_128).build()) }
    DisposableEffect(Unit) {
        onDispose { runCatching { ProcessCameraProvider.getInstance(ctx).get().unbindAll() }; scanner.close(); worker.shutdown() }
    }
    AndroidView(modifier = Modifier.fillMaxSize(), factory = { c ->
        val view = PreviewView(c).apply { scaleType = PreviewView.ScaleType.FILL_CENTER }
        val main = ContextCompat.getMainExecutor(c)
        val ready = ProcessCameraProvider.getInstance(c)
        ready.addListener({
            runCatching {
                val analysis = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setResolutionSelector(ResolutionSelector.Builder().setResolutionStrategy(ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)).build()).build()
                analysis.setAnalyzer(worker) { frame ->
                    val img = frame.image
                    if (img == null) { frame.close(); return@setAnalyzer }
                    scanner.process(InputImage.fromMediaImage(img, frame.imageInfo.rotationDegrees))
                        .addOnSuccessListener { l -> l.firstNotNullOfOrNull { it.rawValue?.takeIf { v -> v.isNotBlank() } }?.let { v -> main.execute { onCode(v) } } }
                        .addOnCompleteListener { frame.close() }
                }
                val p = ready.get()
                p.unbindAll()
                onControl(p.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, Preview.Builder().build().also { it.setSurfaceProvider(view.surfaceProvider) }, analysis).cameraControl)
            }.onFailure { onError("The camera did not start. Close other camera apps, or type the code.") }
        }, main)
        view
    })
}
