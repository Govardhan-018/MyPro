-- Token-level matching is insensitive to case, punctuation and word order,
-- and supports partial words and small typos. SECURITY INVOKER preserves RLS.
create extension if not exists pg_trgm with schema extensions;
create or replace function assistant_match_score(q text, target text)
returns real language sql stable security invoker set search_path=public,extensions as $$
  with tokens as (
    select distinct token from regexp_split_to_table(lower(coalesce(q,'')),'[^[:alnum:]]+') token
    where length(token)>1 and token not in ('the','a','an','my','of','about','for','and','what','did','i','read','book','notes','note','find','search','saved','show','me','on','in','with')
  ), scores as (
    select case when position(token in lower(coalesce(target,'')))>0 then 1::real
      else word_similarity(token,lower(coalesce(target,''))) end as score from tokens
  )
  select coalesce(case when min(score)>=0.42 then avg(score)::real else 0::real end,0::real) from scores
$$;
create or replace function assistant_search_library(p_query text,p_type text,p_status text,p_reading boolean)
returns table(id uuid,type text,title text,creator text,status text,progress smallint,accessed_at timestamptz)
language sql stable security invoker set search_path=public,extensions as $$
  select l.id,l.type,l.title,l.creator,l.status,l.progress,l.accessed_at
  from library_items l
  where l.user_id=auth.uid() and (p_type is null or l.type=p_type)
    and (case when p_reading then (l.progress>0 and l.progress<100) or (l.status='in_progress' and l.progress<100)
      else p_status is null or l.status=p_status end)
    and (p_query is null or assistant_match_score(p_query,concat_ws(' ',l.title,l.creator))>0)
  order by (case when p_query is null then 0 else assistant_match_score(p_query,concat_ws(' ',l.title,l.creator)) end) desc,
    (p_reading and l.progress>0 and l.progress<100) desc,l.accessed_at desc nulls last,l.created_at desc
  limit 40
$$;
create or replace function assistant_search_knowledge(p_query text,p_kind text,p_limit int)
returns table(id uuid,kind text,page integer,chapter text,title text,body text,anchor_text text,created_at timestamptz,library_items jsonb)
language sql stable security invoker set search_path=public,extensions as $$
  select a.id,a.kind,a.page,a.chapter,a.title,a.body,a.anchor_text,a.created_at,jsonb_build_object('title',l.title)
  from annotations a join library_items l on l.id=a.library_item_id
  where a.user_id=auth.uid() and l.user_id=auth.uid() and (p_kind is null or a.kind=p_kind)
    and (p_query is null or assistant_match_score(p_query,concat_ws(' ',a.title,a.body,a.anchor_text,a.chapter,l.title))>0)
  order by (case when p_query is null then 0 else assistant_match_score(p_query,concat_ws(' ',a.title,a.body,a.anchor_text,a.chapter,l.title)) end) desc,a.created_at desc
  limit greatest(1,least(coalesce(p_limit,20),50))
$$;
revoke execute on function assistant_search_library(text,text,text,boolean), assistant_search_knowledge(text,text,integer) from public,anon;
grant execute on function assistant_search_library(text,text,text,boolean), assistant_search_knowledge(text,text,integer) to authenticated;
