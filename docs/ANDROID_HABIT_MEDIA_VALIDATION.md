# Android habit reminders and podcast transport

## Diagnosis before change

- Android's default entrypoint (android/App.tsx) loads ShellApp, a React Native Expo WebView around the hosted frontend. The same repository supports browser and installed PWA usage separately; a legacy native UI is an opt-in build flag.
- Habit reminder rows were intentionally isolated from calendar/schedule occurrences. Native armUpcoming therefore never scheduled them. They depended on the agent's minute sweep, an enabled clock, registered Web Push/Expo devices and gateways. The sweep queried the profile timezone but returned a constant Asia/Kolkata. Explicit habit toggles entered the automatic AI quota/quiet-hour policy, which could suppress the reminder. Acknowledging the toggle did not verify notification permission or registration.
- Habit push data had no specific habit route in the browser, and the service worker did not expose habit actions. Expo's existing habit category had Done/Open but not one-hour snooze.
- The player already had HTML audio for downloaded RSS and a browser Media Session hook, but there was no native media playback foreground service in the WebView wrapper. The hook also tried to manage the cross-origin YouTube iframe. A browser media session is not a substitute for the native Android session.

## Design

- Native Expo OS alarms use one stable key per habit/local date, with up to seven days armed from the current server snapshot. Edits, completion, removal, foregrounding, and sign-out reconcile/cancel alarms. Existing unchanged alarms are retained. Exact-alarm and notification/channel permission warnings are explicit. Registration advertises exact armed keys to suppress duplicate Expo push to that device.
- The server remains responsible for Web Push and later native pushes, uses stored profile timezone, and rechecks enabled/archived/cadence/completed/day/time before fan-out. Explicit habit alarms bypass the automatic AI-only quota; the unique notification job occurrence key still deduplicates delivery. An explicit Snooze is a distinct one-hour occurrence, once per day. The app uses the profile timezone (with an explicit choice to store the device timezone if different).
- The notification's short title, body, icon and badge are rendered by Android/Chromium. Native and web Mark done and Snooze work by launching the authenticated app from a cold start; they are not silent background writes. Native Snooze arms the OS when it can read current state; the web fallback queues a durable job. Stale dates cannot mark a previous day.
- Browser RSS plays an HTML audio element with Media Session. Android wrapper 1.1 uses a native foreground MediaPlayer/MediaSession service. Downloaded bytes are copied in bounded chunks to app-private temporary storage, not fetched from YouTube; the playback copy is deleted on stop/replacement. Official HTTPS RSS can also stream. YouTube is not controlled by this session.
- A native local alarm uses the most recent synced state, so it cannot know about completion or edits on another device while offline. Without configured push it must be refreshed at least weekly. Exact delivery additionally depends on Android permission/Doze/OEM policy; explicitly force-stopping the app is different from closing/swiping it away. A gateway acceptance is not evidence that a phone displayed a notification.

## Release and physical test checklist

No database migration is necessary; the existing notification_jobs and profile timezone columns are used. Deploy core and agent together with the frontend, rebuild and install the APK. Verify SCHEDULER_ENABLED on one agent, configured Expo FCM / Web Push keys and registration if using push.

1. On a real Android phone, allow MyPro Notifications, the Reminders channel and Alarms & reminders. Open a daily habit that is due and not done. Save a time two minutes in the future. Check displayed next time and timezone. Swipe the app away (not force-stop), lock the phone and record arrival time. Repeat with notification permission denied; verify clear warning. Mark a habit done before its scheduled minute; ensure no reminder. Test moving a past time to two minutes ahead and a custom off-day.
2. Tap notification body, verify habit detail. On a cold app, tap Mark done, verify the server log. On another notification, tap Snooze 1h, verify one new alert after one hour if still due today. Mark done before snooze and verify cancellation. Test native and browser push separately.
3. Play an official RSS episode and a downloaded episode (including airplane mode for downloaded). Minimize, lock; observe lock-screen and notification shade title/artwork, play/pause, -15/+15 seconds and seek. Confirm audio continues while locked. Test headset unplug/audio focus and stopping via notification. Open a YouTube episode and verify RSS guidance, with no custom background playback.
4. Check that the new APK reports shell version 1.1; older APKs cannot acquire the native media service through a web update alone.

## Verification status

Local automated suites and Expo prebuild were run; the real-device checks require the phone. The workspace does not expose ADB, an Android SDK or a physical device. Do not claim device receipt, lock-screen playback, or a compiled release APK until tested.
