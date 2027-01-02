import { offlineOwner, offlineGeneration, getSnapshot, putSnapshot } from './offlineStore';
import type { AiSource } from './aiRouting';
import type { ReaderAction } from './localAi';
export type ReaderAiEntry={id:string;page:number;paragraph:number;passage:string;chapter?:string;action:ReaderAction;question:string;answer:string;source:AiSource;at:string};
export async function readAiHistory(bookId:string):Promise<ReaderAiEntry[]> {
  if(!bookId||!offlineOwner())return [];
  return (await getSnapshot<ReaderAiEntry[]>(`reader-ai:${bookId}`))?.value??[];
}
export async function appendAiHistory(bookId:string,entry:ReaderAiEntry):Promise<ReaderAiEntry[]> {
  const owner=offlineOwner(),generation=offlineGeneration();
  if(!owner||!bookId)throw new Error('Sign in to save AI history.');
  const write=async()=>{
    const history=await readAiHistory(bookId);
    if(offlineOwner()!==owner||offlineGeneration()!==generation)throw new Error('Account changed.');
    const next=[entry,...history.filter(h=>h.id!==entry.id)];
    if(!await putSnapshot(`reader-ai:${bookId}`,next))throw new Error('Could not save AI history.');
    return next;
  };
  return navigator.locks?navigator.locks.request(`mypro-ai-history:${owner}:${bookId}`,write):write();
}
