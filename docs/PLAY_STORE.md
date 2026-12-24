# Android / Play Store path

The Android app is a Capacitor wrapper around the same web/PWA build used by
the browser.

## Build requirements

- Node.js 22 or newer
- Android Studio with Android SDK Platform 35
- A Java 21 JDK with `JAVA_HOME` configured

## Commands

```powershell
npm install
npm run android:sync
npm run android:debug
```

`android:debug` creates a debug APK. `android:bundle` creates a release AAB
for Play Console.

## Play Store release

1. Create a release keystore and keep it outside the repository.
2. Configure signing in Android Studio or Gradle.
3. Run `npm run android:bundle`.
4. Upload the generated `.aab` from `apps/web/android/app/build/outputs/bundle/release/`.
5. Complete the Play Console app listing, privacy policy, screenshots, content
   rating, and target SDK declarations.

The app package ID is `com.universalai.workspace`. A Play Store release must
keep this package ID stable and increment `versionCode` for every release.
