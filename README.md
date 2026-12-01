# Islamic social platform — development preview v0.1.0

Working name only; the brand is intentionally undecided. This is a local, adults-only development preview, not a public production release.

## Start on Mac

1. Extract the ZIP and open the `islamic-platform` folder in VS Code.
2. In the VS Code terminal run `npm start` (Node.js 24 recommended; Node.js 22.13+ supported). No npm install is required.
3. Open http://127.0.0.1:3000 in your browser. Register an account with a password of at least 10 characters.
4. To enable the administrator role, open a second terminal in the same project folder and run `node server.mjs admin YOUR_EMAIL` using the email you registered with. Refresh the browser. The Moderation & review menu appears.
5. Create a test post, approve it in the moderation queue, then view the feed. All posts and comments require manual approval in this preview.

Data and media persist in `data/`. Do not commit that directory. Run `npm test` to execute the backend integration test using a separate temporary database. Stop the app with Control-C. If port 3000 is in use, run `PORT=3001 npm start` and visit the corresponding URL.

## Implemented

- Responsive gradient web interface, dark/light themes, mobile navigation, basic PWA manifest and service worker.
- Account registration/login/logout, password hashing, database-backed sessions, editable profiles, follow/block.
- Text posts, single photos, short and long video uploads, audio uploads (30 MB each), category filters, chronological and following feeds, likes, comments, saved posts, reporting and share links.
- Pages, channels, public groups and course spaces; channel subscriptions and group memberships.
- Verification requests with public credential references, manual administrator approval/rejection and visible category badges. No identity document uploads yet.
- Verified teacher/scholar/institution can create courses and text lessons; students can enroll and mark lessons complete.
- Moderation queue for all posts and comments; reporting/removal and permission checks. No automatic music detection or dedicated music library. Admin must listen to uploaded media before approval. No automated assurance of compliance.

## Not yet implemented / production blockers

Native Android/iOS builds, adaptive streaming and transcoding, scalable database/object storage, automatic audio moderation, robust content safety, private messaging, stories, video editing/recording, algorithmic ranking, playlists, live classes/streams, assignments/quizzes/certificates, multilingual UI, notifications, ad manager, payments, revenue sharing, advanced identity verification and revocation, institution credential verification, formal appeals, minors' accounts, full privacy/legal workflows, backup and recovery, and security/load testing. Course text and page/group metadata are not yet included in the moderation queue. No public deployment until those safety and operational gaps are addressed. Upload format checks are basic signatures, not full media inspection. Direct links require an account and the post to be visible in the current feed. PWA installation behavior varies by browser and has not been device-tested.

Backend integration test passed in Node.js 22.16.0. JavaScript syntax checks passed. Automated visual/browser interaction testing could not complete because the browser environment blocked local navigation; manual desktop/mobile checks are still required. The design uses emerald/teal, indigo and violet gradients as provisional colors, not a final brand identity.

## Next milestone

Complete the core media pipeline, music screening/review workflow and content safeguards; add real channel management, playlists and a production-ready Shorts experience. Build native apps against the same backend after establishing a stable API and production architecture. SQLite/local disk are development-only; plan migration to PostgreSQL and cloud media delivery before public launch.

## Version 0.2.0 — owner and appearance

Stop the running local server (Control-C) before installing the in-place update. Run the downloaded update command with bash from the existing project folder. It backs up changed source files and the default local SQLite database, then replaces source files only. Existing media and account data are retained. The default data directory is `data/`; if you use a custom DATA_DIR, back it up separately and use the same environment for owner setup and startup.

To designate your existing registered account as the single owner, run `node server.mjs owner 'YOUR_REGISTERED_EMAIL'`, then `npm start`. Sign in with your existing password. No public endpoint can grant the owner role. The legacy local admin command is disabled after an owner is configured. Owner can appoint administrators and moderators; administrators can manage members, while moderators can review posts and reports. A verification badge is separate from access privileges. Verification reviews must be independent. Account suspension revokes sessions and hides account posts, comments and owned spaces from normal discovery; restoration retains content unless separately removed. Admin profile corrections and account actions require a reason and are recorded in the activity log. Content removal is reversible only through future administrative recovery tooling; no hard-delete endpoint is provided. Appearance preferences are stored locally per browser/device.

This remains a private adults-only development preview. No native mobile apps, automated audio screening, production-grade security audit, or independent owner verification workflow yet. Do not expose publicly.

## v0.3.0 — Social networking

