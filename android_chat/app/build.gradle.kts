plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

fun env(name: String) = (System.getenv(name) ?: "").trim()

android {
    namespace = "com.jmsocean.chat"
    // Google Play: new apps and updates must target Android 16 (API 36) since 31-Aug-2026.
    compileSdk = 36

    defaultConfig {
        applicationId = "com.jmsocean.chat"
        minSdk = 26
        targetSdk = 36
        // Phones only: ARM builds of the native libraries (WebRTC, Media3). Dropping the
        // x86 emulator builds roughly halves the download.
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
        // versionCode is set by CI (APP_VERSION_CODE = 1000 + run number) so it always
        // increases and phones auto-update. Local builds fall back to 1.
        versionCode = System.getenv("APP_VERSION_CODE")?.toIntOrNull() ?: 1
        versionName = "3.21.2"

        // JMS Chat always talks to the MAIN server: everyone signs in there with the
        // chat-only login (/api/chat-app/login), from anywhere, no geofence.
        // Self-update reads the server's /qc-app/chat/ feed.
        buildConfigField("String", "BASE_URL", "\"https://jmsocean.cloud/\"")

        // Firebase (push). Public app identifiers from the Firebase console, passed by CI
        // (secrets FCM_APP_ID / FCM_API_KEY / FCM_PROJECT_ID / FCM_SENDER_ID). Empty =
        // the app works without push. No google-services.json / plugin needed.
        buildConfigField("String", "FCM_APP_ID", "\"${env("FCM_APP_ID")}\"")
        buildConfigField("String", "FCM_API_KEY", "\"${env("FCM_API_KEY")}\"")
        buildConfigField("String", "FCM_PROJECT_ID", "\"${env("FCM_PROJECT_ID")}\"")
        buildConfigField("String", "FCM_SENDER_ID", "\"${env("FCM_SENDER_ID")}\"")
    }

    // Two builds of the same app (same id, same signing key, so one can update the other):
    //  - direct: the APK staff install from the JMS server; updates itself from /qc-app/chat/.
    //  - play:   the bundle uploaded to Google Play. Play updates it, so no self-updater and
    //            none of the permissions Play restricts (install packages, battery exemption
    //            prompt); see src/play/AndroidManifest.xml.
    flavorDimensions += "store"
    productFlavors {
        create("direct") {
            dimension = "store"
            isDefault = true
            buildConfigField("boolean", "PLAY_STORE", "false")
        }
        create("play") {
            dimension = "store"
            buildConfigField("boolean", "PLAY_STORE", "true")
        }
    }

    // Release signing reads from env / CI secrets — NEVER commit a keystore or password.
    signingConfigs {
        create("release") {
            val kfile = System.getenv("KEYSTORE_FILE")
            if (kfile != null && file(kfile).exists()) {
                storeFile = file(kfile)
                storePassword = System.getenv("KEYSTORE_PASSWORD")
                keyAlias = System.getenv("KEY_ALIAS")
                keyPassword = System.getenv("KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            // R8 shrinks, optimises and renames the code. Google Play wants this by Feb 2027.
            // What must keep its name is listed in proguard-rules.pro.
            isMinifyEnabled = true
            if (System.getenv("KEYSTORE_FILE") != null) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.09.02")
    implementation(composeBom)

    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.core:core-splashscreen:1.0.1")
    // App lock: fingerprint unlock
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("androidx.activity:activity-compose:1.9.2")
    // Firebase brings an old Fragment in; activity-result APIs need >= 1.3.0 (lint).
    implementation("androidx.fragment:fragment-ktx:1.8.4")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.6")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.6")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.6")
    implementation("androidx.lifecycle:lifecycle-process:2.8.6")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.navigation:navigation-compose:2.8.2")

    // Networking + live events (SSE) + JSON
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.squareup.okhttp3:okhttp-sse:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")

    // Chat photos
    implementation("io.coil-kt:coil-compose:2.7.0")
    implementation("androidx.exifinterface:exifinterface:1.3.7")
    // Voice calls (WebRTC audio). Keep >= 1.3.10: 1.1.3 .so files are not aligned for
    // 16 KB memory pages and Google Play refuses the production release.
    implementation("io.getstream:stream-webrtc-android:1.3.10")
    // Video: compress to 480p before sending, play in the chat
    val media3 = "1.4.1"
    implementation("androidx.media3:media3-transformer:$media3")
    implementation("androidx.media3:media3-effect:$media3")
    implementation("androidx.media3:media3-common:$media3")
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-datasource:$media3")
    implementation("androidx.media3:media3-ui:$media3")

    // Push (Firebase Cloud Messaging), initialised in code from BuildConfig
    implementation(platform("com.google.firebase:firebase-bom:33.4.0"))
    implementation("com.google.firebase:firebase-messaging")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.8.1")

    // Google Play build only: "a new version is available" via Google's in-app update
    "playImplementation"("com.google.android.play:app-update:2.1.0")
}
