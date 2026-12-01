'use strict';

  const importColumns = [
    'CID','Doc ID','Period End Date','Fiscal Year End','Period Number','Report Type',
    'Period Type','Period Length','Period Length Type','Data Point','MSID','AOR',
    'Parent AOR','Master','Segment Type','Value','Magnitude','Unit','Currency','Frequency','Value Type'
  ];
  const headerKey = value => value.trim().toLowerCase().replace(/[ _-]+/g,' ');
  const clean = value => String(value ?? '').trim();

  function importDate(value) {
    let iso=value;
    if (/^\d{1,6}$/.test(value) && Number(value)>60) {
      iso=new Date(Date.UTC(1899,11,30)+Number(value)*86400000).toISOString().slice(0,10);
    } else {
      const us=value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if(us)iso=us[3]+'-'+us[1].padStart(2,'0')+'-'+us[2].padStart(2,'0');
    }
    if(!/^\d{4}-\d{2}-\d{2}$/.test(iso))return '';
    const date=new Date(iso+'T00:00:00Z');
    return Number.isFinite(+date)&&date.toISOString().slice(0,10)===iso?iso:'';
  }

  function prepareExcelImport(input,doc,dictionary,currencies){
    if(!input.length)throw Error('The first sheet has no data rows.');
    if(input.length>50000)throw Error('Import up to 50,000 spreadsheet rows at a time.');
    const expected=importColumns.map(headerKey),found=Object.keys(input[0]).map(headerKey);
    if(expected.length!==found.length||expected.some((key,i)=>key!==found[i])){
      throw Error('The first row must use the 21 UDCP template columns in the order shown below.');
    }
    const points=new Map(dictionary.filter(p=>p.industry===doc.industry_name).map(p=>[p.data_point_id,p]));
    const currencyCodes=new Set(currencies.map(c=>c.id));
    const periods=new Map(), metrics=new Map(), labels=new Map();
    const matching=input.map((source,index)=>({source,index})).filter(({source})=>clean(Object.values(source)[1])===String(doc.doc_id));
    if(!matching.length){
      const ids=[...new Set(input.map(source=>clean(Object.values(source)[1])).filter(Boolean))];
      throw Error('This file has no rows for open Doc ID '+doc.doc_id+'. Doc IDs in the file: '+(ids.slice(0,8).join(', ')||'none')+(ids.length>8?'…':'')+'.');
    }
    matching.forEach(({source,index})=>{
      const [cid,docId,endRaw,fiscalRaw,number,report,type,lengthRaw,lengthType,name,point,aor,parentAor,master,segmentType,value,magnitude,unit,currency,frequency,valueType]=Object.values(source).map(clean);
      const fail=message=>{throw Error('Spreadsheet row '+(index+2)+' (Doc ID '+docId+'): '+message);};
      if(docId!==String(doc.doc_id)||cid!==String(doc.company_id))fail('CID or Doc ID does not match the open document.');
      const definition=points.get(point);
      const normalizeName=s=>s.toLowerCase().replace(/\s+/g,' ');
      if(!definition||normalizeName(name)!==normalizeName(clean(definition.data_point_name)))fail('Data Point and MSID must match the industry dictionary.');
      const end=importDate(endRaw),fiscal=importDate(fiscalRaw);
      if(!end||!fiscal)fail('Enter valid period and fiscal year end dates. Use YYYY-MM-DD.');
      if(!['Current','Historical'].includes(report)||!['Annual','Quarter','Semi-Annual','Weeks','Days'].includes(type)||
        !['0','1','2','3','4'].includes(number)||(type==='Annual')!==(number==='0')||
        !['Months','Weeks','Days'].includes(lengthType)||!/^\d+$/.test(lengthRaw)||Number(lengthRaw)>365){
        fail('Check Report Type, Period Type, Period Number, Period Length and Period Length Type.');
      }
      if(currency&&!currencyCodes.has(currency))fail('Unknown currency '+currency+'.');
      const length=String(Number(lengthRaw)),periodKey=JSON.stringify([end,fiscal,number,report,type,length,lengthType]);
      if(!periods.has(periodKey))periods.set(periodKey,{id:crypto.randomUUID(),end,fiscal,number,report,type,length,lengthType,currency});
      const period=periods.get(periodKey);
      if(period.currency!==currency)fail('Use the same currency for every row in a reporting period.');
      const isMaster=/^(yes|true)$/i.test(master);
      if(!isMaster&&!/^(no|false)$/i.test(master))fail('Master must be Yes or No.');
      if(isMaster&&(parentAor||segmentType||frequency))fail('Leave Parent AOR, Segment Type and Frequency blank on Master rows.');
      if(!isMaster&&(!aor||!segmentType))fail('Segment rows need AOR and Segment Type.');
      if(!isMaster&&!parentAor)fail('Parent AOR is blank. Add a Master row for this MSID with a blank Value if no total is reported, then use its AOR or datapoint name here.');
      const key=JSON.stringify([point,isMaster,aor,parentAor,segmentType]);
      if(!metrics.has(key)){
        const row={id:crypto.randomUUID(),point,aor,segmentType,magnitude,unit,frequency,valueType,values:{},parent:null,depth:isMaster?0:null};
        const record={row,parentAor,fail};
        metrics.set(key,record);
        const label=JSON.stringify([point,aor||(isMaster?definition.data_point_name:'')]);
        if(!labels.has(label))labels.set(label,[]);
        labels.get(label).push(record);
      }
      const {row}=metrics.get(key);
      if([magnitude,unit,frequency,valueType].some((val,i)=>val!==[row.magnitude,row.unit,row.frequency,row.valueType][i]))fail('Use the same metric attributes across periods for this row.');
      if(Object.hasOwn(row.values,period.id))fail('Duplicate metric, segment and reporting period.');
      row.values[period.id]=value;
    });
    if(periods.size>100||metrics.size>5000)throw Error('The collection limit is 100 periods and 5,000 metrics or segments.');
    for(const record of metrics.values()){
      if(record.row.depth===0)continue;
      const parents=labels.get(JSON.stringify([record.row.point,record.parentAor]));
      if(parents?.length!==1)record.fail('Parent AOR must identify exactly one row with the same MSID.');
      record.parent=parents[0];
      record.row.parent=record.parent.row.id;
    }
    const children=new Map(), roots=[];
    for(const record of metrics.values()){
      if(!record.parent){roots.push(record);continue;}
      if(!children.has(record.parent))children.set(record.parent,[]);
      children.get(record.parent).push(record);
    }
    const ordered=[];
    function add(record,depth){
      if(depth>3)record.fail('Segment hierarchy exceeds four layers.');
      record.row.depth=depth;
      ordered.push(record.row);
      for(const child of children.get(record)||[])add(child,depth+1);
    }
    for(const record of roots)add(record,0);
    if(ordered.length!==metrics.size)throw Error('Segment hierarchy contains a circular parent reference.');
    const result={periods:[...periods.values()],metrics:ordered};
    if(new TextEncoder().encode(JSON.stringify({...result,status:'in progress'})).length>900000)throw Error('The imported collection exceeds the save size limit.');
    return {...result,matchedRows:matching.length};
  }