- Text/photos/comments publish instantly by default for this private development preview. Owner can switch to manual review in Moderation & verification. All audio/video uploads remain pending until a moderator reviews them for vocal-only compliance. This is a publication policy, not an AI safety classifier.
- The first v0.3 startup publishes the owner's previously pending, unreported text/photo posts. Other old pending posts remain in the queue. Removed/rejected content is not restored.
- Profile pictures and covers, education and optional public location, friends and friend requests, in-app notifications, photo-only 24-hour stories, caption editing, per-post public/followers/only-me audiences, report comments as well as posts. Public means other signed-in users; authorised staff retain moderation access. Expiry hides stories from ordinary viewers; files are retained locally for moderation, not erased after 24 hours.
- Existing accounts and media remain in place; database columns and tables are added on startup. No new account or owner setup is necessary.
- To update: stop the server with Control-C in the existing project terminal, run the v0.3.0 .command updater using bash, then npm start. The installer backs up original code and database to .platform-backups. Keep that directory private.
- Still pending: multi-image posts, video stories, reaction choices, threaded replies, improved cross-content search, profile cropping, automatic audio/image/text safety screening, native apps and production infrastructure. Private adults-only preview; do not publish publicly.

## v0.4.0 — Shorts

Use the Shorts menu to open the dedicated vertical scroll-snap video player. For You, Following, Trending and Latest feeds are backed by SQLite and filter by content category. Only approved, accessible short videos are discoverable; your pending and rejected uploads appear separately. Video is muted initially, with explicit sound and play controls. Likes, comments, saves, creator following, reporting and Not interested are available in the player. Shared post links now open a dedicated post view after sign-in and respect visibility and blocking. The Create short button opens a preselected short-video composer with local video preview. Existing 30 MB upload limits and manual audio/video moderation are unchanged.

The first recommendation model ranks the latest 200 eligible candidates (up to 80 displayed), using recency, engagement, follow relationships, previous category completions and prior views. It is not a machine-learning model. Unique views and completion signals are deduplicated per account/post; they are browser-reported estimates, not fraud-resistant monetisation metrics. No recording/editor, automated music detection, duration enforcement, cloud transcoding, adaptive streaming or native applications yet. This is a local adults-only development preview. Run `npm test` for four backend integration tests. The update adds tables without deleting existing records.

## v0.5.0 — Watch, channels and playlists

- Watch has Discover, Subscriptions and History filters, title/content search and categories. Video tiles use theme-aware gradient artwork (not generated video thumbnails). The full player supports browser-native controls, related videos and playback resume. Progress and unique viewing signals are preliminary and are not monetisation metrics. Watch history is private and can be cleared independently of aggregate view counts.
- Channels have dedicated pages, editable names/descriptions, video uploads, subscriber counts and public playlists of their own published public videos. Personal playlists are private. Existing channel memberships are preserved as subscriptions. Channel verification reflects the owner's existing badge; it is not separate channel credential verification.
- Audio/video submissions still require moderation; no instrumental music library. Uploads remain 30 MB and no transcoding/CDN is included. Adaptive streaming, thumbnails, advanced analytics, native apps, and automatic music screening remain upcoming. Only for local adult development testing.
- Tests: `npm test` runs five API integration suites. Node.js 24 recommended. Stop the local server before installing the v0.5.0 update; it expects v0.4.0 and preserves the data directory and owner credentials. Browser playback/layout requires on-device verification.

## v0.6.0 — Vocal audio library

The Listen area now provides discover/following/saved/history filters, text search, category filters, title-based audio upload, private audio playlists and a persistent player with seek, speed, next/previous, auto-advance and a sleep timer. Playback can continue as users navigate within the web app; device background or locked-screen playback is browser-dependent. History is private, can be cleared, and resumes at the stored position where supported. Media uploads are still limited to 30 MB (MP3, WAV, OGG). No music library or instrumental tracks are provided. Audio and video must still be manually reviewed; the moderation UI asks reviewers to confirm they have reviewed the recording. This is not an automated music classifier. No preloaded recitation library is bundled; users upload original or authorised content. Six integration tests cover the existing platform and the audio library. Browser/device playback needs manual verification. Stop the server before applying the v0.6 installer, then run `npm start` and keep the terminal running.

## v0.7.0 — Pages, Groups & Communities

