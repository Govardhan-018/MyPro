/**
 * The habit's own daily reminder: a switch and a time. Lives entirely in the
 * habit (reminder_enabled / reminder_time) — never a calendar event, so it
 * never appears on the Calendar or in Today's schedule.
 */
import { useState } from 'react';
import { inShell, postToShell, shellVersion } from '../../lib/shell';
import { useShellNotifications } from '../../lib/useShellNotifications';
import { api } from '../../lib/api';
import { browserTimezone } from '../../lib/useProfile';
import { usePush } from '../../lib/usePush';
import { Bell, BellOff } from "lucide-react";

export function ReminderControl({
  enabled,
  time,
  onEnabled,
  onTime,
  disabled,
  next,
  timezone,
}: {
  enabled: boolean;
  time: string;
  onEnabled: (value: boolean) => void;
  onTime: (value: string) => void;
  disabled?: boolean;
  next?: string | null;
  timezone?: string;
}) {
  const native = useShellNotifications(inShell);
  const push = usePush(!inShell);
  const [testNote,setTestNote] = useState<string|null>(null);
  const permissionIssue = inShell ? (native.status?.permission !== 'granted' || native.status?.channelBlocked) : push.status !== 'subscribed';
  const enable = () => {
    if (!enabled) {
      if(inShell) native.fix();
      else void push.subscribe();
    }
    onEnabled(!enabled);
  };
  const test = async () => {
    if(inShell && native.status?.push!=='ready'){native.sendTest();return;}
    if(inShell || push.status==='subscribed'){try {const result=await api.assistant.testNotification();setTestNote(result.reason || result.status);} catch(e){setTestNote(e instanceof Error?e.message:'Server test failed.');}return;}
    try{
      if(Notification.permission!=='granted') {await push.subscribe();}
      if(Notification.permission!=='granted') throw new Error('Notifications are blocked.');
      const reg=await navigator.serviceWorker.ready;
      await reg.showNotification('MyPro test',{body:'Notifications are enabled on this device.',icon:'/mypro-logo-light.png',badge:'/notification-badge.png'});
      setTestNote('Test posted locally. Server delivery still requires push registration.');
    }catch(e){setTestNote(e instanceof Error?e.message:'Test failed.');}
  };
  return (
    <div className={`hrem ${enabled ? "on" : ""}`}>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        className="hrem-switch"
        onClick={enable}
        disabled={disabled}
      >
        <span className="hrem-icon" aria-hidden="true">
          {enabled ? <Bell size={17} /> : <BellOff size={17} />}
        </span>
        <span className="hrem-text">
          <strong>Daily Reminder</strong>
          <small>{enabled ? "A nudge if it’s due and not done" : "Off"}</small>
        </span>
        <i className="hrem-knob" aria-hidden="true" />
      </button>
      {enabled && (
        <label className="hrem-time">
          <span>Remind me at</span>
          <input
            type="time"
            value={time}
            step={60}
            disabled={disabled}
            onChange={(e) => e.target.value && onTime(e.target.value)}
          />
        </label>
      )}
      {enabled && <>
        {timezone && timezone!==browserTimezone() && <p className="hremcard-note">Using saved timezone {timezone}. <button type="button" onClick={()=>void api.profile.update({timezone:browserTimezone()}).then(()=>window.location.reload()).catch(e=>setTestNote(String(e)))}>Use device timezone ({browserTimezone()})</button></p>}
        <p role="status" className="hremcard-note">{next ? `Next ${permissionIssue || native.status?.exactAlarm===false ? "due (delivery needs setup)" : "scheduled"}: ${next}` : 'Next reminder depends on when this habit is due.'}</p>
        {permissionIssue && <p role="alert" className="hremcard-note">{inShell ? 'Allow MyPro notifications and its Reminders channel in Android settings.' : push.reason ?? 'Enable browser push to receive reminders with the app closed.'} <button type="button" onClick={()=>inShell?native.fix():void push.subscribe()}>Enable notifications</button></p>}
        {inShell && Number(shellVersion??0)<1.1 && <p role="alert">Update the Android APK for native habit alarms and podcast controls.</p>}
        {inShell && Number(shellVersion??0)>=1.1 && native.status?.push !== 'ready' && <p className="hremcard-note">Native alarms are armed up to 7 days ahead. Open MyPro at least weekly to refresh them.</p>}
        {inShell && native.status?.exactAlarm===false && <p role="alert">Exact alarm access is blocked. <button type="button" onClick={()=>postToShell({type:"fix-exact-alarm"})}>Allow alarms & reminders</button></p>}
        {inShell && native.status?.habitError && <p role="alert">{native.status.habitError}</p>}
        <button type="button" onClick={()=>void test()}>Send test notification</button>
        {(testNote || native.testNote) && <p role="status">{testNote || native.testNote}</p>}
      </>}
    </div>
  );
}
