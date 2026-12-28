// Expo prebuild regenerates android/android. Keep the native media service in source.
const { withAndroidManifest, withMainApplication, withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');
module.exports = function withPodcastMedia(config) {
  config = withAndroidManifest(config, c => {
    const manifest = c.modResults.manifest;
    manifest['uses-permission'] ??= [];
    for (const name of ['android.permission.FOREGROUND_SERVICE','android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK','android.permission.WAKE_LOCK']) {
      if (!manifest['uses-permission'].some(p=>p.$['android:name']===name)) manifest['uses-permission'].push({$:{'android:name':name}});
    }
    const app=manifest.application[0];
    manifest.$['xmlns:tools']='http://schemas.android.com/tools';
    app.receiver ??= [];
    const expoReceiver='expo.modules.notifications.service.NotificationsService';
    if(!app.receiver.some(r=>r.$['android:name']===expoReceiver))app.receiver.push({$:{'android:name':expoReceiver,'tools:node':'remove'}});
    if(!app.receiver.some(r=>r.$['android:name']==='.podcast.HabitNotificationReceiver')){
      app.receiver.push({$:{'android:name':'.podcast.HabitNotificationReceiver','android:exported':'false','android:enabled':'true'},'intent-filter':[{$:{'android:priority':'-1'},action:['expo.modules.notifications.NOTIFICATION_EVENT','android.intent.action.BOOT_COMPLETED','android.intent.action.REBOOT','android.intent.action.QUICKBOOT_POWERON','com.htc.intent.action.QUICKBOOT_POWERON','android.intent.action.MY_PACKAGE_REPLACED'].map(name=>({$:{'android:name':name}}))}]});
    }
    if(!app.receiver.some(r=>r.$['android:name']==='.podcast.NotificationLabReceiver')) app.receiver.push({$:{'android:name':'.podcast.NotificationLabReceiver','android:exported':'false'}});
    app.service ??= [];
    if(!app.service.some(s=>s.$['android:name']==='.podcast.PodcastService'))app.service.push({$:{
      'android:name':'.podcast.PodcastService','android:exported':'false','android:foregroundServiceType':'mediaPlayback','android:stopWithTask':'false'
    }});
    return c;
  });
  config = withMainApplication(config,c=>{
    const name=c.android.package;
    if(!c.modResults.contents.includes('PodcastPackage()')){
      const before='val packages = PackageList(this).packages';
      if(!c.modResults.contents.includes(before))throw Error('Cannot register MyPro podcast module: MainApplication template changed');
      c.modResults.contents=c.modResults.contents.replace(before,before+'\n            packages.add('+name+'.podcast.PodcastPackage())');
    }
    return c;
  });
  return withDangerousMod(config,['android',async c=>{
    const name=c.android.package;
    const dest=path.join(c.modRequest.platformProjectRoot,'app/src/main/java',...name.split('.'),'podcast');
    fs.mkdirSync(dest,{recursive:true});
    for(const file of ['PodcastPackage.kt','PodcastService.kt','HabitNotificationReceiver.kt','NotificationLab.kt']){
      fs.writeFileSync(path.join(dest,file),fs.readFileSync(path.join(__dirname,'media',file),'utf8').replaceAll('MYPRO_PACKAGE',name));
    }
    return c;
  }]);
};
