package app.recallfarm.recallfarm

import android.os.Bundle
import android.util.Log
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.security.KeyStore

class MainActivity : FlutterActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        KeystoreWarmup.start()
        super.onCreate(savedInstanceState)
    }

    /**
     * `reportFullyDrawn`: called by StartupTrace once the first screen of the app is shown (the loading screen is
     * only the first frame). Android logs it as "Fully drawn" (time to full display, also in Android vitals), which
     * measures the real cold start in release builds too.
     */
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "app.recallfarm/startup").setMethodCallHandler { call, result ->
            if (call.method == "reportFullyDrawn") {
                reportFullyDrawn()
                result.success(null)
            } else {
                result.notImplemented()
            }
        }
    }
}

/**
 * Cold start (ENF < 3 s): the first keystore read of flutter_secure_storage (EncryptedSharedPreferences) spends most of
 * its time loading and registering the Tink primitives and opening the Android keystore, about 1.5 s on a 2 GB device.
 * This thread does that class loading while the Flutter engine starts, so that the read made by `bootstrap()` finds
 * them ready. It reads, creates or changes no key and no value: registration is idempotent and thread-safe, and any
 * failure (classes renamed by R8, other plugin version) only means no warm-up.
 */
private object KeystoreWarmup {
    private val primitives = listOf(
        "com.google.crypto.tink.aead.AeadConfig",
        "com.google.crypto.tink.daead.DeterministicAeadConfig",
    )

    fun start() {
        Thread({
            try {
                for (name in primitives) Class.forName(name).getMethod("register").invoke(null)
                KeyStore.getInstance("AndroidKeyStore").load(null)
            } catch (e: Exception) {
                Log.d("RecallFarm", "keystore warm-up skipped: ${e.javaClass.simpleName}")
            } catch (e: LinkageError) {
                Log.d("RecallFarm", "keystore warm-up skipped: ${e.javaClass.simpleName}")
            }
        }, "rf-keystore-warmup").apply { isDaemon = true }.start()
    }
}
