package MYPRO_PACKAGE.podcast

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.os.Build
import expo.modules.notifications.notifications.model.Notification as ExpoNotification
import expo.modules.notifications.notifications.model.NotificationAction
import expo.modules.notifications.notifications.model.NotificationBehavior
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate
import org.json.JSONObject

/**
 * Decorates Expo's built notification, never posts another copy. The request,
 * pending intents, receipt, identifier, scheduling and sound behavior are retained.
 * If the decorator fails, return the original Expo notification.
 */
class NativeNotificationPresentation(private val ctx: Context) : ExpoPresentationDelegate(ctx) {
  private data class Design(val key: String,val label:String,val color:Int,val symbol:String)
  private fun design(d:JSONObject, subtitle:String?):Design {
    val kind=d.optString("presentation_kind",d.optString("kind"))
    val route=d.optString("deeplink",d.optString("hash"))
    fun item(key:String,label:String,color:String,symbol:String)=Design(key,label,Color.parseColor(color),symbol)
    return when {
      kind=="ledger_nudge" && d.optString("ledger_direction")=="in" -> item("receivable","Money to receive","#8ED9B4","↙")
      kind=="ledger_nudge" -> item("payable","Payment reminder","#F4A6C9","₹")
      kind=="habit_nudge" -> item("habits","Habit","#75C9A3","✓")
      kind=="calendar" || route.startsWith("/calendar") || route.startsWith("calendar") || subtitle=="Calendar" -> item("calendar","Calendar","#7BAAF7","▦")
      kind=="medication" || kind.startsWith("health") || route.startsWith("/health") -> item("health","Health","#F58C8C","+")
      kind=="podcast" -> item("podcasts","Podcast","#F4B36C","♫")
      kind=="reading" -> item("reading","Reading","#65CFCF","▤")
      kind=="pulse:email" || kind=="email_alert" -> item("email","Email","#80B4DC","✉")
      kind.startsWith("brief") || kind in listOf("pulse:morning","pulse:evening","pulse:weekly") || subtitle=="Brief" -> item("brief","Brief","#E4C578","☀")
      kind.startsWith("pulse:") || kind=="schedule_result" || kind=="nudge" -> item("assistant","MyPro assistant","#A5A6F6","✦")
      kind in listOf("schedule","reminder") || d.optString("owner").startsWith("mypro:schedule") || d.optString("owner")=="mypro:snooze" || subtitle=="Reminder" -> item("schedule","Reminder","#B69AF5","◷")
      else -> item("general","MyPro","#A2A2AD","●")
    }
  }
  override suspend fun createNotification(notification: ExpoNotification, notificationBehavior: NotificationBehavior?): Notification {
    val original=super.createNotification(notification,notificationBehavior)
    if(Build.VERSION.SDK_INT<24)return original
    try {
      val request=notification.notificationRequest
      val content=request.content
      val data=content.body ?: JSONObject()
      val style=design(data,content.subText)
      val b=Notification.Builder.recoverBuilder(ctx,original)
      b.setColor(style.color).setSubText(style.label)
      try { b.setSmallIcon(Icon.createWithBitmap(icon(style,true))).setLargeIcon(icon(style,false)) } catch (_:Exception) {}
      if(Build.VERSION.SDK_INT>=26) {
        val channel=channelFor(original.channelId,style)
        if(channel!=null)b.setChannelId(channel)
      }
      // Separate generic public version: Android shows this when sensitive content is hidden.
      val publicBuilder=if(Build.VERSION.SDK_INT>=26)Notification.Builder(ctx,original.channelId) else Notification.Builder(ctx)
      val publicVersion=publicBuilder.setSmallIcon(android.R.drawable.ic_dialog_info)
        .setContentTitle("MyPro · "+style.label).setContentText("Unlock to view details")
        .setVisibility(Notification.VISIBILITY_PUBLIC).build()
      b.setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(publicVersion)
      val title=data.optString("rich_title").takeIf{style.key in listOf("receivable","payable") && it.isNotBlank()} ?: content.title
      if(!title.isNullOrBlank())b.setContentTitle(title)
      val text=content.text.orEmpty()
      b.setStyle(Notification.BigTextStyle().bigText(text))
      if(style.key in listOf("receivable","payable") && data.optString("ledger_amount").isNotBlank()) {
        // Local bitmap, no network, no AI. Failure leaves text and actions intact.
        try {
          val image=ledgerCard(style,data)
          b.setStyle(Notification.BigPictureStyle().bigPicture(image).setSummaryText(text))
        }catch(_:Exception){}
      }else if(style.key=="habits"){
        val max=data.optString("progress_max").toIntOrNull()
        val done=data.optString("progress_done").toIntOrNull()
        if(max!=null&&done!=null&&max in 1..7&&done in 0..max)b.setProgress(max,done,false)
      }
      // Replace only supported action sets, retaining the Expo content intent.
      if(style.key in listOf("schedule","calendar") && (content.categoryId=="event" || data.optString("kind")=="reminder")) {
        b.setActions(action(notification,"mypro_local_snooze","Snooze 10 min",false), action(notification,"open","Open",true))
      }else if(style.key in listOf("receivable","payable") && data.optString("ledger_snooze_token").isNotBlank()) {
        // Recording actual repayment remains an explicit in-app review, not a lock-screen tap.
        b.setActions(action(notification,"mypro_ledger_snooze","Snooze 10 min",false),action(notification,"open","View IOU",true))
      }
      return b.build()
    }catch(_:Exception){return original}
    catch(_:OutOfMemoryError){return original}
  }
  private fun action(n:ExpoNotification,id:String,title:String,foreground:Boolean):Notification.Action =
    Notification.Action.Builder(android.R.drawable.ic_dialog_info,title,NotificationsService.createNotificationResponseIntent(ctx,n,NotificationAction(id,title,foreground))).build()

