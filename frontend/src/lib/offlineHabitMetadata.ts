import type {HabitInput,HabitRow} from '@mypro/shared';
export type Metadata=Partial<Pick<HabitInput,'title'|'icon'|'accent_color'>>;
/** Only offline-edit fields that cannot change history/reminder timing. */
export function habitMetadataPatch(row:HabitRow,input:Partial<HabitInput>):Metadata {
  const fields=['title','icon','accent_color'] as const;
  const patch:Metadata={};
  for(const [key,value]of Object.entries(input)){
    if(fields.includes(key as typeof fields[number]))continue;
    if(value===undefined)continue;
    if(key==='reminder_time'&&!row.reminder_enabled&&input.reminder_enabled!==true)continue;
    const old=row[key as keyof HabitRow];
    if(key==='custom_days'&&Array.isArray(value)&&Array.isArray(old)){
      if([...value].sort().join()===([...old] as number[]).sort().join())continue;
    }else if(value===old)continue;
    throw new Error('Changing habit frequency or reminders requires a connection.');
  }
  for(const key of fields)if(input[key]!==undefined&&input[key]!==row[key]){
    const value=input[key]!;
    if(key==='title'&&(!value.trim()||value.trim().length>80))throw new Error('Give the habit a valid name.');
    if(key==='icon'&&!/^[a-z0-9-]{1,40}$/.test(value))throw new Error('Unknown icon');
    if(key==='accent_color'&&!['lavender','mint','amber','lime','sky','coral'].includes(value))throw new Error('Unknown colour');
    patch[key]=key==='title'?value.trim():value;
  }
  return patch;
}
