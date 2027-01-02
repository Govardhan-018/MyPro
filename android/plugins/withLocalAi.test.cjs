const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const pluginPath=path.join(__dirname,'withLocalAi.js');

test('Expo 52 prebuild aligns the Kotlin compiler and Gradle tools with LiteRT',async()=>{
  const mods={};
  const register=name=>(config,callback)=>{mods[name]=callback;return config;};
  const context={module:{exports:{}},require:name=>name==='expo/config-plugins'?{
    withAndroidManifest:register('manifest'),withMainApplication:register('application'),
    withGradleProperties:register('properties'),withProjectBuildGradle:register('root'),
    withAppBuildGradle:register('app'),withDangerousMod:(config,[,fn])=>{mods.files=fn;return config;}
  }:require(name),__dirname,URL,process:{env:{}}};
  vm.runInNewContext(fs.readFileSync(pluginPath,'utf8'),context,{filename:pluginPath});
  context.module.exports({});
  const manifest={modResults:{manifest:{application:[{}]}}};
  mods.manifest(manifest);mods.manifest(manifest);
  const libraries=manifest.modResults.manifest.application[0]['uses-native-library'];
  assert.equal(libraries.length,2);
  for(const lib of ['libOpenCL.so','libvndksupport.so'])assert.ok(libraries.some(x=>x.$['android:name']===lib&&x.$['android:required']==='false'));
  const root={modResults:{language:'groovy',contents:`buildscript {
    dependencies {
      classpath('com.android.tools.build:gradle')
      classpath('com.facebook.react:react-native-gradle-plugin')
      classpath("org.jetbrains.kotlin:kotlin-gradle-plugin")
    }
  }
  apply plugin: "com.facebook.react.rootproject"
  `}};
  mods.root(root);const first=root.modResults.contents;mods.root(root);
  assert.equal(root.modResults.contents,first);
  assert.match(first,/com.android.tools.build:gradle:8\.10\.1/);
  assert.match(first,/org.jetbrains.kotlin:kotlin-gradle-plugin:2\.2\.21/);
  assert.match(first,/com.facebook.react:react-native-gradle-plugin/);
  assert.doesNotMatch(first,/skip-metadata/);
  const properties={modResults:[{type:'property',key:'android.kotlinVersion',value:'1.9.25'}]};
  mods.properties(properties);mods.properties(properties);
  assert.equal(properties.modResults.length,2);
  assert.equal(properties.modResults.find(p=>p.key==='android.kotlinVersion').value,'2.2.21');
  assert.equal(properties.modResults.find(p=>p.key==='react.internal.disableJavaVersionAlignment').value,'true');
  assert.match(first,/jvmToolchain\(17\)/);
  assert.match(first,/sourceCompatibility = JavaVersion.VERSION_17/);
  assert.match(first,/targetCompatibility = JavaVersion.VERSION_17/);
  assert.ok(first.indexOf('jvmToolchain(17)')<first.indexOf('apply plugin: "com.facebook.react.rootproject"'));
  const app={modResults:{contents:'dependencies {\n}'}};
  mods.app(app);mods.app(app);
  assert.equal(app.modResults.contents.match(/litertlm-android:0\.16\.0/g).length,1);
  assert.match(app.modResults.contents,/runtimeOnly/);
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mypro-gradle-'));
  try{
    const wrapper=path.join(temp,'gradle/wrapper/gradle-wrapper.properties');
    fs.mkdirSync(path.dirname(wrapper),{recursive:true});
    fs.writeFileSync(wrapper,'distributionBase=GRADLE_USER_HOME\ndistributionUrl=https\\://services.gradle.org/distributions/gradle-8.10.2-all.zip\nnetworkTimeout=10000\n');
    const config={modRequest:{platformProjectRoot:temp},android:{package:'com.mypro.app'}};
    await mods.files(config);const generated=fs.readFileSync(wrapper,'utf8');await mods.files(config);
    assert.equal(fs.readFileSync(wrapper,'utf8'),generated);
    assert.match(generated,/gradle-8\.11\.1-all\.zip\nnetworkTimeout=10000/);
    assert.ok(fs.existsSync(path.join(temp,'app/src/main/java/com/mypro/app/localai/LocalAiService.java')));
    assert.ok(fs.existsSync(path.join(temp,'app/src/main/java/com/mypro/app/localai/LocalAiTransfer.java')));
    const catalog=JSON.parse(fs.readFileSync(path.join(temp,'app/src/main/assets/mypro_local_ai_catalog.json'),'utf8'));
    assert.deepEqual(catalog,JSON.parse(fs.readFileSync(path.join(__dirname,'localai-models.json'),'utf8')));
    assert.equal(catalog.length,5);
    assert.equal(new Set(catalog.map(m=>m.id)).size,5);
    assert.equal(catalog[0].bytes,347251840);
    assert.equal(catalog.find(m=>m.id==='gemma-4-e2b').revision,'6e5c4f1e395deb959c494953478fa5cec4b8008f');
    assert.equal(catalog.find(m=>m.id==='gemma-4-e4b').revision,'9695417f248178c63a9f318c6e0c56cb917cb837');
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
});