  /** First creation inherits the previous channel settings; never bypass a blocked legacy channel. */
  private fun channelFor(baseId:String?,style:Design):String? {
    if(Build.VERSION.SDK_INT<26 || baseId==null)return null
    val m=ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val base=m.getNotificationChannel(baseId)?:return null
    if(base.importance==NotificationManager.IMPORTANCE_NONE)return null
    val id="mypro_"+baseId+"_"+style.key
    if(m.getNotificationChannel(id)==null){
      val channel=NotificationChannel(id,style.label,base.importance)
      channel.description="MyPro "+style.label.lowercase()+" notifications"
      channel.setSound(base.sound,base.audioAttributes)
      channel.enableVibration(base.shouldVibrate())
      base.vibrationPattern?.let{channel.vibrationPattern=it}
      channel.setShowBadge(base.canShowBadge())
      channel.lockscreenVisibility=Notification.VISIBILITY_PRIVATE
      channel.enableLights(base.shouldShowLights())
      channel.lightColor=style.color
      m.createNotificationChannel(channel)
    }
    return if(m.getNotificationChannel(id)!=null)id else null
  }
  private fun icon(style:Design,mask:Boolean):Bitmap{
    val b=Bitmap.createBitmap(96,96,Bitmap.Config.ARGB_8888)
    val c=Canvas(b);val p=Paint(Paint.ANTI_ALIAS_FLAG)
    if(!mask){p.color=style.color;c.drawRoundRect(0f,0f,96f,96f,21f,21f,p)}
    p.color=if(mask)Color.WHITE else Color.rgb(22,22,26)
    p.textAlign=Paint.Align.CENTER;p.textSize=64f;p.typeface=Typeface.DEFAULT_BOLD
    c.drawText(style.symbol,48f,48f-(p.ascent()+p.descent())/2,p)
    return b
  }
  private fun ledgerCard(style:Design,data:JSONObject):Bitmap{
    val b=Bitmap.createBitmap(720,320,Bitmap.Config.ARGB_8888); val c=Canvas(b)
    c.drawColor(style.color)
    val p=Paint(Paint.ANTI_ALIAS_FLAG); p.color=Color.rgb(24,22,27)
    fun line(text:String,size:Float,y:Float,bold:Boolean=false){
      p.typeface=if(bold)Typeface.DEFAULT_BOLD else Typeface.DEFAULT;p.textSize=size
      if(p.measureText(text)>652)p.textSize*=652/p.measureText(text)
      c.drawText(text,34f,y,p)
    }
    line(if(style.key=="receivable")"Money to receive" else "Payment due",32f,55f)
    line(data.optString("ledger_amount"),88f,163f,true)
    line(data.optString("ledger_person"),39f,230f,true)
    line(data.optString("ledger_due").let{if(it=="overdue")"Overdue" else "Due "+it},28f,282f)
    return b
  }
}
