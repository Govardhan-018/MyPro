package MYPRO_PACKAGE.podcast

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.os.Build
import android.os.SystemClock
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/** Local presentation samples only. No network, account, Expo or production notification changes. */
class NotificationLabModule(private val ctx: ReactApplicationContext): ReactContextBaseJavaModule(ctx) {
  override fun getName() = "MyProNotificationLab"
  @ReactMethod fun post(mode: String, kind: String, hide: Boolean, promise: Promise) {
    try {
      LabNotifications.post(ctx, mode, kind, hide, true)
      promise.resolve(true)
    } catch (e: Exception) { promise.reject("notification_lab", e) }
  }
}

class NotificationLabReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val mode = intent.getStringExtra("mode") ?: return
    val kind = intent.getStringExtra("kind") ?: return
    val hide = intent.getBooleanExtra("hide", true)
    if (!LabNotifications.valid(mode, kind)) return
    try {
      when (intent.action) {
        "lab:done" -> LabNotifications.done(context, mode, kind)
        "lab:snooze" -> LabNotifications.snooze(context, mode, kind, hide)
        "lab:realert" -> LabNotifications.post(context, mode, kind, hide, false)
      }
    } catch (_: Exception) {
      LabNotifications.feedback(context, "Sample action failed", "Android could not complete the test action.")
    }
  }
}

