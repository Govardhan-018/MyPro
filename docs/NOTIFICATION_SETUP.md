# MyPro notification deployment checklist

## Android FCM
1. Create a Firebase project on Spark; register Android package `com.mypro.app`. Download `google-services.json`.
2. In GitHub Settings → Secrets and variables → Actions, add `GOOGLE_SERVICES_JSON` (the entire JSON file) and `EAS_PROJECT_ID` (Expo project UUID).
3. Link the Expo project (from `android/`, `npx eas-cli login`, `npx eas-cli init` if not linked). Set the same UUID in GitHub.
4. Enable FCM HTTP v1 in Firebase; create a suitable service account key under Firebase Project settings → Service accounts. Upload the private JSON to EAS credentials, Android → Google Service Account → FCM V1. Do not commit it or put it in client env. See https://docs.expo.dev/push-notifications/fcm-credentials/.
5. Run Android APK Actions workflow. Verify Firebase file creation is not skipped; install APK, enable notification permissions and Reminders channel, sign in, refresh diagnostics.

## Web Push and scheduler
- Generate VAPID once: `npx web-push generate-vapid-keys`. Set `WEB_PUSH_PUBLIC_KEY` on mypro-core and mypro-agent; set `WEB_PUSH_PRIVATE_KEY` and `WEB_PUSH_SUBJECT` (mailto:your-email) on mypro-agent only. Re-register browsers after rotating keys.
- Apply migration 0045 using staging first. On mypro-agent set independently generated 32-byte-plus random `NOTIFICATION_CRON_SECRET` and `NOTIFICATION_ACTION_SECRET` (e.g. `openssl rand -hex 32`), and `NOTIFICATION_PUBLIC_URL` to its public HTTPS origin, not internal hostport. CORS_ORIGINS must include frontend's exact origin.
- Set profile timezone Asia/Kolkata. In Supabase Vault create `mypro_notification_url` with agent HTTPS origin plus /api/v1/internal/notification-tick, and `mypro_notification_cron_secret` matching Render's cron secret.
- Run supabase/setup-notification-cron.sql. Verify job runs and agent scheduler status; never print Vault decrypted values.
- Render free compute shared 750 instance hours/month, so continuously running agent can exhaust budget if core also active. Supabase Cron recommends eight concurrent jobs, ten minutes maximum; project/Render suspension or outages break delivery. No free SLA. Existing keepalive can be disabled only after verifying new tick and all unrelated schedules.
- Debug screen Settings → Notifications: Send now, Send in 2 minutes; gateway accepted is not device acknowledgement. Browser acknowledgement follows showNotification; APK acknowledgement means native receiver got the message, not that Android showed it while locked.
- Physical Android tests: app open, background, swipe away (not force-stop), locked, offline then reconnect within one hour, reboot and unlock, battery saver. Test Done and Snooze from shade, exact habit deep link, duplicate prevention, completion before due time. RSS/Downloaded audio lock-screen play/pause, seek, skips; YouTube not supported. Force-stop, long offline, revoked notification permission and OS/vendor throttling can prevent delivery.
