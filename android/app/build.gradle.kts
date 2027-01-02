import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("com.chaquo.python")
}

val site = rootDir.parentFile
val siteVersion = (JsonSlurper().parse(File(site, "package.json")) as Map<*, *>)["version"] as String
val (major, minor, patch) = siteVersion.split(".").map { it.toInt() }

/** The very same page as the website, built by `npm run build`, as an asset folder called "site". */
abstract class CopySite : DefaultTask() {
    @get:InputFiles abstract val files: ConfigurableFileCollection
    @get:Internal abstract val from: DirectoryProperty
    @get:OutputDirectory abstract val out: DirectoryProperty

    @TaskAction
    fun copy() {
        val root = from.get().asFile
        val to = out.get().asFile
        to.deleteRecursively()
        files.forEach { it.copyTo(File(to, "site/" + it.relativeTo(root).invariantSeparatorsPath), true) }
    }
}
val copySite = tasks.register<CopySite>("copySite") {
    from.set(site)
    files.from(fileTree(site) { include("index.html", "whisper-worker.js", "separator-worker.js", "manifest.webmanifest", "fonts/*", "icons/*", "helper/*.py") })
}
androidComponents { onVariants { it.sources.assets?.addGeneratedSourceDirectory(copySite, CopySite::out) } }

android {
    namespace = "io.github.meamdumy.lyricfetcher"
    compileSdk = 36
    defaultConfig {
        applicationId = "io.github.meamdumy.lyricfetcher"
        minSdk = 26
        targetSdk = 36
        versionCode = major * 10000 + minor * 100 + patch
        versionName = siteVersion
        // Nearly every phone is arm64. -Pabis=arm64-v8a,x86_64 adds the emulator.
        ndk { abiFilters += ((findProperty("abis") as String?) ?: "arm64-v8a").split(",") }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    packaging { jniLibs { useLegacyPackaging = true } }          // so the small JavaScript engine is a real file that can be run
    lint { abortOnError = true; disable += listOf("SetJavaScriptEnabled", "OldTargetApi", "GradleDependency", "AndroidGradlePluginVersion") }
}

dependencies {
    // Runs the voice models natively (MIT). The same version as the page uses in a browser.
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.31.1")
}

chaquopy {
    defaultConfig {
        version = "3.13"
        pip { install("yt-dlp"); install("yt-dlp-ejs"); install("certifi") }
        pyc { src = false }
    }
    sourceSets { getByName("main") { srcDir("../../helper") } }
}
