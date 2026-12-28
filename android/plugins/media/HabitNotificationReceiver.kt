package MYPRO_PACKAGE.podcast

import android.content.Context
import android.content.Intent
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.util.Log
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.interfaces.PresentationDelegate
import expo.modules.notifications.notifications.model.NotificationContent
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.triggers.TimeIntervalTrigger
import expo.modules.notifications.notifications.model.Notification as ExpoNotification
import org.json.JSONObject
import java.net.URL
import javax.net.ssl.HttpsURLConnection

/**
 * Expo SDK 52 routes notification actions to its designated receiver. The
 * inherited receiver runs handleIntent on a goAsync worker thread; no Activity,
 * JS runtime, or WebView login is needed for a signed habit action.
 */
class HabitNotificationReceiver : NotificationsService() {
  override fun getPresentationDelegate(context: Context): PresentationDelegate = NativeNotificationPresentation(context)

  override fun onReceiveNotification(context: Context, intent: Intent) {
    super.onReceiveNotification(context,intent)
    try {
      @Suppress("DEPRECATION")
      val notification = intent.getParcelableExtra<ExpoNotification>(NotificationsService.NOTIFICATION_KEY)
      val data = notification?.notificationRequest?.content?.body ?: return
      val url = URL(data.optString("receipt_url"))
      require(url.protocol == "https" && url.path == "/api/v1/internal/habit-action/receipt")
      val token = data.optString("receipt_token")
      require(token.isNotBlank() && token.length <= 250)
      val connection = url.openConnection() as HttpsURLConnection
      try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 3000
        connection.readTimeout = 4000
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(JSONObject().put("token",token).toString().toByteArray(Charsets.UTF_8)) }
        connection.responseCode
      } finally { connection.disconnect() }
    } catch (_: Exception) { /* An absent acknowledgement is not proof of failure. */ }
  }
  override fun onReceiveNotificationResponse(context: Context, intent: Intent) {
    val response = NotificationsService.getNotificationResponseFromBroadcastIntent(intent)
    val data = response.notification.notificationRequest.content.body
    val action = response.actionIdentifier
    if(data!=null && action=="mypro_local_snooze") {
      val request=response.notification.notificationRequest
      try {
        val content=request.content
        require(content.categoryId=="event" || data.optString("kind")=="reminder")
        val snoozed=JSONObject(data.toString()).put("owner","mypro:snooze")
        for(key in listOf("receipt_token","receipt_url","action_token","action_url"))snoozed.remove(key)
        val id=request.identifier+":native-snooze"
        val scheduling=getSchedulingDelegate(context)
        if(scheduling.getScheduledNotification(id)==null){
          val copy=NotificationContent.Builder().setTitle(content.title).setText(content.text)
            .setSubtitle("Reminder").setCategoryId("event").setAutoDismiss(true).setBody(snoozed).build()
          scheduling.scheduleNotification(NotificationRequest(id,copy,TimeIntervalTrigger(request.trigger?.getNotificationChannel()?:"reminders",600L,false)))
        }
        getPresentationDelegate(context).dismissNotifications(listOf(request.identifier))
      }catch(_:Exception){actionFailed(context,"Could not snooze this reminder. Open MyPro and try again.")}
      return
    }
    if(data!=null && action=="mypro_ledger_snooze"){
      try {
        require(data.optString("kind")=="ledger_nudge")
        val url=URL(data.optString("ledger_snooze_url"))
        require(url.protocol=="https"&&url.path=="/api/v1/internal/habit-action/ledger-snooze")
        val token=data.optString("ledger_snooze_token")
        require(token.isNotBlank()&&token.length<=200)
        val conn=url.openConnection() as HttpsURLConnection
        try {
          conn.instanceFollowRedirects=false;conn.connectTimeout=3000;conn.readTimeout=4000
          conn.requestMethod="POST";conn.doOutput=true;conn.setRequestProperty("Content-Type","application/json")
          conn.outputStream.use{it.write(JSONObject().put("token",token).toString().toByteArray(Charsets.UTF_8))}
          require(conn.responseCode in 200..299)
        }finally{conn.disconnect()}
        getPresentationDelegate(context).dismissNotifications(listOf(response.notification.notificationRequest.identifier))
      }catch(_:Exception){actionFailed(context,"Could not snooze this payment reminder. Open Ledger and try again.")}
      return
    }
    if (data == null || data.optString("kind") != "habit_nudge" || action !in listOf("done", "snooze")) {
      super.onReceiveNotificationResponse(context, intent)
      return
    }
    var success = false
    try {
      val url = URL(data.optString("action_url"))
      require(url.protocol == "https" && url.path == "/api/v1/internal/habit-action")
      val token = data.optString("action_token")
      require(token.isNotBlank() && token.length <= 200)
      val connection = url.openConnection() as HttpsURLConnection
      try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 3000
        connection.readTimeout = 4000
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        val body = JSONObject().put("token", token).put("action", action).toString()
        connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        success = connection.responseCode in 200..299
      } finally { connection.disconnect() }
    } catch (_: Exception) {
      // Never log a capability or imply a successful mutation on a network error.
      Log.w("MyProHabit", "Background action did not receive confirmation")
    }
    if(success) getPresentationDelegate(context).dismissNotifications(listOf(response.notification.notificationRequest.identifier))
    if (!success) actionFailed(context,"Open MyPro to check your habit and retry.")
  }
  private fun actionFailed(context:Context,message:String) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
      val pending = launch?.let { PendingIntent.getActivity(context, 991, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE) }
      val icon = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
      val notice = Notification.Builder(context, "reminders")
        .setSmallIcon(if (icon != 0) icon else android.R.drawable.ic_dialog_info)
        .setContentTitle("MyPro · Action not confirmed")
        .setContentText(message)
        .setAutoCancel(true)
      if (pending != null) notice.setContentIntent(pending)
      try { manager.notify(991, notice.build()) } catch (_: Exception) {}
  }
}
