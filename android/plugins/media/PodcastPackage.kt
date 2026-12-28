package MYPRO_PACKAGE.podcast

import android.content.Intent
import android.app.AlarmManager
import android.content.Context
import android.os.Build
import android.provider.Settings
import android.net.Uri
import android.util.Base64
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import java.io.File

class PodcastPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(PodcastModule(context), NotificationLabModule(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

class PodcastModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "MyProPodcast"
  private val directory = File(ctx.cacheDir, "podcast-playback").apply { mkdirs() }
  private fun file(id: String): File {
    require(id.matches(Regex("[a-zA-Z0-9_-]{1,80}")))
    return File(directory, "$id.audio")
  }
  init {
    PodcastService.report = { id, ready, playing, ended, position, duration, error, stopped ->
      val map = Arguments.createMap().apply {
        putString("id",id); putBoolean("ready",ready); putBoolean("playing",playing)
        putBoolean("ended",ended); putDouble("currentTime",position/1000.0); putDouble("duration",duration/1000.0)
        putString("error",error); putBoolean("stopped",stopped)
      }
      if(ctx.hasActiveReactInstance()) ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("MyProPodcastState",map)
    }
  }
  @ReactMethod fun exactAlarmAllowed(promise:Promise){
    val alarm=ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    promise.resolve(Build.VERSION.SDK_INT<31 || alarm.canScheduleExactAlarms())
  }
  @ReactMethod fun openExactAlarmSettings(promise:Promise){
    try {
      if(Build.VERSION.SDK_INT>=31)ctx.startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,Uri.parse("package:"+ctx.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      promise.resolve(true)
    }catch(e:Exception){promise.reject("alarm_settings",e)}
  }
  @ReactMethod fun addListener(name: String) {}
  @ReactMethod fun removeListeners(count: Int) {}
  @ReactMethod fun chunk(id: String, data: String, first: Boolean, promise: Promise) {
    try {
      val f=file(id)
      if(first) {
        // Only temporary playback copies, never the user's IndexedDB download.
        directory.listFiles()?.filter { it.name!=f.name && it.lastModified()<System.currentTimeMillis()-86400000 }?.forEach { it.delete() }
        f.delete()
      }
      val bytes=Base64.decode(data,Base64.NO_WRAP)
      require(bytes.size<=262144 && f.length()+bytes.size<=512L*1024*1024)
      f.appendBytes(bytes); promise.resolve(true)
    } catch(e: Exception) { promise.reject("audio_copy",e) }
  }
  @ReactMethod fun command(action:String, id:String, args:ReadableMap, promise:Promise) {
    try {
      val intent=Intent(ctx,PodcastService::class.java).setAction(action).putExtra("id",id)
      if(action=="play-source") {
        val source=args.getString("source") ?: ""
        val url=if(source=="download") file(id).also { require(it.exists() && it.length()>0) }.absolutePath else {
          val u=android.net.Uri.parse(source)
          require(u.scheme=="https" && u.host!=null && u.userInfo==null && !u.host!!.matches(Regex("(?i)(.*\\.)?(youtube\\.com|youtu\\.be|googlevideo\\.com|youtube-nocookie\\.com)")))
          source
        }
        intent.putExtra("source",url).putExtra("title",args.getString("title")).putExtra("artist",args.getString("artist"))
          .putExtra("artwork",args.getString("artwork")).putExtra("position",args.getDouble("position")).putExtra("rate",args.getDouble("rate")).putExtra("volume",args.getDouble("volume"))
        androidx.core.content.ContextCompat.startForegroundService(ctx,intent)
      } else if(PodcastService.activeId==id) {
        if(args.hasKey("value"))intent.putExtra("value",args.getDouble("value"))
        ctx.startService(intent)
      }
      else if(action=="stop")file(id).delete()
      promise.resolve(true)
    } catch(e:Exception) { promise.reject("podcast_command",e) }
  }
}
