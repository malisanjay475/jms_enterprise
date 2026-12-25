package com.jmsocean.shifting.ui.common

import androidx.compose.ui.graphics.Color

private val NAMES: List<Pair<String, Long>> = listOf(
    // Longer / more specific names first: "sky blue" must not stop at "blue".
    "sky" to 0xFF6FB9E8, "navy" to 0xFF1D2F5E, "royal" to 0xFF2447B2, "turquoise" to 0xFF2BB7B3, "aqua" to 0xFF4CC5D6,
    "teal" to 0xFF12807C, "olive" to 0xFF7A7B2B, "parrot" to 0xFF5BB52B, "lime" to 0xFFA4CF2A, "mint" to 0xFFA6DEC4,
    "maroon" to 0xFF7A1C2B, "wine" to 0xFF6B1A35, "magenta" to 0xFFC22A86, "peach" to 0xFFF6B794, "coral" to 0xFFF27A63,
    "rust" to 0xFFA8481F, "mustard" to 0xFFD2A21B, "lemon" to 0xFFF3E14A, "gold" to 0xFFC79A2C, "copper" to 0xFFB06A3B,
    "silver" to 0xFFB9BFC4, "charcoal" to 0xFF3C4347, "ivory" to 0xFFF4EBD2, "cream" to 0xFFF3E4BE, "beige" to 0xFFDCC7A1,
    "off white" to 0xFFF2EFE6, "lavender" to 0xFFB9A5DC, "violet" to 0xFF6B3FA8, "purple" to 0xFF7B3FA0, "lilac" to 0xFFC0A2D8,
    "chocolate" to 0xFF56331F, "coffee" to 0xFF5B3D28, "tan" to 0xFFC39A6B, "brown" to 0xFF75482A, "wooden" to 0xFF9B6A3D,
    "pink" to 0xFFEC7FA9, "orange" to 0xFFEE7A1C, "yellow" to 0xFFF4C81C, "red" to 0xFFD02A2E, "green" to 0xFF2E8E48,
    "blue" to 0xFF2A63C4, "grey" to 0xFF8B959B, "gray" to 0xFF8B959B, "black" to 0xFF1B1E20, "white" to 0xFFFFFFFF
)

/**
 * The material's own colour for a DPR colour name ("RL Brown", "SKY BLUE"), so a shifter can
 * match the bag in hand to the row. null when the name says no colour: no guess is drawn.
 */
fun materialColour(name: String): Color? {
    val n = name.lowercase().replace('-', ' ')
    val hit = NAMES.firstOrNull { (k, _) -> Regex("\\b${Regex.escape(k)}\\b").containsMatchIn(n) } ?: return null
    val base = Color(hit.second)
    return when {
        Regex("\\b(light|lt|pastel|baby)\\b").containsMatchIn(n) -> mix(base, Color.White, 0.4f)
        Regex("\\b(dark|dk|deep|bottle)\\b").containsMatchIn(n) -> mix(base, Color.Black, 0.35f)
        else -> base
    }
}

private fun mix(a: Color, b: Color, t: Float) =
    Color(a.red + (b.red - a.red) * t, a.green + (b.green - a.green) * t, a.blue + (b.blue - a.blue) * t)
