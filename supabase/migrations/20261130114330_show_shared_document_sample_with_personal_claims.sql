do $migration$
declare
 f text := pg_catalog.pg_get_functiondef('public.code_api(text,jsonb)'::regprocedure);
 p text := pg_catalog.pg_get_functiondef('public.practice_api(text,jsonb)'::regprocedure);
 first_pos integer := strpos(f,$anchor$ if p_action='document-sample' then$anchor$);
 next_pos integer := strpos(f,$anchor$ if p_action='self-assign' then$anchor$);
begin
 if first_pos=0 or next_pos<=first_pos then raise exception 'Expected Document Sample branch'; end if;
 f:=left(f,first_pos-1)||$new$ if p_action='document-sample' then
  return jsonb_build_object('documents',coalesce((
   select jsonb_agg(jsonb_build_object(
     'doc_id',d.doc_id,'company_id',d.company_id,'company_name',d.company_name,
     'industry_name',d.industry_name,'form_type',d.form_type,'market',d.market,
     'assigned_to_me',s.scope is not null,'collection_scope',s.scope,
     'collection_status',case s.scope
       when 'production' then coalesce(u.content->>'status',c.status,'in progress')
       when 'practice' then coalesce(pu.content->>'status',pc.status,'in progress')
       else 'Available' end
   ) order by d.company_name,d.doc_id)
   from public.documents d
   left join public.collections c on c.doc_id=d.doc_id and d.assigned_analyst=v_name
   left join public.collection_views u on u.doc_id=d.doc_id and d.assigned_analyst=v_name
     and u.scope='production' and u.owner_name='' and u.view_name='udcp'
   left join public.practice_collections pc on pc.doc_id=d.doc_id and pc.analyst_name=v_name
   left join public.collection_views pu on pu.doc_id=d.doc_id
     and pu.scope='practice' and pu.owner_name=v_name and pu.view_name='udcp'
   cross join lateral (select case
     when pc.doc_id is not null and (d.assigned_analyst is distinct from v_name or (
       (case when u.revision>0 then coalesce(jsonb_array_length(u.content->'metrics'),0) else coalesce(c.row_count,0) end)=0
       and coalesce(u.content->>'status',c.status,'in progress')='in progress'
       and ((case when pu.revision>0 then coalesce(jsonb_array_length(pu.content->'metrics'),0) else coalesce(pc.row_count,0) end)>0
         or coalesce(pu.content->>'status',pc.status,'in progress')<>'in progress')))
       then 'practice'
     when d.assigned_analyst=v_name then 'production'
   end as scope) s
  ),'[]'::jsonb));
 end if;
$new$||substring(f from next_pos);
 if strpos(p,$anchor$'doc_id', d.doc_id, 'industry_name', d.industry_name,$anchor$)=0 then
  raise exception 'Expected practice list shape';
 end if;
 p:=replace(p,$anchor$'doc_id', d.doc_id, 'industry_name', d.industry_name,$anchor$,
   $new$'doc_id', d.doc_id, 'company_name', d.company_name, 'industry_name', d.industry_name,$new$);
 execute f;
 execute p;
end
$migration$;
