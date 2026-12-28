import { useState } from 'react';
import { Modal, NativeModules, Pressable, ScrollView, Switch, View, Text } from 'react-native';

const samples = [
  { kind: 'iou', label: 'IOU', symbol: '₹', color: '#f4a6c9' },
  { kind: 'habit', label: 'Habit', symbol: '✓', color: '#8ed9b4' },
  { kind: 'schedule', label: 'Scheduler', symbol: '◷', color: '#b69af5' },
] as const;
const options = [
  { mode: 'A', label: 'Clean', description: 'Clear title and category icon' },
  { mode: 'B', label: 'Banner', description: 'Clean + information card' },
  { mode: 'C', label: 'Maximum', description: 'Native accent, channels and expanded styles' },
] as const;

/** Hidden native deep-link screen: works even with the production web URL. */
export function NotificationLab({ visible, close }: { visible: boolean; close: () => void }) {
  const [hide, setHide] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('Choose a sample, then pull down the notification shade.');
  const post = async (mode: string, kind: string) => {
    setBusy(true);
    try {
      const lab = NativeModules.MyProNotificationLab;
      if (!lab) throw new Error('Lab-enabled APK required.');
      await lab.post(mode,kind,hide && kind==='iou');
      setStatus('Android accepted the sample. Check the notification shade.');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  };
  return <Modal visible={visible} onRequestClose={close} animationType="slide">
    <ScrollView style={{backgroundColor:'#090909'}} contentContainerStyle={{padding:20,paddingTop:44,paddingBottom:48,gap:16}}>
      <Pressable onPress={close}><Text style={{color:'#b69af5',fontSize:16}}>‹ Back to MyPro</Text></Pressable>
      <Text style={{color:'#fff',fontSize:30,fontWeight:'700'}}>Notification lab</Text>
      <Text style={{color:'#adaab5',fontSize:15}}>Real Android sample alerts. No live records or delivery settings are changed.</Text>
      <View style={{flexDirection:'row',alignItems:'center',backgroundColor:'#18171c',borderRadius:14,padding:12,gap:10}}>
        <Text style={{color:'#fff',flex:1}}>Hide sample amount everywhere, including lock screen</Text>
        <Switch value={hide} onValueChange={setHide}/>
      </View>
      {options.map(option=><View key={option.mode} style={{backgroundColor:'#111114',borderRadius:18,padding:16,gap:9,borderWidth:1,borderColor:'#303035'}}>
        <Text style={{color:'#fff',fontSize:20,fontWeight:'600'}}>{option.mode} · {option.label}</Text>
        <Text style={{color:'#adaab5'}}>{option.description}</Text>
        {samples.map(s=><Pressable disabled={busy} key={s.kind} onPress={()=>void post(option.mode,s.kind)} style={{padding:11,backgroundColor:'#202027',borderRadius:12,flexDirection:'row',alignItems:'center',gap:12,opacity:busy ? 0.5 : 1}}>
          <View style={{width:34,height:34,borderRadius:10,backgroundColor:s.color,alignItems:'center',justifyContent:'center'}}><Text style={{color:'#121212',fontSize:21,fontWeight:'bold'}}>{s.symbol}</Text></View>
          <Text style={{color:'#fff',flex:1,fontSize:16}}>{s.label}</Text><Text style={{color:'#adaab5'}}>Send ↗</Text>
        </Pressable>)}
      </View>)}
      <Text accessibilityLiveRegion="polite" style={{color:'#fff',padding:14,backgroundColor:'#17151c',borderRadius:10}}>{status}</Text>
      <Text style={{color:'#adaab5'}}>Done acknowledges the test only. Snooze schedules another test in 10 minutes; Android may delay it. The samples use local system notifications, not server push.</Text>
    </ScrollView>
  </Modal>;
}