private object LabNotifications {
  private data class Sample(val title: String, val body: String, val hero: String, val detail: String, val glyph: String, val color: Int)
  private val modes = listOf("A", "B", "C")
  private val kinds = listOf("iou", "habit", "schedule")
  fun valid(mode: String, kind: String) = mode in modes && kind in kinds
  private fun id(mode: String, kind: String) = 810000 + modes.indexOf(mode)*10 + kinds.indexOf(kind)
  private fun manager(ctx: Context) = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  private fun sample(kind: String, hide: Boolean): Sample = when(kind) {
    "iou" -> Sample(if(hide) "💸 Payment due tomorrow" else "💸 Pay Harsha ₹500 tomorrow", if(hide) "Ledger · Open MyPro for details · Sample" else "Ledger · Due tomorrow · Sample", if(hide) "Payment due" else "₹500", if(hide) "Open MyPro for details" else "Pay Harsha · Due tomorrow", "₹", Color.rgb(244,166,201))
    "habit" -> Sample("🌱 Time for Typing", "Habit · 15 minutes · Sample", "15 min", "Typing · Today", "✓", Color.rgb(142,217,180))
    else -> Sample("⏰ Review your notes at 5 PM", "Scheduler · Today · Sample", "5:00 PM", "Review your notes · Today", "◷", Color.rgb(182,154,245))
  }
  private fun channel(ctx: Context, mode: String, kind: String): String {
    val channelId = if(mode=="C") "mypro_lab_$kind" else "mypro_lab_clean"
    if(Build.VERSION.SDK_INT>=26) {
      val label = if(mode=="C") "Design lab · $kind" else "Design lab · A/B"
      val c=NotificationChannel(channelId,label,NotificationManager.IMPORTANCE_DEFAULT)
      c.description="Sample alerts only; does not affect live MyPro reminders."
      c.enableVibration(true)
      c.vibrationPattern=longArrayOf(0,150,100,150)
      c.lockscreenVisibility=Notification.VISIBILITY_PRIVATE
      manager(ctx).createNotificationChannel(c)
      require(manager(ctx).getNotificationChannel(channelId).importance!=NotificationManager.IMPORTANCE_NONE) {"Lab channel is blocked in Android settings"}
    }
    return channelId
  }
  private fun builder(ctx: Context, channel: String): Notification.Builder =
    if(Build.VERSION.SDK_INT>=26) Notification.Builder(ctx,channel) else Notification.Builder(ctx)
  private fun icon(s: Sample, mask: Boolean): Bitmap {
    val b=Bitmap.createBitmap(128,128,Bitmap.Config.ARGB_8888)
    val c=Canvas(b)
    val p=Paint(Paint.ANTI_ALIAS_FLAG)
    if(!mask) { p.color=s.color; c.drawRoundRect(0f,0f,128f,128f,24f,24f,p) }
    p.color=if(mask) Color.WHITE else Color.rgb(23,21,28)
    p.textAlign=Paint.Align.CENTER;p.textSize=84f;p.typeface=Typeface.DEFAULT_BOLD
    c.drawText(s.glyph,64f,64f-(p.ascent()+p.descent())/2,p)
    return b
  }
  private fun picture(s: Sample): Bitmap {
    val b=Bitmap.createBitmap(720,320,Bitmap.Config.ARGB_8888);val c=Canvas(b)
    c.drawColor(s.color)
    val p=Paint(Paint.ANTI_ALIAS_FLAG);p.color=Color.rgb(23,21,28);p.typeface=Typeface.DEFAULT_BOLD;p.textSize=88f
    if(p.measureText(s.hero)>652) p.textSize*=652/p.measureText(s.hero)
    c.drawText(s.hero,34f,155f,p)
    p.typeface=Typeface.DEFAULT;p.textSize=32f;c.drawText(s.detail,34f,230f,p)
    return b
  }
  private fun action(ctx: Context, mode: String, kind: String, hide: Boolean, name: String): PendingIntent {
    val intent=Intent(ctx,NotificationLabReceiver::class.java).setAction("lab:$name")
      .putExtra("mode",mode).putExtra("kind",kind).putExtra("hide",hide)
    return PendingIntent.getBroadcast(ctx,id(mode,kind),intent,PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }
  private fun cancelAlarm(ctx: Context, mode: String, kind: String) {
    val alarm=ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    alarm.cancel(action(ctx,mode,kind,true,"realert"))
  }
  fun post(ctx: Context, mode: String, kind: String, hide: Boolean, reset: Boolean) {
    require(valid(mode,kind)) {"Unknown sample"}
    val m=manager(ctx)
    require(m.areNotificationsEnabled()) {"Notifications are disabled in Android settings"}
    val channel=channel(ctx,mode,kind)
    val s=sample(kind,hide)
    if(reset)cancelAlarm(ctx,mode,kind)
    val n=builder(ctx,channel).setSmallIcon(android.R.drawable.ic_dialog_info)
      .setContentTitle(s.title).setContentText(s.body).setSubText("Design lab · $mode")
      .setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE)
      .setStyle(Notification.BigTextStyle().bigText(s.body))
      .addAction(0,"Done · test",action(ctx,mode,kind,hide,"done"))
      .addAction(0,"Snooze 10 min",action(ctx,mode,kind,hide,"snooze"))
    try { n.setSmallIcon(Icon.createWithBitmap(icon(s,true))).setLargeIcon(icon(s,false)) } catch (_: Exception) {}
    if(mode=="C") {
      n.setColor(s.color)
      if(kind=="habit") n.setProgress(15,5,false).setStyle(Notification.BigTextStyle().bigText("5 of 15 minutes completed · Sample progress"))
      if(kind=="schedule") n.setStyle(Notification.BigTextStyle().bigText("Today at 5 PM\nReview your notes · Scheduled reminder · Sample"))
      val publicVersion=builder(ctx,channel).setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle("MyPro · Sample reminder").setContentText("Unlock to view details").build()
      n.setPublicVersion(publicVersion)
    }
    if(mode=="B" || (mode=="C" && kind=="iou")) {
      try { n.setStyle(Notification.BigPictureStyle().bigPicture(picture(s)).setSummaryText(s.body)) } catch (_: Exception) {}
    }
    try { m.notify("mypro-design-lab",id(mode,kind),n.build()) }
    catch (_: Exception) {
      // A complete text-only retry with functional actions; artwork can never block the sample.
      m.notify("mypro-design-lab",id(mode,kind),builder(ctx,channel)
        .setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle(s.title).setContentText(s.body)
        .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true)
        .addAction(0,"Done · test",action(ctx,mode,kind,hide,"done"))
        .addAction(0,"Snooze 10 min",action(ctx,mode,kind,hide,"snooze")).build())
    }
  }
  fun done(ctx: Context, mode: String, kind: String) {
    cancelAlarm(ctx,mode,kind)
    manager(ctx).cancel("mypro-design-lab",id(mode,kind))
    feedback(ctx,"Done confirmed","Sample action received; no real records changed.")
  }
  fun snooze(ctx: Context, mode: String, kind: String, hide: Boolean) {
    val alarm=ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val at=SystemClock.elapsedRealtime()+600000
    val pending=action(ctx,mode,kind,hide,"realert")
    if(Build.VERSION.SDK_INT<31 || alarm.canScheduleExactAlarms()) alarm.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP,at,pending)
    else alarm.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP,at,pending)
    manager(ctx).cancel("mypro-design-lab",id(mode,kind))
    feedback(ctx,"Sample snoozed","Re-alert scheduled in 10 minutes; Android may delay it.")
  }
  fun feedback(ctx: Context,title: String,body: String) {
    try { manager(ctx).notify("mypro-design-lab-feedback",810099,builder(ctx,channel(ctx,"A","iou")).setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle("MyPro lab · $title").setContentText(body).setAutoCancel(true).build()) }catch (_: Exception){}
  }
}
