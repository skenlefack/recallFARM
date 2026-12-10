# RecallFarm release rules (R8). Picked up by the Flutter Gradle plugin (app/proguard-rules.pro), no proguardFiles needed.
#
# Cold start: MainActivity.KeystoreWarmup loads these Tink primitives by name while the Flutter engine starts, so that
# the first flutter_secure_storage read finds them registered. Without these rules R8 renames them (R.a...) and the
# warm-up is silently skipped. Only the names and the static register() methods are kept; nothing else changes.
-keep class com.google.crypto.tink.aead.AeadConfig {
    public static void register();
}
-keep class com.google.crypto.tink.daead.DeterministicAeadConfig {
    public static void register();
}
