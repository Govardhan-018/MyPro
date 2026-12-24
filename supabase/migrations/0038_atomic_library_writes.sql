-- Atomic parent/subtype writes and offline conflict check, scoped by RLS.
-- No data rewrite: existing manually entered percentages remain intact.
create or replace function public.mypro_patch_library_item(p_id uuid,p_item jsonb,p_details jsonb default null,p_position_at timestamptz default null)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare item public.library_items; patch jsonb; details jsonb;
  b public.book_details; pod public.podcast_details; a public.article_details; n public.note_details;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  patch:=coalesce(p_item,'{}'::jsonb); details:=p_details;
  if jsonb_typeof(patch) <> 'object' or patch - array['title','creator','status','progress','cover_url','tone'] <> '{}'::jsonb
    or (details is not null and jsonb_typeof(details) <> 'object') then
    raise exception 'Invalid library patch' using errcode='22023';
  end if;
  -- Serializing on the base row makes the read/check/write atomic across
  -- clients and prevents out-of-order offline progress from rewinding it.
  select * into item from public.library_items where id=p_id and user_id=auth.uid() for update;
  if not found then raise exception 'Library item unavailable' using errcode='42501'; end if;
  case item.type
  when 'book' then
    if details is not null and details - array['total_pages','current_page','is_physical','pdf_filename','pdf_storage','pdf_json_path','sync_status','file_size_bytes'] <> '{}'::jsonb then
      raise exception 'Invalid book details' using errcode='22023';
    end if;
    if details is not null then insert into public.book_details(library_item_id) values(p_id) on conflict(library_item_id) do nothing; end if;
    select * into b from public.book_details where library_item_id=p_id for update;
    if p_position_at is not null and b.position_updated_at > p_position_at then
      patch:=patch-'progress'; details:=details-'current_page';
    end if;
    if details is not null and details <> '{}'::jsonb then
      b:=jsonb_populate_record(b,details);
      if details ? 'current_page' then b.position_updated_at:=coalesce(p_position_at,now()); end if;
      update public.book_details set total_pages=b.total_pages, current_page=b.current_page, is_physical=b.is_physical, pdf_filename=b.pdf_filename, pdf_storage=b.pdf_storage, pdf_json_path=b.pdf_json_path, sync_status=b.sync_status, file_size_bytes=b.file_size_bytes, position_updated_at=b.position_updated_at where library_item_id=p_id;
    end if;
  when 'podcast' then
    if details is not null and details - array['youtube_url','channel','episode_title','duration_seconds','current_time_seconds','playback_speed'] <> '{}'::jsonb then
      raise exception 'Invalid podcast details' using errcode='22023';
    end if;
    if details is not null then insert into public.podcast_details(library_item_id) values(p_id) on conflict(library_item_id) do nothing; end if;
    select * into pod from public.podcast_details where library_item_id=p_id for update;
    if p_position_at is not null and pod.position_updated_at > p_position_at then
      patch:=patch-'progress'; details:=details-'current_time_seconds';
    end if;
    if details is not null and details <> '{}'::jsonb then
      pod:=jsonb_populate_record(pod,details);
      if details ? 'current_time_seconds' then pod.position_updated_at:=coalesce(p_position_at,now()); end if;
      update public.podcast_details set youtube_url=pod.youtube_url, channel=pod.channel, episode_title=pod.episode_title, duration_seconds=pod.duration_seconds, current_time_seconds=pod.current_time_seconds, playback_speed=pod.playback_speed, position_updated_at=pod.position_updated_at where library_item_id=p_id;
    end if;
  when 'article' then
    if details is not null and details - array['source_url','author','read_time_minutes','content_ref'] <> '{}'::jsonb then
      raise exception 'Invalid article details' using errcode='22023';
    end if;
    if details is not null then insert into public.article_details(library_item_id) values(p_id) on conflict(library_item_id) do nothing; end if;
    select * into a from public.article_details where library_item_id=p_id for update;
    if details is not null and details <> '{}'::jsonb then
      a:=jsonb_populate_record(a,details);
      update public.article_details set source_url=a.source_url, author=a.author, read_time_minutes=a.read_time_minutes, content_ref=a.content_ref where library_item_id=p_id;
    end if;
  when 'note' then
    if details is not null and details - array['body'] <> '{}'::jsonb then
      raise exception 'Invalid note details' using errcode='22023';
    end if;
    if details is not null then insert into public.note_details(library_item_id) values(p_id) on conflict(library_item_id) do nothing; end if;
    select * into n from public.note_details where library_item_id=p_id for update;
    if details is not null and details <> '{}'::jsonb then
      n:=jsonb_populate_record(n,details);
      update public.note_details set body=n.body where library_item_id=p_id;
    end if;
  else raise exception 'Unsupported library type' using errcode='22023';
  end case;
  if patch <> '{}'::jsonb then
    item:=jsonb_populate_record(item,patch);
    if (patch ? 'status' and (item.status is null or item.status not in ('want','in_progress','completed','favorite')))
      or (patch ? 'title' and (item.title is null or btrim(item.title)='' or length(item.title)>300)) then
      raise exception 'Invalid library status or title' using errcode='22023';
    end if;
    update public.library_items set title=item.title,creator=item.creator,status=item.status,progress=item.progress,
      cover_url=item.cover_url,tone=item.tone where id=p_id;
  end if;
  return p_id;
