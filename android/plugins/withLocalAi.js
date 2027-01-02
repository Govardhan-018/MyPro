// Native model runtime is isolated from the WebView and never bundled with weights.
const {withAndroidManifest,withMainApplication,withAppBuildGradle,withProjectBuildGradle,withGradleProperties,withDangerousMod}=require('expo/config-plugins');
const fs=require('node:fs'),path=require('node:path');
// LiteRT-LM 0.16.0 resolves Kotlin 2.2.21. Pin a compatible toolchain rather
// than downgrading its runtime stdlib or suppressing metadata errors.
// AGP 8.10 uses a D8/R8 that supports Kotlin 2.2 and needs Gradle 8.11.1.
const KOTLIN='2.2.21',AGP='8.10.1',GRADLE='8.11.1';
module.exports=function(config){
  config=withAndroidManifest(config,c=>{
    const m=c.modResults.manifest;
    m['uses-permission']??=[];
    for(const name of ['android.permission.ACCESS_NETWORK_STATE','android.permission.INTERNET']){
      if(!m['uses-permission'].some(p=>p.$['android:name']===name))m['uses-permission'].push({$:{'android:name':name}});
    }
    const a=m.application[0];a.service??=[];
    a['uses-native-library']??=[];
    for(const name of ['libOpenCL.so','libvndksupport.so']){
      if(!a['uses-native-library'].some(lib=>lib.$['android:name']===name))a['uses-native-library'].push({$:{'android:name':name,'android:required':'false'}});
    }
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
  config=withGradleProperties(config,c=>{
    // RN 0.76's built-in JDK configurator was compiled against the former
    // KotlinTopLevelExtension class (an interface in Kotlin 2.2).
    // Opt out only of that callback and replace it below with equivalent
    // JDK 17 configuration using the actual DSL at runtime.
    for(const [key,value] of [['android.kotlinVersion',KOTLIN],['react.internal.disableJavaVersionAlignment','true']]){
      c.modResults=c.modResults.filter(p=>p.type!=='property'||p.key!==key);
      c.modResults.push({type:'property',key,value});
    }
    return c;
  });
  config=withProjectBuildGradle(config,c=>{
    if(c.modResults.language!=='groovy')throw Error('Local AI: expected Expo Groovy root build.gradle');
    for(const [coordinate,version] of [['com.android.tools.build:gradle',AGP],['org.jetbrains.kotlin:kotlin-gradle-plugin',KOTLIN]]){
      // Expo 52 normally gets these versions transitively from the RN Gradle
      // plugin. Pin the root classpath explicitly so all application and
      // Expo-library Kotlin compilation uses the same compiler.
      const pattern=new RegExp(String.raw`classpath\(\s*['"]${coordinate.replaceAll('.','\\.')}(?::[^'"]+)?['"]\s*\)`,'g');
      const before=c.modResults.contents;
      if(!pattern.test(before))throw Error('Local AI: root Gradle classpath missing '+coordinate);
      c.modResults.contents=before.replace(pattern,"classpath('"+coordinate+":"+version+"')");
    }
    const marker='// MyPro Kotlin 2.2 JDK alignment';
    if(!c.modResults.contents.includes(marker)){
      // RN's root plugin eagerly evaluates :app. Register callbacks before
      // applying it, while Gradle's toolchain properties are still mutable.
      const rootApply=/^\s*apply plugin:\s*['"]com\.facebook\.react\.rootproject['"]\s*$/m;
      if(!rootApply.test(c.modResults.contents))throw Error('Local AI: React Native root plugin marker missing');
      const alignment=marker+`
// Replacement for the React Native 0.76 JDK callback. Keep Java/Kotlin 17
// aligned across app and library modules without referencing the old class.
allprojects { p ->
    ['com.android.application', 'com.android.library'].each { pluginId ->
        p.pluginManager.withPlugin(pluginId) {
            p.extensions.getByName('androidComponents').finalizeDsl { ext ->
                ext.compileOptions.sourceCompatibility = JavaVersion.VERSION_17
                ext.compileOptions.targetCompatibility = JavaVersion.VERSION_17
            }
        }
    }
    ['org.jetbrains.kotlin.android', 'org.jetbrains.kotlin.jvm'].each { pluginId ->
        p.pluginManager.withPlugin(pluginId) {
            p.extensions.getByName('kotlin').jvmToolchain(17)
        }
    }
}
`;
      c.modResults.contents=c.modResults.contents.replace(rootApply,match=>'\n'+alignment+'\n'+match);
    }
    return c;
  });
  config=withAppBuildGradle(config,c=>{
    // Runtime-only because the Java bridge accesses LiteRT via reflection.
    if(!c.modResults.contents.includes('litertlm-android:0.16.0')){
      if(!c.modResults.contents.includes('dependencies {'))throw Error('Local AI: Gradle template changed');
      c.modResults.contents=c.modResults.contents.replace('dependencies {',"dependencies {\n    runtimeOnly 'com.google.ai.edge.litertlm:litertlm-android:0.16.0'");
    }return c;
  });
  return withDangerousMod(config,['android',async c=>{
    const wrapper=path.join(c.modRequest.platformProjectRoot,'gradle/wrapper/gradle-wrapper.properties');
    const properties=fs.readFileSync(wrapper,'utf8');
    const pattern=/^distributionUrl=.*\/gradle-[^/\r\n]+-(all|bin)\.zip[ \t]*$/m;
    if(!pattern.test(properties))throw Error('Local AI: Gradle wrapper template changed');
    fs.writeFileSync(wrapper,properties.replace(pattern,(_line,kind)=>'distributionUrl=https\\://services.gradle.org/distributions/gradle-'+GRADLE+'-'+kind+'.zip'));
    const name=c.android.package,dest=path.join(c.modRequest.platformProjectRoot,'app/src/main/java',...name.split('.'),'localai');
    fs.mkdirSync(dest,{recursive:true});
    for(const file of fs.readdirSync(path.join(__dirname,'localai')))fs.writeFileSync(path.join(dest,file),fs.readFileSync(path.join(__dirname,'localai',file),'utf8').replaceAll('MYPRO_PACKAGE',name));
    // The public, pinned model catalog is build configuration, optionally
    // supplied via MYPRO_LOCAL_AI_CATALOG (JSON array), not a runtime input.
    const catalog=JSON.parse(process.env.MYPRO_LOCAL_AI_CATALOG || fs.readFileSync(path.join(__dirname,'localai-models.json'),'utf8'));
    if(!Array.isArray(catalog)||catalog.length===0||new Set(catalog.map(x=>x.id)).size!==catalog.length||new Set(catalog.map(x=>x.revision)).size!==catalog.length)throw Error('Invalid local AI catalog');
    for(const m of catalog){
      if(!/^[a-z0-9-]{1,60}$/.test(m.id)||!/^[a-f0-9]{40}$/.test(m.revision)||!/^[a-f0-9]{64}$/.test(m.sha256)||!Number.isSafeInteger(m.bytes)||m.bytes<=0||!Number.isInteger(m.minimumRamGiB)||m.minimumRamGiB<1||typeof m.name!=='string'||typeof m.license!=='string')throw Error('Invalid local AI artifact metadata');
      // The engine context must fit the artifact's exported KV cache, not a global 2048-token assumption.
      if(m.contextTokens!==undefined&&(!Number.isInteger(m.contextTokens)||m.contextTokens<1024||m.contextTokens>2048))throw Error('Invalid local AI context limit');
      if(m.maxInputChars!==undefined&&(!Number.isInteger(m.maxInputChars)||m.maxInputChars<600||m.maxInputChars>2400))throw Error('Invalid local AI input limit');
      if(m.recommendedRamGB!==undefined&&(!Number.isInteger(m.recommendedRamGB)||m.recommendedRamGB<m.minimumRamGiB))throw Error('Invalid local AI RAM recommendation');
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