- Pages and public/private groups now have searchable directories and dedicated community screens. Existing groups remain public until their owner changes privacy. Private groups are discoverable by name/description/rules, but posts, media, events and member lists are restricted to approved members (platform moderation staff retain administrative review access, and uploaders retain access to their own files). Private groups cannot become public in this release to avoid exposing historical posts.
- Follow pages, join public groups, request private group membership, approve/decline requests, leave/remove members, and appoint community admins. Page followers cannot publish unless made administrators. Community admins cannot change ownership or appoint other admins. Owners may restrict group publishing to admins. Posts are attributed to individual authors, not a separate page identity.
- Community guidelines, pinned posts, event scheduling, cancellation and RSVP. Events are announcements only, not live-streaming rooms or paid tickets. No new audio/video moderation bypass. Text/photos still follow the existing platform publication setting.
- All seven API test cases cover existing features and new community permission paths. Browser UI requires local testing; pagination, cover uploads, invites, group banning and dedicated page verification remain future work. Private development preview, adults only.

## v0.8.0 — Messaging & Communication

- Messages inbox with private friend-to-friend chats and fixed-member group conversations (up to 20 members). Only accepted friends may be selected when starting a chat. Members can leave groups; blocking restricts access and prevents new messages in a blocked direct conversation. Group access is also restricted for members with a block relationship to a current or former group participant. There is no unrestricted staff access to chat threads.
- Text messages, unread counts, read position, message removal by the sender, paginated history, and polling while the web app is open (4 seconds in the inbox, 15 seconds for other screens' unread indicator). No WebSocket server, typing indicators, delivery receipts or push notifications yet. Group membership is fixed at creation; adding participants later is not supported.
- Vocal-only MP3/WAV/OGG voice-file attachments (up to 10 MB), explicit policy confirmation, private authorized streaming with range support. Direct microphone recording and automatic music screening are not implemented; vocal-only compliance depends on users and reported-message review. Public audio/video still requires moderation.
- Participants can report individual messages. Staff can see reported messages only through Message reports, review reported audio while the report is open, remove or dismiss, and record an audit entry. Private messages are not end-to-end encrypted and removed messages remain in restricted storage; data retention and encryption require production work. Local adults-only development preview.
- Eight backend integration tests. UI and actual playback require browser/device confirmation. Stop the server before running the update, then use `bash ~/Downloads/Islamic-Platform-Update-v0.8.0.command && npm start` from the project folder.

## v0.9.0 — Islamic Education Platform
- Learn: Discover, My learning and My teaching, with course search, enrollment and progress. Only independently verified Teachers, Scholars and Institutions can publish courses. The owner role alone does not confer scholarly credentials.
- Course instructors add written lessons/study notes, assignments, quizzes (up to five questions through the UI), and scheduled classes; enrolled students submit written work privately. Teachers grade with feedback and mark attendance after a scheduled session starts. Quizzes are scored on the server; correct choices are not returned to students. Repeated attempts retain the best score.
- Completion certificate: all lessons marked complete, every assignment graded at least 50%, each quiz at least 70%. Attendance is recorded separately, not a certificate prerequisite. Certificate is a snapshot of completion, not an accredited credential; browser Print / Save as PDF. No public certificate verification or revocation in this release.
- Course management for owners/admins: pause and restore courses with reason and audit trail. Paused courses cannot be accessed through the education/lesson endpoints. The private preview remains adults-only. Actual video classrooms, PDF/file attachments, paid courses and automated music detection are not implemented yet.
- Install from the existing v0.8.0 project after Control+C: `bash ~/Downloads/Islamic-Platform-Update-v0.9.0.command && npm start`. Node 22.13+ (24 recommended). Nine backend integration tests. UI/browser testing remains separate.

## v0.10 — Live gatherings (private development preview)

Open **Live**. Owners and verified eligible creators/educators may schedule a session; only the verified course owner may create a course-restricted session. Choose a category and agree to the vocal-only policy. Select the scheduled room and start the camera and microphone. In a separate signed-in browser profile, select the live room and join. Course-only broadcasts are restricted to enrolled learners. A maximum of four viewers per room is enforced. Hosts may toggle camera/mic, remove viewers/questions and end the broadcast. Viewers can ask text questions and report a broadcast or question. Staff can stop a live session or resolve reports in **Live moderation**. Leaving the host screen ends the session; disconnected sessions expire after about 30 seconds of missing heartbeat on subsequent requests. Sessions do not resume after server restart.

This is a peer-to-peer WebRTC implementation with authenticated HTTP signaling, not a production streaming service. Test on localhost using two distinct browser profiles; camera permission and WebRTC are required. No STUN/TURN, SFU, recording, replay, guest microphones, automatic music detection, or cross-network reliability is provided. Peers may see connection IP addresses. Live content is not automatically screened; the host attestation and report controls do not guarantee vocal-only compliance. Do not expose this to public users until dedicated media infrastructure, enforceable server-side controls, child safeguarding, and browser/device testing are complete. Backend tests exercise authorization, SDP exchange and room lifecycle, not actual audiovisual delivery. The app remains an adults-only private preview.

## v0.11 — Creator Studio and commercial preview
Creator Studio shows database-backed aggregate post, follow, like, comment and video-view counts. It is not fraud-resistant advertising analytics. Members may apply for the creator programme, and only the owner can approve or reject applications and campaigns or settle simulated orders/payouts. Financial records use integer INR paise. Proposed test premium price is INR 99; simulated course proceeds allocate 80% to the instructor and 20% to the platform. These are illustrative defaults, not approved commercial terms. Approved verified instructors may set a test course offer (zero removes it). The Business centre creates simulated orders; no card, bank or payment details are collected. Existing free access is unchanged; no subscription benefits, ad serving, actual payment processing or cash payouts are enabled. Payout requests reserve available simulated balances and rejected requests release them. All owner decisions are audited. Keep test records separate from any future production ledger.

Upgrade: stop the server, then run `bash ~/Downloads/Islamic-Platform-Update-v0.11.0.command && npm start` from the existing v0.10 project directory. Node 22.13+ (24 recommended). Installer backs up source and SQLite database; media remains untouched. `npm test` exercises backend and permissions; browser UI requires local confirmation. This remains a private adults-only development preview.

## v0.12 private cloud staging
See `deploy/README.md` for the VPS/systemd staging, SSH tunnel, health check and verified backup/restore workflow. Local startup remains `npm start`. Stop the server before backing up. Production-scale PostgreSQL, cloud media, CDN streaming, queue workers and TURN/SFU are still pending; this release is deliberately not a public deployment. Do not commit personal data, backups or secrets. A single process holds an exclusive data-directory lock; a crash may require operator review of a stale lock before restarting. Nightly backup timer templates stop staging briefly and must be validated before activation.

### 0.12.1 — full-interface theme refinement
All eight palettes now theme the canvas, rails, panels, forms, dialogs, navigation and media UI in dark and light modes. Hover effects and focus rings use palette-specific colours; reduced motion is respected. No database migrations. Asset versions and preview footer updated.

## v0.13.0 — Android/iOS hybrid development foundation

The `mobile/` directory is a React Native + Expo SDK 54 project with a native gradient header and bottom navigation, safe-area handling, theme synchronisation, and the existing web application screens in an origin-restricted WebView. No account or database duplication. See `mobile/README.md` for simulator, dependency installation, staging and device testing instructions. Keep `npm start` running in terminal 1 and run `npm run mobile:install && npm run mobile:ios` (Xcode simulator) or `npm run mobile:install && npm run mobile:android` (Android Studio emulator) in terminal 2. Only one platform initially. Native module installation/build/device playback have not been verified here. This is an internal preview, not a public store release or fully native media client. No native push notifications or native camera implementation is added by this release.

### v0.13.1 — Get the App
The login page, desktop sidebar and mobile browser menu link to `/install.html`. On a reachable HTTPS deployment, Android Chrome and iOS Safari users can install the web app to the home screen. The local loopback server is not reachable from other devices. Web installation is not a native binary. Only the owner may publish official store links, an Expo Android beta build page or a TestFlight invitation. Blank links stay hidden. Link validation is not a guarantee of build availability; verify the actual releases before saving links. No signed native binaries are bundled.

`mobile/eas.json` prepares cloud build profiles. Set up an Expo project/account and configure `EXPO_PUBLIC_PLATFORM_ORIGIN` in the EAS preview or production environment before requesting builds. Choose permanent identifiers and brand before store submission. The Android beta profile generates an APK; iOS beta is a store-distribution build for TestFlight and needs Apple signing. These profiles have not been built or submitted. Do not use this private adults-only preview as a public service before security, moderation, scalability and store review requirements are met.

### v0.13.2 — App download design
Theme-adaptive download promotion with CSS device illustrations, Android/iOS/web icons, clear installation CTA and refreshed download page. Release links and PWA behavior unchanged. Native builds remain pending.

### v0.13.3 — Official mobile download options
The install page always shows Google Play, Apple App Store, and direct Android APK options; unreleased options have no active link. Expo beta and TestFlight remain separate. Web installation is an optional secondary section. The owner can save an HTTPS direct .apk URL in addition to existing store/beta settings. Only use a tested signed APK from a trusted release host; the server validates URL form, not the binary or signature. No native build or store publication is included.
