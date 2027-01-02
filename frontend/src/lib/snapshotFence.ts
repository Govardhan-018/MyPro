/** A shared, content-free fence: an older request in another tab must not
 * overwrite a confirmed receipt or a later refresh. LocalStorage is used only
 * for opaque tickets; all actual private rows remain encrypted in IndexedDB. */
export type SnapshotFence={key:string;id:string};
export function beginSnapshot(storage:Pick<Storage,'setItem'>,key:string,id:string):SnapshotFence {
 storage.setItem(key,id);
 return {key,id};
}
export function isLatestSnapshot(storage:Pick<Storage,'getItem'>,ticket:SnapshotFence):boolean {
 return storage.getItem(ticket.key)===ticket.id;
}
