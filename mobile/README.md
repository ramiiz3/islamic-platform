# Community mobile preview — v0.13.0

This is a React Native / Expo **hybrid development client**, not a fully native implementation of each screen and not a signed app store build. It uses a native header, bottom navigation and safe-area layout with a WebView for the existing social, media, education, messaging and owner interfaces. Existing accounts remain on the existing Node.js backend. The bridge passes only palette, view and sign-in state, never credentials, tokens, posts or profile information. Cookies remain in the WebView and the server still enforces all permissions. No database migration is required.

## Mac development

1. Keep the original project's `npm start` running in terminal 1. The private server remains bound to loopback.
2. In another VS Code terminal in the same project, run `npm run mobile:install` (downloads dependencies from npm).
3. iOS: install Xcode, open it once and install an iOS Simulator runtime. Run `npm run mobile:ios` in terminal 2. Select an iOS simulator if prompted. Android: install Android Studio, SDK/JDK tooling and create/start an emulator; run `npm run mobile:android` instead. Both commands create a local debug/development build and start Metro. Use one platform at a time initially.
4. Sign in using the same existing account. The default local app origin is `http://127.0.0.1:3000` on iOS Simulator or `http://10.0.2.2:3000` on the standard Android emulator. Do not use these URLs on a physical phone. `npm run mobile:start` restarts Metro after a client has already been built.

Expo SDK 54 is selected for this internal preview (not the newest SDK). Use a development build rather than assuming current Expo Go is SDK-compatible. Install requirements: https://docs.expo.dev/get-started/set-up-your-environment/ and https://docs.expo.dev/guides/local-app-development/ . No Apple Developer subscription is needed just to run an iOS simulator build; actual device signing and store submission are separate steps.

## Physical devices and future private staging

The backend is intentionally not exposed to the local network. For a physical phone, first deploy a private HTTPS staging server with a trusted certificate and suitable access controls, then set `EXPO_PUBLIC_PLATFORM_ORIGIN=https://your-exact-staging-host` consistently when building and starting Metro. Rebuild the development client to disable local cleartext allowances. `mobile/app.config.js` currently contains placeholder application identifiers and a provisional icon. Do not submit these preview builds or ship the local HTTP configuration. Never put passwords or API secrets in `EXPO_PUBLIC_` variables, which are public bundle configuration. If your staging reverse proxy uses extra authentication, that flow must be tested before device distribution.

## Test checklist

- Existing account signs in; existing profile and owner navigation visible; sign out revokes session.
- Open Home, Shorts, Learn, menu and Create from native navigation; use menu to reach Watch, Listen, Messages, Channels, Groups, Pages and admin features.
- Change each palette in light and dark modes; check native header and bottom rail change with the web content.
- Test media uploads, inline playback, keyboard/safe area and orientation on both platforms; exercise camera permissions and live video separately.
- Stop server: retry screen should appear on reload; restart server and retry.
- Test navigation policy; external page navigations are blocked. No new native bridge can authenticate or bypass backend roles.

No device build, native camera recording, native background playback, native push notifications or store publication has been verified. The WebView screens may need mobile-specific fixes; live streaming is still a small local preview, and public release remains blocked by moderation, privacy, media infrastructure and security requirements. Keep adult-only private preview policy. Do not distribute publicly.
