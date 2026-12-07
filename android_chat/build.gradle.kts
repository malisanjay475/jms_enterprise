// Top-level build file. AGP 8.9.1+ is needed to compile against Android 16 (API 36),
// which Google Play requires; the other apps (android_shifting / android_qc) stay on 8.5.2.
plugins {
    id("com.android.application") version "8.9.3" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.serialization") version "2.0.21" apply false
}
