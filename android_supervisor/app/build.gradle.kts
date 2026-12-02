plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.jmsocean.supervisor"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.jmsocean.supervisor"
        minSdk = 26
        targetSdk = 34
        // CI sets APP_VERSION_CODE = 1000 + run number so it always increases.
        versionCode = System.getenv("APP_VERSION_CODE")?.toIntOrNull() ?: 1
        versionName = "1.0.0"

        // The app is a full-screen shell around the factory LOCAL server's Supervisor page,
        // so page changes reach phones with every server update, no new APK needed.
        //  - LOCAL factory server (Wi-Fi):  http://192.168.1.173:3001/supervisor.html  <- active
        buildConfigField("String", "START_URL", "\"http://192.168.1.173:3001/supervisor.html\"")
    }

    // Release signing comes from CI secrets only. NEVER commit a keystore or password.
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
            isMinifyEnabled = false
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
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.2")
}
