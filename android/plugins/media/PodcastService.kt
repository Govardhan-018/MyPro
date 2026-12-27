package MYPRO_PACKAGE.podcast

import android.app.*
import android.content.*
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.*
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.*
import android.net.Uri
import android.view.KeyEvent

/** Owns the actual RSS audio and Android MediaSession, independent of WebView lifecycle. */
class PodcastService : Service() {
  companion object {
    @Volatile var activeId: String? = null
    @Volatile var report: ((String,Boolean,Boolean,Boolean,Int,Int,String?,Boolean)->Unit)? = null
    private const val NOTIFICATION=7821
    private const val CHANNEL="podcast_playback"
  }
  private var player:MediaPlayer?=null
  private var playbackFile:java.io.File?=null
  private lateinit var session:MediaSession
  private val handler=Handler(Looper.getMainLooper())
  private var ready=false
  private var ended=false
  private var rate=1f
  private var volume=1f
  private var title="Podcast"
  private var artist=""
  private var art:Bitmap?=null
  private var requestedPlay=false
  private var foreground=false
  private val audio by lazy { getSystemService(AUDIO_SERVICE) as AudioManager }
  private var focusRequest:AudioFocusRequest?=null
  private val focusListener=AudioManager.OnAudioFocusChangeListener { change ->
    if(change==AudioManager.AUDIOFOCUS_LOSS || change==AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) pause()
    if(change==AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) player?.setVolume(volume*.2f,volume*.2f)
    if(change==AudioManager.AUDIOFOCUS_GAIN) player?.setVolume(volume,volume)
  }
  private val noisy=object:BroadcastReceiver(){override fun onReceive(c:Context?,i:Intent?){pause()}}
  private val tick=object:Runnable{override fun run(){publish(false);handler.postDelayed(this,1000)}}
  override fun onCreate(){
    super.onCreate()
    if(Build.VERSION.SDK_INT>=26)(getSystemService(NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(NotificationChannel(CHANNEL,"Podcast playback",NotificationManager.IMPORTANCE_LOW))
    session=MediaSession(this,"MyProPodcast")
    session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS or MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS)
    session.setCallback(object:MediaSession.Callback(){
      override fun onPlay(){play()}
      override fun onPause(){pause()}
      override fun onSeekTo(pos:Long){seek(pos.toInt())}
      override fun onRewind(){skip(-15000)}
      override fun onFastForward(){skip(15000)}
      override fun onStop(){stopSelf()}
      override fun onCustomAction(action:String?,extras:Bundle?){when(action){"back15"->skip(-15000);"forward15"->skip(15000)}}
      override fun onSkipToPrevious(){skip(-15000)}
      override fun onSkipToNext(){skip(15000)}
    })
    session.isActive=true
    val filter=IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
    if(Build.VERSION.SDK_INT>=33)registerReceiver(noisy,filter,Context.RECEIVER_NOT_EXPORTED) else registerReceiver(noisy,filter)
    handler.post(tick)
  }
  override fun onBind(intent:Intent?):IBinder?=null
  override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int{
    val action=intent?.action ?: return START_NOT_STICKY
    val id=intent.getStringExtra("id")
    if(action=="play-source"){
      activeId=id
      title=intent.getStringExtra("title")?:"Podcast";artist=intent.getStringExtra("artist")?:""
      art=null; rate=intent.getDoubleExtra("rate",1.0).toFloat().coerceIn(.5f,3f)
      volume=intent.getDoubleExtra("volume",1.0).toFloat().coerceIn(0f,1f)
      ready=false;ended=false;requestedPlay=true
      foreground=true;startForeground(NOTIFICATION,notification())
      metadata()
      val artwork=intent.getStringExtra("artwork")
      if(!artwork.isNullOrBlank() && artwork.startsWith("https://")){
        Thread{
          val bitmap=try{
            val c=java.net.URL(artwork).openConnection().apply{connectTimeout=4000;readTimeout=4000}
            c.getInputStream().use{BitmapFactory.decodeStream(it)}
          }catch(e:Exception){null}
          handler.post{if(activeId==id && bitmap!=null){art=bitmap;metadata();publish(true)}}
        }.start()
      }
      player?.release();player=null
      playbackFile?.delete();playbackFile=null
      try{
        val m=MediaPlayer();player=m
        m.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        m.setWakeMode(applicationContext,PowerManager.PARTIAL_WAKE_LOCK)
        val source=requireNotNull(intent.getStringExtra("source"))
        if(source.startsWith(java.io.File(cacheDir,"podcast-playback").absolutePath+"/"))playbackFile=java.io.File(source)
        m.setDataSource(source)
        m.setOnPreparedListener{
          if(player!==m)return@setOnPreparedListener
          ready=true
          seek((intent.getDoubleExtra("position",0.0)*1000).toInt())
          metadata()
          if(requestedPlay)play() else publish(true)
        }
        m.setOnCompletionListener{ended=true;requestedPlay=false;abandonFocus();publish(true)}
        m.setOnErrorListener{_,_,_->failure("Audio could not be played.");true}
        m.prepareAsync()
      }catch(e:Exception){failure("Audio could not be opened.")}
    }else if(id==null || id==activeId){
      when(action){
        "play"->play()
        "pause"->pause()
        "back"->skip(-15000)
        "forward"->skip(15000)
        "seek"->seek((intent.getDoubleExtra("value",0.0)*1000).toInt())
        "rate"->{rate=intent.getDoubleExtra("value",1.0).toFloat().coerceIn(.5f,3f);if(isPlaying())applyRate();publish(true)}
        "volume"->{volume=intent.getDoubleExtra("value",1.0).toFloat().coerceIn(0f,1f);player?.setVolume(volume,volume)}
        "stop"->stopSelf()
      }
    }
    return START_NOT_STICKY
  }
  private fun acquireFocus():Boolean{
    val result=if(Build.VERSION.SDK_INT>=26){
      val req=AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()).setOnAudioFocusChangeListener(focusListener).build()
      focusRequest=req;audio.requestAudioFocus(req)
    }else audio.requestAudioFocus(focusListener,AudioManager.STREAM_MUSIC,AudioManager.AUDIOFOCUS_GAIN)
    return result==AudioManager.AUDIOFOCUS_REQUEST_GRANTED
  }
  private fun abandonFocus(){if(Build.VERSION.SDK_INT>=26)focusRequest?.let{audio.abandonAudioFocusRequest(it)} else audio.abandonAudioFocus(focusListener);focusRequest=null}
  private fun isPlaying()=ready && (player?.isPlaying==true)
  private fun duration()=if(ready)player?.duration?.coerceAtLeast(0)?:0 else 0
  private fun position()=if(ready)player?.currentPosition?.coerceAtLeast(0)?:0 else 0
  private fun applyRate(){try{player?.let{it.playbackParams=it.playbackParams.setSpeed(rate)}}catch(_:Exception){}}
  private fun play(){
    requestedPlay=true
    if(!ready)return
    if(!isPlaying() && !acquireFocus()){failure("Android did not grant audio focus.");return}
    if(ended){seek(0);ended=false}
    player?.start();applyRate();player?.setVolume(volume,volume);publish(true)
  }
  private fun pause(){
    requestedPlay=false
    if(isPlaying())player?.pause()
    abandonFocus();publish(true)
  }
  private fun seek(ms:Int){if(ready){player?.seekTo(ms.coerceIn(0,duration()));ended=false;publish(true)}}
  private fun skip(ms:Int)=seek(position()+ms)
  private fun metadata(){
    val builder=MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE,title).putString(MediaMetadata.METADATA_KEY_ARTIST,artist).putLong(MediaMetadata.METADATA_KEY_DURATION,duration().toLong())
    art?.let{builder.putBitmap(MediaMetadata.METADATA_KEY_ART,it)}
    session.setMetadata(builder.build())
  }
  private fun publish(update:Boolean,error:String?=null){
    val id=activeId?:return
    val playing=isPlaying()
    session.setPlaybackState(PlaybackState.Builder().setActions(
      PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SEEK_TO or
      PlaybackState.ACTION_REWIND or PlaybackState.ACTION_FAST_FORWARD or PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_STOP
    ).setState(if(playing)PlaybackState.STATE_PLAYING else if(ready)PlaybackState.STATE_PAUSED else PlaybackState.STATE_BUFFERING,position().toLong(),if(playing)rate else 0f).build())
    report?.invoke(id,ready,playing,ended,position(),duration(),error,false)
    if(update && foreground)(getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIFICATION,notification())
  }
  private fun failure(message:String){ready=false;publish(false,message);stopSelf()}
  private fun pending(action:String,code:Int)=PendingIntent.getService(this,code,Intent(this,PodcastService::class.java).setAction(action).putExtra("id",activeId),PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  private fun notification():Notification{
    val icon=resources.getIdentifier("notification_icon","drawable",packageName).takeIf{it!=0}?:android.R.drawable.ic_media_play
    val launch=packageManager.getLaunchIntentForPackage(packageName)
    val b=if(Build.VERSION.SDK_INT>=26)Notification.Builder(this,CHANNEL) else Notification.Builder(this)
    b.setSmallIcon(icon).setContentTitle(title).setContentText(artist).setVisibility(Notification.VISIBILITY_PUBLIC).setOnlyAlertOnce(true)
      .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0,1,2))
      .addAction(Notification.Action.Builder(android.R.drawable.ic_media_rew,"Back 15s",pending("back",1)).build())
      .addAction(Notification.Action.Builder(if(isPlaying())android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,if(isPlaying())"Pause" else "Play",pending(if(isPlaying())"pause" else "play",2)).build())
      .addAction(Notification.Action.Builder(android.R.drawable.ic_media_ff,"Forward 15s",pending("forward",3)).build())
      .addAction(Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel,"Stop",pending("stop",4)).build())
    art?.let{b.setLargeIcon(it)}
    if(launch!=null)b.setContentIntent(PendingIntent.getActivity(this,0,launch,PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    return b.build()
  }
  override fun onDestroy(){
    handler.removeCallbacksAndMessages(null);unregisterReceiver(noisy);abandonFocus()
    player?.release();player=null;ready=false
    playbackFile?.delete();playbackFile=null
    activeId?.let{report?.invoke(it,false,false,false,0,0,null,true)}
    session.isActive=false;session.release();activeId=null
    stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy()
  }
}
