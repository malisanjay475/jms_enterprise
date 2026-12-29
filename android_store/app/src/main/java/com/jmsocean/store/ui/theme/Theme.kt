package com.jmsocean.store.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Status colours, the same on every screen: inward (ocean), outward (orange), in stock (green),
 * low (amber). Red is only for out of stock and "stop".
 */
@Immutable
data class StatusColors(
    val inward: Color, val outward: Color, val outwardSoft: Color, val onOutwardSoft: Color,
    val ready: Color, val readySoft: Color, val onReadySoft: Color,
    val waiting: Color, val waitingSoft: Color, val onWaitingSoft: Color,
    val stop: Color, val stopSoft: Color, val onStopSoft: Color,
    /** Solid result panels with white text. */
    val okPanel: Color, val stopPanel: Color,
    /** Top band of every screen. */
    val band: Color, val onBand: Color, val onBandSoft: Color, val bandField: Color
)

private val LightStatus = StatusColors(
    inward = Color(0xFF0E5F78), outward = Color(0xFFB9480C), outwardSoft = Color(0xFFFCE4D6), onOutwardSoft = Color(0xFF7A2E05),
    ready = Color(0xFF0B7A4B), readySoft = Color(0xFFD9F2E5), onReadySoft = Color(0xFF07573A),
    waiting = Color(0xFFD98A10), waitingSoft = Color(0xFFFCEBCB), onWaitingSoft = Color(0xFF6E4300),
    stop = Color(0xFFC22739), stopSoft = Color(0xFFFBE0E2), onStopSoft = Color(0xFF8C1524),
    okPanel = Color(0xFF0B7A4B), stopPanel = Color(0xFFB91C2E),
    band = Color(0xFF0B3A4A), onBand = Color(0xFFFFFFFF), onBandSoft = Color(0xFFB4D3DC), bandField = Color(0xFF15495B)
)

private val DarkStatus = StatusColors(
    inward = Color(0xFF7CC8E0), outward = Color(0xFFFFA26B), outwardSoft = Color(0xFF4A2410), onOutwardSoft = Color(0xFFFFD0B3),
    ready = Color(0xFF4FCB91), readySoft = Color(0xFF123B2A), onReadySoft = Color(0xFF9CE8C3),
    waiting = Color(0xFFF0B24A), waitingSoft = Color(0xFF402D0C), onWaitingSoft = Color(0xFFFAD595),
    stop = Color(0xFFFF7D88), stopSoft = Color(0xFF47181F), onStopSoft = Color(0xFFFFC2C7),
    okPanel = Color(0xFF0C6B43), stopPanel = Color(0xFFA51B2B),
    band = Color(0xFF082833), onBand = Color(0xFFF1F8FA), onBandSoft = Color(0xFF9DC2CE), bandField = Color(0xFF103A49)
)

private val LocalStatus = staticCompositionLocalOf { LightStatus }

val status: StatusColors
    @Composable @ReadOnlyComposable get() = LocalStatus.current

private val LightColors = lightColorScheme(
    primary = Color(0xFF0E5F78), onPrimary = Color.White,
    primaryContainer = Color(0xFFD3EAF1), onPrimaryContainer = Color(0xFF07394A),
    secondary = Color(0xFF3F5B66), onSecondary = Color.White,
    secondaryContainer = Color(0xFFD3EAF1), onSecondaryContainer = Color(0xFF07394A),
    background = Color(0xFFEDF2F4), onBackground = Color(0xFF10212A),
    surface = Color(0xFFFFFFFF), onSurface = Color(0xFF10212A),
    surfaceVariant = Color(0xFFE6EDF0), onSurfaceVariant = Color(0xFF4B606A),
    surfaceContainerLowest = Color(0xFFFFFFFF), surfaceContainerLow = Color(0xFFFFFFFF),
    surfaceContainer = Color(0xFFFFFFFF), surfaceContainerHigh = Color(0xFFF3F7F8), surfaceContainerHighest = Color(0xFFE6EDF0),
    error = Color(0xFFC22739), onError = Color.White,
    errorContainer = Color(0xFFFBE0E2), onErrorContainer = Color(0xFF8C1524),
    outline = Color(0xFF7D929C), outlineVariant = Color(0xFFD5DFE3)
)

private val DarkColors = darkColorScheme(
    primary = Color(0xFF7CC8E0), onPrimary = Color(0xFF00323F),
    primaryContainer = Color(0xFF124A5C), onPrimaryContainer = Color(0xFFCBEBF5),
    secondary = Color(0xFFA9C6D1), onSecondary = Color(0xFF12303B),
    secondaryContainer = Color(0xFF124A5C), onSecondaryContainer = Color(0xFFCBEBF5),
    background = Color(0xFF0A1418), onBackground = Color(0xFFE6EFF2),
    surface = Color(0xFF122027), onSurface = Color(0xFFE6EFF2),
    surfaceVariant = Color(0xFF1D2F37), onSurfaceVariant = Color(0xFFA3B7C0),
    surfaceContainerLowest = Color(0xFF0A1418), surfaceContainerLow = Color(0xFF122027),
    surfaceContainer = Color(0xFF122027), surfaceContainerHigh = Color(0xFF1A2B33), surfaceContainerHighest = Color(0xFF1D2F37),
    error = Color(0xFFFF7D88), onError = Color(0xFF4A0711),
    errorContainer = Color(0xFF47181F), onErrorContainer = Color(0xFFFFC2C7),
    outline = Color(0xFF6E858F), outlineVariant = Color(0xFF263B44)
)

// Even-width digits everywhere: quantities line up down a list and do not jump while typing.
private fun style(size: Int, line: Int, weight: FontWeight, tracking: Double = 0.0) = TextStyle(
    fontSize = size.sp, lineHeight = line.sp, fontWeight = weight, letterSpacing = tracking.sp, fontFeatureSettings = "tnum"
)

private val AppType = Typography(
    displaySmall = style(36, 40, FontWeight.Bold, -0.6),     // the one number a screen is about
    headlineMedium = style(28, 32, FontWeight.Bold, -0.3),   // stop messages
    headlineSmall = style(22, 28, FontWeight.Bold, -0.2),
    titleLarge = style(20, 26, FontWeight.Bold),             // screen titles, key quantities
    titleMedium = style(16, 22, FontWeight.Bold),            // item names, card titles
    titleSmall = style(14, 20, FontWeight.SemiBold),
    bodyLarge = style(16, 22, FontWeight.Normal),
    bodyMedium = style(14, 20, FontWeight.Normal),
    bodySmall = style(13, 18, FontWeight.Normal),
    labelLarge = style(15, 20, FontWeight.SemiBold),         // buttons
    labelMedium = style(13, 18, FontWeight.SemiBold),        // tags, chips
    labelSmall = style(12, 16, FontWeight.Medium)
)

private val AppShapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(24.dp)
)

@Composable
fun StoreTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalStatus provides if (darkTheme) DarkStatus else LightStatus) {
        MaterialTheme(
            colorScheme = if (darkTheme) DarkColors else LightColors,
            typography = AppType, shapes = AppShapes, content = content
        )
    }
}