window.ISM_UDCP = {
  create({ root, request, dictionary, currencies, escape, navigate, annotationUrl, methodologyUrl, draftOwner, flushGT, notify, onStatusSaved, excel, intake }) {
    const esc = value => escape(value ?? '');
    const fields = [
      ['end','Period End Date','date'], ['fiscal','Fiscal Year End','date'],
      ['report','Report Type',['Current','Historical']], ['length','Period Length','number'],
      ['lengthType','Period Length Type',['Months','Weeks','Days']],
      ['type','Period Type',['Annual','Quarter','Semi-Annual','Weeks','Days']],
      ['number','Period Number',['0','1','2','3','4']],
      ['currency','Currency',currencies.map(currency => currency.id)]
    ];
    const attributes = [['aor','AOR'], ['magnitude','Magnitude'], ['frequency','Frequency'], ['valueType','Value Type'], ['unit','Unit']];
    const attributeKeys = {magnitude:'magnitude',frequency:'frequency_values',valueType:'value_types',unit:'unit'};
    const choices = value => [...new Set(String(value ?? '').split('|').map(item => item.trim()).filter(Boolean))];
    let active, data, revision, selected, dirty=false, busy=false, compact=false, qcOpen=false;

    function optionList(options, current) {
      return '<option value=""></option>'+options.map(option => `<option value="${esc(option)}"${option===current?' selected':''}>${esc(option)}</option>`).join('');
    }
    function editor(key, label, type, value) {
      if (key==='unit' && Array.isArray(type) && value && !type.includes(String(value))) type=[...type,String(value)];
      const props=`data-field="${esc(key)}" aria-label="${esc(label)}"`;
      return Array.isArray(type)
        ? `<select ${props}>${optionList(type,String(value??''))}</select>`
        : `<input ${props} type="${type}" value="${esc(value)}"${type==='number'?' min="0" step="1"':''}>`;
    }
    const definition = row => dictionary.find(point => point.industry===active.document.industry_name && point.data_point_id===row.point);
    function showPointInfo(row) {
      const point=row && definition(row);
      if(!point)return;
      const dialog=root.querySelector('[data-point-info]');
      const fields=[
        ['Definition',point.data_point_definition],
        ['Data type',point.data_type],
        ['Units',choices(point.unit).join(', ')],
        ['Keywords',choices(point.keywords).join(', ')]
      ];
      dialog.innerHTML='<form method="dialog"><button class="udcp-info-close" aria-label="Close datapoint information" autofocus>×</button>'+
        '<h2 id="udcp-point-info-title">'+esc(point.data_point_name)+'</h2><dl>'+
        fields.filter(([,value])=>value).map(([label,value])=>'<dt>'+label+'</dt><dd>'+esc(value)+'</dd>').join('')+
        '</dl></form>';
      dialog.showModal();
    }
    const rowLabel = row => row.depth
      ? row.aor ?? row.name ?? ''
      : row.aor || definition(row)?.data_point_name || row.point;
    const segmentParents = row => data.metrics.filter(parent => parent.point===row?.point && parent.depth<3);
    const periodLabel = p => [p.report,p.type,p.number!==''&&p.number!=null?`P${p.number}`:'',p.end].filter(Boolean).join(' · ');
    let saveTimer, saving=false, editVersion=0, saveState='idle', saveDetail='';
    const saveLabels={idle:'Ready',pending:'Unsaved',saving:'Saving…',saved:'Saved',error:'Save failed'};
    const missingPeriodFields=()=>data.periods.some(p=>!p.type||!['0','1','2','3','4'].includes(p.number)||((p.type==='Annual')!==(p.number==='0')));
    function status(state,detail=''){
      saveState=state;saveDetail=detail;
      const badge=root.querySelector('.udcp-save-badge');
      if(badge.dataset.state!==state){
        badge.dataset.state=state;
        badge.textContent=saveLabels[state];
      }
      badge.title=detail;
    }
    const collectionStatus = () => data.status || 'in progress';
    const statusLabel = { 'in progress':'In progress', completed:'Completed', junk:'Junk' };
    function refreshCollectionStatus(){
      root.querySelector('.udcp-collection-status').textContent=statusLabel[collectionStatus()];
      root.querySelector('[data-action="complete"]').disabled=collectionStatus()==='completed';
      root.querySelector('[data-action="junk"]').disabled=collectionStatus()==='junk';
    }
    const numberPattern = /^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d*)?|\.\d+)$/;

    function qualityWarnings() {
      const warnings = [];
      const currentEnds = new Set(data.periods.filter(p => p.report === 'Current' && p.end).map(p => p.end));
      for (const period of data.periods) {
        const add = (field, message) => warnings.push({ period, field, message });
        if (!period.end) add('end', 'Period end date is required.');
        if (!period.fiscal) add('fiscal', 'Fiscal year end is required.');
        if (period.end && period.fiscal && period.end > period.fiscal) {
          add('end', 'Period end cannot be later than fiscal year end.');
        }
        if (period.report === 'Current' && period.end && currentEnds.size > 1) {
          add('report', 'Current headers must share one period end date. Use Historical for earlier periods.');
        }
        if (!['Current','Historical'].includes(period.report)) add('report', 'Choose Current or Historical.');
        if (!/^\d+$/.test(String(period.length ?? '')) || Number(period.length)>365) {
          add('length', 'Enter a whole-number period length from 0 to 365.');
        }
        if (!period.lengthType) add('lengthType', 'Choose a period length type.');
        if (!period.type) add('type', 'Choose a period type.');
        if (!['0','1','2','3','4'].includes(period.number)) add('number', 'Choose a period number.');
        else if (period.type && (period.type === 'Annual') !== (period.number === '0')) {
          add('number', 'Use period number 0 for Annual and 1–4 for other period types.');
        }
      }
      const numericValue = raw => {
        const value = String(raw ?? '').trim();
        return numberPattern.test(value) ? Number(value.replaceAll(',','')) : NaN;
      };
      const ytdComparisons = new Map();
      for (const period of data.periods) {
        if (period.type !== 'Quarter' || period.lengthType !== 'Months' ||
            Number(period.length) !== 3 || ![2,3,4].includes(Number(period.number)) || !period.end) continue;
        const candidates = data.periods.filter(ytd => ytd.type === 'Quarter' && ytd.lengthType === 'Months' &&
          Number(ytd.length) > 3 && Number(ytd.number) === Number(period.number) && ytd.end === period.end &&
          ytd.fiscal === period.fiscal && ytd.report === period.report);
        if (candidates.length === 1) ytdComparisons.set(period.id, candidates[0]);
      }
      for (const row of data.metrics) {
        for (const period of data.periods) {
          const raw = String(row.values[period.id] ?? '');
          const value = raw.trim();
          if (!value) {
            if (row.depth) warnings.push({ row, period, field:'value:'+period.id, message:'Enter a value for this segment.' });
            continue;
          }
          const add = (message, code) => warnings.push({ row, period, field:'value:'+period.id, message, code });
          const numeric = numericValue(value);
          const missing = item => !String(item ?? '').trim() || String(item).trim()==='-';
          const frequency = String(row.frequency ?? '').trim();
          const trailing = /^(?:LTM|TTM|LTM\s*\/\s*TTM)$/i.test(frequency);
          const periodNumber = Number(period.number);
          const discreteLength = { Months:[3], Weeks:[12,13], Days:[84,90] }[period.lengthType] || [];
          if (/\s/.test(raw)) add('The value contains whitespace.');
          if (!Number.isFinite(numeric)) {
            add('Invalid value collected. Enter a whole number.', 'DQC_7');
          } else if (!Number.isInteger(numeric)) {
            if (row.valueType && row.valueType !== '-' && row.valueType.trim().toLowerCase() !== 'average') {
              add('A decimal was collected for a value type other than Average.', 'DQC_12');
            } else {
              add('The collected value is not an integer.', 'DQC_7');
            }
          } else if (numeric === 0) {
            add('Verify the zero value against the source.', 'DQC_8');
          }
          const ytd = ytdComparisons.get(period.id);
          const ytdValue = ytd ? numericValue(row.values[ytd.id]) : NaN;
          if (Number.isFinite(numeric) && Number.isFinite(ytdValue) && numeric > ytdValue) {
            add('The discrete value exceeds the comparable YTD value. Verify both against the source.', 'DQC_18');
          }
          if (missing(row.magnitude)) add('Magnitude is missing for this value.', 'DQC_1');
          if (missing(row.unit)) add('Unit is missing for this value.', 'DQC_2');
          if (row.depth && period.type && period.type !== 'Annual' && missing(frequency)) {
            add('Frequency is missing for this non-annual value.', 'DQC_15');
          }
          if (period.type === 'Annual' && !missing(frequency)) {
            if (trailing) add('LTM/TTM frequency cannot be used under an annual header.', 'DQC_21');
            else if (row.depth) add('Frequency should be blank under an annual header.', 'DQC_16');
          }
          if (trailing && [2,3,4].includes(periodNumber) && discreteLength.includes(Number(period.length))) {
            add('LTM/TTM values should be collected under the YTD header.', 'DQC_14');
          }
          if (definition(row)?.unit_currency_factor_flag === 'Currency' && !period.currency &&
              !/^per[\s-]+unit$/i.test(row.unit ?? '')) {
            add('Currency is missing from the reporting period.');
          }
          if (!row.valueType || row.valueType === '-') add('Value type is missing for this value.');
        }
      }
      return warnings;
    }

    function refreshQualityChecks() {
      const warnings = qualityWarnings();
      const count = root.querySelector('.udcp-qc-count');
      const label = 'Quality Checks ('+warnings.length+')';
      if (count.textContent !== label) count.textContent = label;
      const list = root.querySelector('#udcp-qc-list');
      list.innerHTML = warnings.length ? '<ul>'+warnings.map(({ row, period, field, message, code }) => {
        const label = row ? [definition(row)?.data_point_name, row.point, row.depth ? rowLabel(row) : '']
          .filter(Boolean).join(' · ') : 'Reporting period';
        const periodName = periodLabel(period) || 'Period '+(data.periods.indexOf(period)+1);
        return '<li><button type="button" data-action="qc-target" data-qc-row="'+esc(row?.id)+
          '" data-qc-period="'+esc(period.id)+'" data-qc-field="'+esc(field)+'"><strong>Warning</strong> '+
          (code ? esc(code)+' · ' : '')+esc(message)+'<small>'+esc(label)+' · '+esc(periodName)+'</small></button></li>';
      }).join('')+'</ul>' : '<p>No warnings</p>';
    }

    function focusWarning(button) {
      const { qcRow, qcPeriod, qcField } = button.dataset;
      const scope = qcRow
        ? '[data-row="'+CSS.escape(qcRow)+'"]'
        : 'td[data-period="'+CSS.escape(qcPeriod)+'"]';
      const field = root.querySelector(scope+' [data-field="'+CSS.escape(qcField)+'"]');
      if (!field) return;
      field.scrollIntoView({ block:'center', inline:'center' });
      field.focus({ preventScroll:true });
    }

    function refreshPeriodHint(){
      root.querySelector('.udcp-period-hint').hidden=!missingPeriodFields();
    }
    const draftKey = () => 'ism145.udcp.draft:'+JSON.stringify([draftOwner(),active.scope,active.document.doc_id]);
    function cacheDraft(){
      try{localStorage.setItem(draftKey(),JSON.stringify({revision,content:data}));}catch{}
    }
    function scheduleSave(){
      clearTimeout(saveTimer);
      saveTimer=setTimeout(saveLatest,800);
    }
    function changed(nextStatus='in progress'){
      data.status=nextStatus;
      refreshCollectionStatus();
      editVersion++;
      dirty=true;
      cacheDraft();
      status(saving?'saving':'pending');
      refreshPeriodHint();
      refreshQualityChecks();
      scheduleSave();
    }
    async function persistCollection(content){
      const result=await request('save',{scope:active.scope,doc_id:active.document.doc_id,revision,content});
      if(!Number.isInteger(result.revision)||result.revision!==revision+1)throw Error('Save was not confirmed');
      return result.revision;
    }
    async function saveLatest(){
      clearTimeout(saveTimer);
      if(!dirty||saving||busy)return;
      if(missingPeriodFields()&&collectionStatus()!=='junk'){
        status('pending');
        return;
      }
      const version=editVersion;
      const content=structuredClone(data);
      saving=true;
      status('saving');
      try{
        revision=await persistCollection(content);
        onStatusSaved(active.document.doc_id,active.scope,content.status||'in progress',content.metrics.length);
        dirty=version!==editVersion;
        if(dirty){
          cacheDraft();
          status('pending');
        }else{
          try{localStorage.removeItem(draftKey());}catch{}
          status('saved','Latest changes saved · '+new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'}));
        }
      }catch(error){
        status('error',error.message);
      }finally{
        saving=false;
        if(dirty&&version!==editVersion)scheduleSave();
      }
      return !dirty;
    }

    function showExcelImport(){
      const dialog=root.querySelector('[data-editor]');
      dialog.innerHTML=`<h2>Upload Excel collection</h2>
        <p>Use the Collection sheet from the UDCP template as the first worksheet. Upload XLSX or CSV up to 5 MB. Only rows for the open Doc ID are imported.</p>
        <details><summary>Required column order</summary><p>${importColumns.join(' · ')}</p></details>
        <label>Collection file<input type="file" accept=".xlsx,.csv" data-import-file></label>
        <p data-import-error role="status"></p>
        <div data-import-preview></div>
        <div class="udcp-actions"><button type="button" class="btn ghost" data-action="cancel">Cancel</button><button type="button" class="btn" data-apply-import disabled>Apply import</button></div>`;
      const fileInput=dialog.querySelector('[data-import-file]');
      const feedback=dialog.querySelector('[data-import-error]');
      const preview=dialog.querySelector('[data-import-preview]');
      const apply=dialog.querySelector('[data-apply-import]');
      let candidate;
      fileInput.onchange=async()=>{
        const file=fileInput.files[0];
        const version=editVersion;
        const collection=active;
        const draft=data;
        apply.disabled=true;candidate=null;preview.innerHTML='';
        if(!file){feedback.textContent='';return;}
        feedback.textContent='Checking '+file.name+'…';
        fileInput.disabled=true;
        try{
          if(file.size>5000000)throw Error('Maximum file size is 5 MB.');
          let rows;
          if(/\.xlsx$/i.test(file.name))rows=await intake.xlsx(file,true);
          else if(/\.csv$/i.test(file.name))rows=intake.csv(await file.text(),true);
          else throw Error('Choose an XLSX or CSV file.');
          if(!dialog.open||!fileInput.isConnected||active!==collection||data!==draft||editVersion!==version)return;
          const {matchedRows,...imported}=prepareExcelImport(rows,active.document,dictionary,currencies);
          candidate={imported,version,collection,draft};
          const existing=data.metrics.length||data.periods.length;
          const skipped=rows.length-matchedRows;
          feedback.textContent=matchedRows+' data rows for Doc ID '+active.document.doc_id+', '+imported.periods.length+' reporting periods, '+imported.metrics.length+' metric and segment rows.'+
            (skipped?' '+skipped+' rows for other documents will be skipped.':'');
          preview.innerHTML=(existing?'<p>Applying replaces the reporting periods and metric rows in this collection.</p>':'')+
            '<p>First '+Math.min(8,imported.metrics.length)+' metric rows</p><ul>'+
            imported.metrics.slice(0,8).map(row=>'<li>'+esc(definition(row)?.data_point_name||row.point)+(row.aor?' · '+esc(row.aor):'')+'</li>').join('')+'</ul>';
          apply.textContent=existing?'Replace collection':'Apply import';
          apply.disabled=false;
        }catch(error){feedback.textContent=error.message;}
        finally{fileInput.disabled=false;}
      };
      const cancel=dialog.querySelector('[data-action="cancel"]');
      dialog.oncancel=event=>{if(saving)event.preventDefault();};
      apply.onclick=async()=>{
        if(!candidate||busy||saving||active!==candidate.collection||data!==candidate.draft||editVersion!==candidate.version){
          feedback.textContent='The collection or save state changed. Wait for saving to finish and choose the file again.';
          return;
        }
        if((data.metrics.length||data.periods.length)&&!window.confirm('Replace the reporting periods and metric rows in this collection?'))return;
        const content={...data,...candidate.imported,status:'in progress'};
        clearTimeout(saveTimer);
        saving=true;
        fileInput.disabled=apply.disabled=cancel.disabled=true;
        status('saving');
        feedback.textContent='Saving imported collection…';
        try{
          revision=await persistCollection(content);
        }catch(error){
          feedback.textContent='Import could not be saved: '+error.message;
          status('error',error.message);
          return;
        }finally{
          saving=false;
          fileInput.disabled=apply.disabled=cancel.disabled=false;
        }
        data=content;
        selected=null;
        dirty=false;
        try{localStorage.removeItem(draftKey());}catch{}
        status('saved','Imported collection saved');
        dialog.close();
        render();
        onStatusSaved(active.document.doc_id,active.scope,content.status,content.metrics.length);
        notify('Imported collection saved.');
      };
      dialog.showModal();
    }

    async function copyToExcel() {
      const doc=active.document;
      const parents=new Map(data.metrics.map(row=>[row.id,row]));
      const rows=[];
      for(const row of data.metrics){
        const point=definition(row);
        const parent=parents.get(row.parent);
        for(const period of data.periods){
          const value=row.values[period.id] ?? '';
          rows.push([
            doc.company_id,doc.doc_id,period.end,period.fiscal,period.number,
            period.report,period.type,period.length,period.lengthType,
            point?.data_point_name||row.point,row.point,row.aor??row.name,
            parent?rowLabel(parent):'',row.depth?'No':'Yes',row.depth?row.segmentType:'',
            value,row.magnitude,row.unit,period.currency,row.depth?row.frequency:'',
            row.valueType
          ]);
        }
      }
      if(!rows.length){notify('Add at least one metric and one reporting period to copy.');return;}
      const text=excel.tsv(rows);
      try{
        if(window.ClipboardItem&&navigator.clipboard?.write){
          await navigator.clipboard.write([new ClipboardItem({
            'text/plain':new Blob([text],{type:'text/plain'}),
            'text/html':new Blob([excel.html(rows)],{type:'text/html'})
          })]);
        }else{
          await navigator.clipboard.writeText(text);
        }
        notify('Copied '+rows.length+' row(s). Paste as values into cell A2 of the UDCP template.');
      }catch{
        const dialog=root.querySelector('[data-editor]');
        dialog.innerHTML='<h2>Copy to Excel</h2><label>Copy these rows and paste as values into cell A2 of the UDCP template.<textarea rows="6" readonly></textarea></label><button type="button" class="btn ghost" data-action="cancel">Close</button>';
        const field=dialog.querySelector('textarea');
        field.value=text;
        dialog.showModal();
        field.select();
      }
    }

    function render() {
      const scrollers = [...root.querySelectorAll('.udcp-scroll')].map(el => [el.scrollLeft,el.scrollTop]);
      const doc=active.document;
      const metadata=[['Entity info',[['Entity ID',doc.company_id],['Industry',doc.industry_name],['Industry code',doc.industry_code],['Market',doc.market],['Tier',doc.market_tier]]],['Source',[['Document ID',doc.doc_id],['Form type',doc.form_type]]]];
      const pointOptions=dictionary.filter(point=>point.industry===doc.industry_name);
      const annotation=annotationUrl(doc);
      const methodology=methodologyUrl(doc.industry_name);
      const picked=data.metrics.find(row=>row.id===selected);
      root.innerHTML=`
        <header class="udcp-heading"><div><div class="udcp-context">${active.scope==='practice'?'Practice':'Assigned'} · ${esc(doc.doc_id)}</div><h1>${esc(doc.company_name || 'UDCP collection')}</h1><small class="udcp-collection-status"></small></div>
          <span class="udcp-save-badge" role="status" data-state="${saveState}" title="${esc(saveDetail)}">${saveLabels[saveState]}</span><div class="udcp-actions"><button data-action="back" class="btn ghost">← Overview</button>${annotation?`<a class="btn ghost" target="_blank" rel="noopener noreferrer" href="${esc(annotation)}">Open annotation ↗</a>`:''}<a class="btn ghost" target="_blank" rel="noopener noreferrer" href="${esc(methodology)}">Open methodology ↗</a><button class="btn" data-action="save">Save collection</button><button type="button" class="btn ghost" data-action="copy-excel">Copy to Excel</button><button type="button" class="btn ghost" data-action="import-excel">Upload Excel</button><button type="button" class="btn ghost" data-action="complete">Mark as completed</button><button type="button" class="btn ghost danger" data-action="junk">Junk</button></div></header>

        <details class="udcp-panel udcp-meta"><summary>Document metadata</summary><div class="udcp-meta-grid">${metadata.map(([title, entries])=>{
          const populated=entries.filter(([,value])=>value && value!=='-');
          return populated.length?`<section><h3>${title}</h3><dl>${populated.map(([label,value])=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></section>`:'';
        }).join('')}</div></details>
        <section class="udcp-panel"><div class="udcp-bar"><h2>Reporting periods <small>${data.periods.length}</small></h2><button class="btn ghost" data-action="period">+ Add header</button></div>
        <p class="udcp-period-hint"${missingPeriodFields()?'':' hidden'}>Choose Period Type and Period Number for each header. Use 0 for Annual.</p>
        ${data.periods.length?`<div class="udcp-scroll"><table class="udcp-periods"><thead><tr><th scope="col">Header fields</th>${data.periods.map((p,i)=>`<th scope="col" data-period="${esc(p.id)}"><div class="udcp-period-heading"><span>${esc(periodLabel(p)||'Period '+(i+1))}</span><button type="button" class="link" data-action="duplicate" aria-label="Duplicate header ${i+1}">Duplicate</button><button type="button" class="link" data-action="delete-period" aria-label="Delete header ${i+1}">Delete</button></div></th>`).join('')}</tr></thead><tbody>${fields.map(([key,label,type])=>`<tr><th scope="row">${label}</th>${data.periods.map((p,i)=>`<td data-period="${esc(p.id)}">${editor(key,label+' for period '+(i+1),type,p[key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<p class="udcp-empty">Add a reporting period to create the first value column.</p>'}</section>
        <section class="udcp-panel"><div class="udcp-bar"><h2>Industry metrics <small>${data.metrics.length}</small></h2><div class="udcp-actions">
        <button class="btn ghost" data-action="compact">${compact?'Show attributes':'Hide attributes'}</button><button class="btn ghost" data-action="remove-row"${picked?'':' disabled'}>Remove row</button><button class="btn ghost" data-action="segment"${!segmentParents(picked).length?' disabled':''}>+ Add segment</button><button class="btn" data-action="metric"${pointOptions.length?'':' disabled'}>+ Add metric</button></div></div>
        ${data.metrics.length?`<div class="udcp-scroll"><table class="udcp-metrics"><thead><tr><th class="udcp-pin" scope="col">Master</th><th class="udcp-pin" scope="col">Data Point / MSID</th>${compact?'':attributes.map(([,label])=>`<th scope="col">${label}</th>`).join('')}${data.periods.map((p,i)=>`<th scope="col" data-value-period="${esc(p.id)}">${esc(periodLabel(p)||'Period '+(i+1))}</th>`).join('')}</tr></thead><tbody>${data.metrics.map(row=>{
          const point=definition(row);
          return `<tr data-row="${esc(row.id)}" class="${row.id===selected?'udcp-selected':''}"><td><input type="checkbox" aria-label="Master row" disabled${row.depth===0?' checked':''}></td><th scope="row"><div class="udcp-point-label"><button type="button" class="udcp-row-select" style="--depth:${Number(row.depth)||0}" data-action="select"><strong>${esc(point?.data_point_name||row.point)}</strong><small>${esc(row.depth?row.segmentType+' · '+row.point:row.point)}</small></button>${point?.data_point_definition || point?.data_type || point?.keywords ? `<button type="button" class="udcp-point-info" data-action="point-info" aria-haspopup="dialog" aria-label="Information about ${esc(point.data_point_name)}">i</button>` : ''}</div></th>${compact?'':attributes.map(([key,label])=>`<td>${key==='frequency'&&row.depth===0?'<span aria-label="Frequency does not apply to master rows">—</span>':editor(key,label+' for '+(rowLabel(row)||row.point),key==='aor'?'text':choices(point?.[attributeKeys[key]]),(key==='aor' && row.depth ? rowLabel(row) : row[key]))}</td>`).join('')}${data.periods.map((p,i)=>`<td>${editor('value:'+p.id,'Value for period '+(i+1),'text',row.values[p.id])}</td>`).join('')}</tr>`;
        }).join('')}</tbody></table></div>`:`<p class="udcp-empty">${pointOptions.length?'Add a metric from the industry dictionary.':'No dictionary entries are available for this industry.'}</p>`}
        </section>
        <footer class="udcp-qc">
          <div id="udcp-qc-list"${qcOpen?'':' hidden'}></div>
          <button type="button" class="udcp-qc-toggle" data-action="qc-toggle" aria-controls="udcp-qc-list" aria-expanded="${qcOpen}">
            <span class="udcp-qc-count" aria-live="polite"></span><span class="udcp-qc-chevron" aria-hidden="true"></span>
          </button>
        </footer><dialog class="udcp-dialog" data-editor></dialog><dialog class="udcp-dialog udcp-info-dialog" data-point-info aria-labelledby="udcp-point-info-title"></dialog>`;
      refreshQualityChecks();
      refreshCollectionStatus();
      root.querySelectorAll('.udcp-scroll').forEach((el,i)=>{if(scrollers[i])[el.scrollLeft,el.scrollTop]=scrollers[i];});
    }

    function showAdd(segment) {
      const dialog=root.querySelector('[data-editor]');
      const picked=data.metrics.find(row=>row.id===selected);
      const parents=segmentParents(picked);
      const defaultParent=parents.includes(picked)?picked:parents[0];
      const options=segment
        ? choices(definition(picked)?.segment_type||'Business|Business Unit|Geography|Product or Services|Department|Hospital|Healthcare Facility Type|Brands or Franchise|Customer Type|Contract Type|Sales or Distribution Channel|Property Type|Model|Other')
        : dictionary.filter(point=>point.industry===active.document.industry_name).sort((a,b)=>a.data_point_name.localeCompare(b.data_point_name));
      dialog.innerHTML=`<form><h2>${segment?'Add segment':'Add metric'}</h2>${segment
        ? `<label>Segment type<select name="type" required>${optionList(options,'')}</select></label><label>Parent name<select name="parent" required>${parents.map(parent=>`<option value="${esc(parent.id)}"${parent===defaultParent?' selected':''}>${esc(rowLabel(parent)||parent.point)} · ${parent.depth?'Layer '+(parent.depth+1):'Master'} · Row ${data.metrics.indexOf(parent)+1}</option>`).join('')}</select></label><label>AOR<input name="aor" required></label><label style="display:flex;align-items:center;gap:.5rem"><input type="checkbox" name="copy" style="width:auto"> Copy parent attributes</label>`
        : `<label>Data point<select name="point" required><option value=""></option>${options.map(point=>`<option value="${esc(point.data_point_id)}">${esc(point.data_point_name)} · ${esc(point.data_point_id)}</option>`).join('')}</select></label>`}
        <div class="udcp-actions"><button type="button" class="btn ghost" data-action="cancel">Cancel</button><button class="btn">Add</button></div></form>`;
      dialog.querySelector('form').onsubmit=event=>{
        event.preventDefault();
        const fields=new FormData(event.currentTarget);
        const parent=segment?parents.find(item=>item.id===fields.get('parent')):null;
        const aor=segment?fields.get('aor'):'';
        if(segment&&(!parent||!aor.trim())){event.currentTarget.elements.aor.focus();return;}
        const row={id:crypto.randomUUID(),parent:parent?.id??null,depth:parent?parent.depth+1:0,point:parent?parent.point:fields.get('point'),aor,segmentType:segment?fields.get('type'):'',values:{}};
        if(parent&&fields.has('copy')){
          for(const key of Object.keys(attributeKeys)){
            if(key!=='frequency'||parent.depth>0)row[key]=parent[key]??'';
          }
        }
        let at=segment?data.metrics.indexOf(parent)+1:data.metrics.length;
        while(segment&&at<data.metrics.length&&data.metrics[at].depth>parent.depth)at++;
        data.metrics.splice(at,0,row);
        selected=row.id;changed();render();
      };
      dialog.showModal();
    }

    root.addEventListener('input',event=>{
      const field=event.target.dataset.field;
      if(!field)return;
      const period=event.target.closest('[data-period]')?.dataset.period;
      const rowId=event.target.closest('[data-row]')?.dataset.row;
      const record=period?data.periods.find(p=>p.id===period):data.metrics.find(row=>row.id===rowId);
      const value=event.target.value;
      if(field.startsWith('value:'))record.values[field.slice(6)]=value;
      else if(field!=='frequency'||record.depth!==0)record[field]=value;
      else return;
      changed();
    });
    root.addEventListener('change',event=>{
      const id=event.target.closest('[data-period]')?.dataset.period;
      if(!id)return;
      const period=data.periods.find(item=>item.id===id),label=periodLabel(period)||'Period '+(data.periods.indexOf(period)+1);
      root.querySelector(`th[data-period="${id}"] span`).textContent=label;
      const valueHeader=root.querySelector(`th[data-value-period="${id}"]`);
      if(valueHeader)valueHeader.textContent=label;
    });
    root.addEventListener('click',async event=>{
      const button=event.target.closest('[data-action]');
      if(!button||busy)return;
      const action=button.dataset.action;
      if(action==='qc-toggle'){
        qcOpen=!qcOpen;
        button.setAttribute('aria-expanded',String(qcOpen));
        root.querySelector('#udcp-qc-list').hidden=!qcOpen;
        return;
      }
      if(action==='qc-target'){focusWarning(button);return;}
      if(action==='back'){navigate('dashboard');return;}
      if(action==='cancel'){root.querySelector('[data-editor]').close();return;}
      if(action==='point-info'){
        const id=button.closest('[data-row]').dataset.row;
        showPointInfo(data.metrics.find(row=>row.id===id));
        return;
      }
      if(action==='select'){selected=button.closest('[data-row]').dataset.row;
        root.querySelectorAll('[data-row]').forEach(row=>row.classList.toggle('udcp-selected',row.dataset.row===selected));
        root.querySelector('[data-action="remove-row"]').disabled=false;
        root.querySelector('[data-action="segment"]').disabled=!segmentParents(data.metrics.find(row=>row.id===selected)).length;
        return;
      }
      if(action==='remove-row'){
        if(!data.metrics.some(row=>row.id===selected))return;
        const removed=new Set([selected]);
        for(let depth=0;depth<3;depth++){
          for(const row of data.metrics)if(removed.has(row.parent))removed.add(row.id);
        }
        const count=removed.size;
        if(!window.confirm(count===1?'Remove this row and its values?':`Remove this row and its child segments? ${count} rows and their values will be removed.`))return;
        data.metrics=data.metrics.filter(row=>!removed.has(row.id));
        selected=null;
        changed();render();return;
      }
      if(action==='metric'||action==='segment'){showAdd(action==='segment');return;}
      if(action==='compact'){compact=!compact;render();return;}
      if(action==='delete-period'){
        const id=button.closest('[data-period]').dataset.period;
        const hasValues=data.metrics.some(row=>String(row.values[id]??'').length>0);
        if(hasValues&&!window.confirm('Delete this header and its values?'))return;
        data.periods=data.periods.filter(period=>period.id!==id);
        for(const row of data.metrics)delete row.values[id];
        changed();render();return;
      }
      if(action==='period'||action==='duplicate'){
        const source=action==='duplicate'?data.periods.find(p=>p.id===button.closest('[data-period]').dataset.period):null;
        const period={report:'Current',lengthType:'Months',...source,id:crypto.randomUUID()};
        data.periods.splice(source?data.periods.indexOf(source)+1:data.periods.length,0,period);
        changed();render();return;
      }
      if(action==='complete'||action==='junk'){
        if(saving){notify('Wait for the current save to finish, then try again.');return;}
        if(action==='complete'&&missingPeriodFields()){
          notify('Choose a valid Period Type and Period Number before completing.');
          return;
        }
        if(action==='junk'&&!window.confirm('Mark this collection as junk? Its data will be kept.'))return;
        changed(action==='complete'?'completed':'junk');
        const saved=await saveLatest();
        notify(saved?'Collection marked '+collectionStatus()+'.':'Status pending. Check the save indicator and retry if needed.');
        return;
      }
      if(action==='import-excel'){showExcelImport();return;}
      if(action==='copy-excel'){await copyToExcel();return;}
      if(action==='save')await saveLatest();
    });

    return {
      canLeave:()=>!busy&&!saving&&(!dirty||window.confirm('Leave with changes pending? This browser will retain a recovery draft when local storage is available.')),
      clearDirty:()=>{clearTimeout(saveTimer);dirty=false;},
      hasUnsaved:()=>dirty||busy||saving,
      async open(doc_id, scope) {
        if(busy)return;
        const annotationTab=window.open('about:blank','_blank');
        if(annotationTab)annotationTab.opener=null;
        let annotationOpened=false;
        busy=true;
        try{
          if(!await flushGT())return;
          const result=await request('choose',{doc_id,scope,view:'udcp'});
          if(result.view!=='udcp')throw Error('Could not open UDCP for this document.');
          active={scope,document:result.document};data=result.content;revision=result.revision;
          selected=null;dirty=false;compact=false;qcOpen=false;saveState=revision?'saved':'idle';saveDetail='';
          let draft;
          try{draft=JSON.parse(localStorage.getItem(draftKey())||'null');}catch{}
          if(draft?.revision===revision&&draft.content&&window.confirm('Restore unsaved changes from this browser?')){
            data=draft.content;dirty=true;saveState='pending';saveDetail='Recovery draft restored';
          }else if(draft?.content&&draft.revision!==revision){
            saveDetail='Server version loaded. An older browser draft was not applied.';
          }
          render();navigate('udcp');
          const link=annotationUrl(active.document);
          if(link&&annotationTab&&!annotationTab.closed){
            annotationTab.location.replace(link);
            annotationOpened=true;
          }else if(link){root.querySelector('.udcp-heading').title='Use Open annotation if your browser blocked the new tab.';}
        }finally{
          if(annotationTab&&!annotationOpened)annotationTab.close();
          busy=false;
          if(dirty)scheduleSave();
        }
      }
    };
  }
};
