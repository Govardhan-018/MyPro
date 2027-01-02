/**
 * One quiet line about reading sync — shown only when there is something to
 * say: offline (changes are safe on this device), changes waiting, syncing,
 * or a change the server refused. Silent when everything is up to date.
 */
import { useEffect, useState } from "react";
import { CloudOff, RefreshCw, TriangleAlert } from "lucide-react";
import { outbox, type OutboxStatus } from "../../lib/outbox";

export function SyncStatus({ showingSaved, general = false }: { showingSaved?: boolean; general?: boolean }) {
  const [status, setStatus] = useState<OutboxStatus>(() => outbox.status());
  useEffect(() => outbox.subscribe(setStatus), []);

  const changes = `${status.pending} ${status.pending === 1 ? "change" : "changes"}`;
  if (status.rejected > 0) {
    return <div className="data-banner data-banner-error sync-status" role="alert">
      <TriangleAlert size={15} />
      <div>
        <p>{status.rejected} saved change(s) need review. Your original change is retained; sync is paused.</p>
        {outbox.blocked().map(op=><details key={op.id}>
          <summary>{op.kind} · {new Date(op.at).toLocaleString()}</summary>
          <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:180,overflow:"auto"}}>{JSON.stringify(op,null,2)}</pre>
          <button type="button" className="sched-link" disabled={status.syncing} onClick={async()=>{
            if(window.confirm("Retry this saved change against the server? Conflicting version checks still apply.")&&!(await outbox.retryBlocked(op.id))) window.alert("Could not retry yet. Wait for sync to stop and try again.");
          }}>Retry saved change</button>
          <button type="button" className="sched-link" disabled={status.syncing} onClick={async()=>{
            if(window.confirm("Discard only this unsynced change? The server record stays as it is. Copy the change above first if you need it.")&&!(await outbox.discardBlocked(op.id))) window.alert("Could not discard yet. Try again.");
          }}>Discard unsynced change</button>
        </details>)}
      </div>
    </div>;
  }
  if (status.lastError === 'Device storage unavailable; change not queued') return <div className="data-banner data-banner-error" role="alert">Device storage unavailable. The last change was not queued; keep the app open and free some space.</div>;
  if (status.lastError?.includes('Sync storage unavailable')) return <div className="data-banner data-banner-error" role="alert">Saved changes are retained, but sync storage could not open. Restart the app before retrying.</div>;
  if (!status.online || showingSaved) {
    return (
      <div className="data-banner sync-status offline" role="status">
        <CloudOff size={15} />
        <span>
          You’re offline{showingSaved ? " — showing your library as saved on this device" : ""}.
          {general ? "Saved data remains on this device" : "Downloaded books open normally"}
          {status.pending ? `; ${changes} waiting to sync` : ""}.
        </span>
      </div>
    );
  }
  if (status.syncing || status.pending) {
    return (
      <div className="data-banner sync-status" role="status">
        <RefreshCw size={15} className={status.syncing ? "spin" : ""} />
        <span>
          {status.syncing ? `Syncing ${changes}…` : `${changes} waiting to sync`}
          {status.lastError && !status.syncing ? " — will retry automatically." : ""}
        </span>
        {!status.syncing && (
          <button type="button" className="sched-link" onClick={() => void outbox.flush()}>
            Sync now
          </button>
        )}
      </div>
    );
  }
  return null;
}
