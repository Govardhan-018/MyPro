package MYPRO_PACKAGE.localai;

import android.content.*;
import android.os.*;
import android.view.HapticFeedbackConstants;
import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.*;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import com.facebook.react.uimanager.ViewManager;
import java.util.*;

public final class LocalAiPackage implements ReactPackage {
  @Override public List<NativeModule> createNativeModules(ReactApplicationContext c) { return Collections.singletonList(new Bridge(c)); }
  @Override public List<ViewManager> createViewManagers(ReactApplicationContext c) { return Collections.emptyList(); }

  public static final class Bridge extends ReactContextBaseJavaModule implements LifecycleEventListener {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ReactApplicationContext context;
    private final Map<String,String> pending = new LinkedHashMap<>();
    private Messenger remote;
    private boolean bound;
    private final Messenger receiver = new Messenger(new Handler(Looper.getMainLooper(), m -> {
      Bundle b=m.getData(); String id=b.getString("id");
      if (pending.containsKey(id)) {
        if (b.getBoolean("done")) pending.remove(id);
        emit(b.getString("json"));
      }
      return true;
    }));
    private final ServiceConnection connection = new ServiceConnection(){
      public void onServiceConnected(ComponentName n, IBinder binder){
        remote=new Messenger(binder);
        for(String json:new ArrayList<>(pending.values())) send(json);
      }
      public void onServiceDisconnected(ComponentName n){ disconnect(); }
      public void onBindingDied(ComponentName n){ disconnect(); }
      public void onNullBinding(ComponentName n){ disconnect(); }
    };
    Bridge(ReactApplicationContext c){super(c);context=c;c.addLifecycleEventListener(this);}
    @Override public String getName(){return "MyProLocalAi";}
    @ReactMethod public void addListener(String event){}
    @ReactMethod public void removeListeners(double count){}
    private long lastHaptic;
    @ReactMethod public void haptic(String kind){
      main.post(()->{
        long now=SystemClock.elapsedRealtime();
        android.app.Activity activity=getCurrentActivity();
        if(activity==null||!activity.hasWindowFocus()||now-lastHaptic<65)return;
        lastHaptic=now;
        int constant="success".equals(kind)&&Build.VERSION.SDK_INT>=30?HapticFeedbackConstants.CONFIRM:HapticFeedbackConstants.KEYBOARD_TAP;
        // No ignore-setting flags: Android's system touch-feedback preference wins.
        activity.getWindow().getDecorView().performHapticFeedback(constant);
      });
    }
    @ReactMethod public void command(String id,String json){
      main.post(()->{
        if(pending.size()>=16 || pending.containsKey(id)){failure(id,"Local AI is busy.");return;}
        pending.put(id,json);
        if(remote!=null)send(json);
        else if(!bound){
          try{bound=context.bindService(new Intent(context,LocalAiService.class),connection,Context.BIND_AUTO_CREATE);}
          catch(Exception e){bound=false;}
          if(!bound)disconnect();
        }
      });
    }
    @ReactMethod public void stopAll(){main.post(()->{
      if(remote!=null)try{Message m=Message.obtain(null,2);remote.send(m);}catch(RemoteException ignored){}
      else disconnect();
    });}
    @ReactMethod public void stopInference(){main.post(()->{
      if(remote!=null)try{remote.send(Message.obtain(null,3));}catch(RemoteException ignored){}
    });}
    private void send(String json){
      try{Message m=Message.obtain(null,1);Bundle b=new Bundle();b.putString("json",json);m.setData(b);m.replyTo=receiver;remote.send(m);}
      catch(Exception e){disconnect();}
    }
    private void emit(String json){
      if(json!=null && context.hasActiveReactInstance()) context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class).emit("MyProLocalAiEvent",json);
    }
    private void failure(String id,String error){
      try{emit(new org.json.JSONObject().put("id",id).put("kind","error").put("error",error).toString());}catch(Exception ignored){}
    }
    private void disconnect(){
      remote=null;
      if(bound){bound=false;try{context.unbindService(connection);}catch(Exception ignored){}}
      for(String id:new ArrayList<>(pending.keySet()))failure(id,"Local AI process stopped. Retry when ready.");
      pending.clear();
    }
    public void onHostResume(){}
    public void onHostPause(){stopInference();}
    public void onHostDestroy(){stopInference();main.post(()->disconnect());}
    @Override public void invalidate(){context.removeLifecycleEventListener(this);onHostDestroy();super.invalidate();}
  }
}