end $$;
revoke all on function public.mypro_patch_library_item(uuid,jsonb,jsonb,timestamptz) from public,anon,service_role;
grant execute on function public.mypro_patch_library_item(uuid,jsonb,jsonb,timestamptz) to authenticated;

create or replace function public.mypro_create_library_item(p_item jsonb,p_details jsonb default '{}'::jsonb)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare created_id uuid; title_value text; status_value text;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if p_item is null or jsonb_typeof(p_item)<>'object' or p_item - array['type','title','creator','status','progress','cover_url','tone'] <> '{}'::jsonb then
    raise exception 'Invalid library item' using errcode='22023';
  end if;
  title_value:=p_item->>'title'; status_value:=coalesce(p_item->>'status','want');
  if title_value is null or btrim(title_value)='' or length(title_value)>300 or status_value not in ('want','in_progress','completed','favorite') then
    raise exception 'Invalid library status or title' using errcode='22023';
  end if;
  insert into public.library_items(user_id,type,title,creator,status,progress,cover_url,tone,accessed_at)
    values(auth.uid(),p_item->>'type',title_value,p_item->>'creator',status_value,
      coalesce((p_item->>'progress')::smallint,0),p_item->>'cover_url',p_item->>'tone',now())
    returning id into created_id;
  -- Failure in the child write rolls back the parent, too.
  perform public.mypro_patch_library_item(created_id,'{}'::jsonb,coalesce(p_details,'{}'::jsonb),null);
  return created_id;
end $$;
revoke all on function public.mypro_create_library_item(jsonb,jsonb) from public,anon,service_role;
grant execute on function public.mypro_create_library_item(jsonb,jsonb) to authenticated;

-- A loose note belongs to one generated notebook. Serialize concurrent agent
-- requests, and create the notebook + annotation atomically. Do not merge
-- historical duplicate notebooks or silently choose between them.
create or replace function public.mypro_save_loose_note(p_note jsonb)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare uid uuid := auth.uid(); notebooks uuid[]; notebook uuid; created_id uuid;
  note_kind text; note_body text;
begin
  if uid is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if p_note is null or jsonb_typeof(p_note)<>'object' or p_note-array['kind','title','body','page'] <> '{}'::jsonb then
    raise exception 'Invalid note' using errcode='22023';
  end if;
  note_kind:=coalesce(p_note->>'kind','note'); note_body:=p_note->>'body';
  if note_kind not in ('note','quote','summary','question')
    or note_body is null or length(note_body)=0 or length(note_body)>20000
    or length(p_note->>'title')>300 or (p_note->>'page')::integer<0 then
    raise exception 'Invalid note' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('mypro:loose-notebook:'||uid::text,0));
  select coalesce(array_agg(id),'{}'::uuid[]) into notebooks from public.library_items
    where user_id=uid and type='note' and title='Notes with MyPro';
  if cardinality(notebooks)>1 then
    raise exception 'Multiple Notes with MyPro notebooks exist; choose which notebook to use' using errcode='22023';
  end if;
  notebook:=notebooks[1];
  if notebook is null then
    notebook:=public.mypro_create_library_item('{"type":"note","title":"Notes with MyPro","status":"in_progress"}'::jsonb,'{}'::jsonb);
  end if;
  insert into public.annotations(user_id,library_item_id,kind,title,body,page)
    values(uid,notebook,note_kind,p_note->>'title',note_body,(p_note->>'page')::integer)
    returning id into created_id;
  return created_id;
end $$;
revoke all on function public.mypro_save_loose_note(jsonb) from public,anon,service_role;
grant execute on function public.mypro_save_loose_note(jsonb) to authenticated;
