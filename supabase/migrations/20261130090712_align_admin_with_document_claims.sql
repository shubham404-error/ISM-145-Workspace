do $migration$
declare f text := pg_catalog.pg_get_functiondef('public.workspace_api(text,jsonb)'::regprocedure);
begin
 if strpos(f,$old$'has_collection',c.doc_id is not null$old$)=0
 or strpos(f,$old$'collection_status',coalesce(c.status,'in progress'),'row_count',coalesce(c.row_count,0)$old$)=0
 or strpos(f,$old$left join public.collections c on c.doc_id=d.doc_id),$old$)=0
 or strpos(f,$old$v_name=trim(v_row->>'assigned_analyst');$old$)=0
 or strpos(f,$old$if p_action='admin-documents' then$old$)=0 then raise exception 'Unexpected workspace API definition';end if;
 f:=replace(f,$old$'has_collection',c.doc_id is not null$old$,$new$'has_collection',(c.doc_id is not null or coalesce(u.revision,0)>0)$new$);
 f:=replace(f,$old$'collection_status',coalesce(c.status,'in progress'),'row_count',coalesce(c.row_count,0)$old$,$new$'collection_status',coalesce(u.content->>'status',c.status,'in progress'),'row_count',case when u.revision>0 then jsonb_array_length(u.content->'metrics') else coalesce(c.row_count,0) end$new$);
 f:=replace(f,$old$left join public.collections c on c.doc_id=d.doc_id),$old$,$new$left join public.collections c on c.doc_id=d.doc_id
      left join public.collection_views u on u.doc_id=d.doc_id and u.scope='production' and u.owner_name='' and u.view_name='udcp'),$new$);
 f:=replace(f,$old$v_name=trim(v_row->>'assigned_analyst');$old$,$new$v_name:='';$new$);
 f:=replace(f,$old$if p_action='admin-documents' then$old$,$new$if p_action='admin-assign' then
   raise exception 'Analysts claim documents through Document Sample';
  end if;
  if p_action='admin-documents' then$new$);
 execute f;
end
$migration$;
