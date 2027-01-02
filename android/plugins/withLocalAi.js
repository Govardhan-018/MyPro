// Native model runtime is isolated from the WebView and never bundled with weights.
const {withAndroidManifest,withMainApplication,withAppBuildGradle,withDangerousMod}=require('expo/config-plugins');
const fs=require('node:fs'),path=require('node:path');
module.exports=function(config){
  config=withAndroidManifest(config,c=>{
    const m=c.modResults.manifest;
    m['uses-permission']??=[];
    for(const name of ['android.permission.ACCESS_NETWORK_STATE','android.permission.INTERNET']){
      if(!m['uses-permission'].some(p=>p.$['android:name']===name))m['uses-permission'].push({$:{'android:name':name}});
    }
    const a=m.application[0];a.service??=[];
    if(!a.service.some(s=>s.$['android:name']==='.localai.LocalAiService'))a.service.push({$:{'android:name':'.localai.LocalAiService','android:exported':'false','android:process':':localai'}});
    return c;
  });
  config=withMainApplication(config,c=>{
    if(!c.modResults.contents.includes('LocalAiPackage()')){
      const marker='val packages = PackageList(this).packages';
      if(!c.modResults.contents.includes(marker))throw Error('Local AI: MainApplication template changed');
      c.modResults.contents=c.modResults.contents.replace(marker,marker+'\n            packages.add('+c.android.package+'.localai.LocalAiPackage())');
    }return c;
  });
  config=withAppBuildGradle(config,c=>{
    // Runtime-only: Expo 52 Kotlin must not compile against newer LiteRT Kotlin metadata.
    if(!c.modResults.contents.includes('litertlm-android:0.16.0')){
      if(!c.modResults.contents.includes('dependencies {'))throw Error('Local AI: Gradle template changed');
      c.modResults.contents=c.modResults.contents.replace('dependencies {',"dependencies {\n    runtimeOnly 'com.google.ai.edge.litertlm:litertlm-android:0.16.0'");
    }return c;
  });
  return withDangerousMod(config,['android',async c=>{
    const name=c.android.package,dest=path.join(c.modRequest.platformProjectRoot,'app/src/main/java',...name.split('.'),'localai');
    fs.mkdirSync(dest,{recursive:true});
    for(const file of fs.readdirSync(path.join(__dirname,'localai')))fs.writeFileSync(path.join(dest,file),fs.readFileSync(path.join(__dirname,'localai',file),'utf8').replaceAll('MYPRO_PACKAGE',name));
    // The public, pinned model catalog is build configuration, optionally
    // supplied via MYPRO_LOCAL_AI_CATALOG (JSON array), not a runtime input.
    const catalog=JSON.parse(process.env.MYPRO_LOCAL_AI_CATALOG || fs.readFileSync(path.join(__dirname,'localai-models.json'),'utf8'));
    if(!Array.isArray(catalog)||catalog.length===0||new Set(catalog.map(x=>x.id)).size!==catalog.length)throw Error('Invalid local AI catalog');
    for(const m of catalog){
      if(!/^[a-z0-9-]{1,60}$/.test(m.id)||!/^[a-f0-9]{40}$/.test(m.revision)||!/^[a-f0-9]{64}$/.test(m.sha256)||!Number.isSafeInteger(m.bytes)||m.bytes<=0||!Number.isInteger(m.minimumRamGiB)||m.minimumRamGiB<1||typeof m.name!=='string'||typeof m.license!=='string')throw Error('Invalid local AI artifact metadata');
      const url=new URL(m.url);
      if(url.origin!=='https://huggingface.co'||!url.pathname.includes('/resolve/'+m.revision+'/')||!url.pathname.endsWith('.litertlm')||url.search||url.hash)throw Error('Invalid local AI artifact URL');
    }
    const assets=path.join(c.modRequest.platformProjectRoot,'app/src/main/assets');fs.mkdirSync(assets,{recursive:true});
    fs.writeFileSync(path.join(assets,'mypro_local_ai_catalog.json'),JSON.stringify(catalog));
    const rules=path.join(c.modRequest.platformProjectRoot,'app/proguard-rules.pro');
    const keep='-keep class com.google.ai.edge.litertlm.** { *; }';
    if(!fs.existsSync(rules)||!fs.readFileSync(rules,'utf8').includes(keep))fs.appendFileSync(rules,'\n'+keep+'\n');
    return c;
  }]);
};
