function messages(ctx) {
    return (ctx.chat || []).slice(-100).map((m,i)=>({
        number: Math.max(0,ctx.chat.length-100)+i+1,
        text: !m?.is_user && !m?.is_system && typeof m?.mes==='string' ? m.mes : ''
    })).reverse();
}
const fold = s => s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
const pairKey = p => JSON.stringify([p.mode||'literal',p.start,p.end]);
function scan(text) {
    const blocks=[], stacks=new Map();
    const token=/<(\/?)([\p{L}_][\p{L}\p{N}_:-]*)(?=[\s/>])[^<>]*>|\[(\/?)([\p{L}\p{N}_ :-]+)\]|^(\s{0,3})(`{3,}|~{3,}|-{3,})[^\n]*$/gimu;
    let fence=null;
    for(const m of text.matchAll(token)){
        const finish=m.index+m[0].length;
        if(fence){
            if(m[6]===fence.mark && m[0].trim()===fence.mark){
                blocks.push({...fence.pattern,from:fence.at,to:finish});fence=null;
            }
            continue;
        }
        if(m[6]){
            const mark=m[6];
            if(mark[0]==='-' && m[0].trim()!==mark)continue;
            fence={mark,at:m.index,pattern:{mode:'block',start:m[0].trim(),end:mark}};
            continue;
        }
        const tag=!!m[2], name=(m[2]||m[4]).trim().toLowerCase();
        const start=tag?'<'+name+'>':'['+name+']', end=tag?'</'+name+'>':'[/'+name+']';
        if(!(m[1]||m[3])){
            if(!m[0].endsWith('/>')){const stack=stacks.get(start)||[];stack.push(m.index);stacks.set(start,stack);}
        }else{
            const at=stacks.get(start)?.pop();
            if(at!==undefined)blocks.push({mode:'block',start,end,from:at,to:finish});
        }
    }
    return blocks.filter(b=>b.to-b.from<=8000);
}
export function findCandidates(ctx,query=''){
    const term=fold(query), found=new Map();
    for(const {text,number} of messages(ctx)){
        if(!text||!fold(text).includes(term))continue;
        for(const b of scan(text).sort((a,b)=>(a.to-a.from)-(b.to-b.from)||b.from-a.from)){
            const sample=text.slice(b.from,b.to);
            if(!fold(sample).includes(term))continue;
            const k=pairKey(b);
            if(!found.has(k))found.set(k,{...b,sample,number});
            if(found.size===40)return [...found.values()];
        }
    }
    return [...found.values()];
}
export function latestInfo(ctx,patterns=[]){
    if(!patterns.length)return '';
    for(const {text} of messages(ctx)){
        let best=null;
        const consider=(from,to)=>{if(from>=0&&to>from&&to-from<=8000&&(!best||to>best.to))best={from,to};};
        const blocks=patterns.some(p=>p.mode==='block')?scan(text):[];
        for(const p of patterns){
            if(!p.start||!p.end)continue;
            if(p.mode==='block'){
                for(const b of blocks)if(b.start===p.start&&b.end===p.end)consider(b.from,b.to);
            }else{
                const end=text.lastIndexOf(p.end);
                if(end>=p.start.length)consider(text.lastIndexOf(p.start,end-p.start.length),end+p.end.length);
            }
        }
        if(best)return text.slice(best.from,best.to);
    }
    return '';
}
export function bindInfo(host,ctx,settings,save){
    const patterns=settings.infoBlockPatterns??=[];
    host.innerHTML='<summary>선물상점 인포블록</summary><div class="info-form"><p class="csr-info-help">선물을 뽑을 때 시기·날짜 등의 정보를 확인할 수 있도록, 인포블럭 위치를 지정해 주세요.</p><label>답변 속 날짜·장소 또는 문구 <input data-term placeholder="비워 두면 전체 후보 찾기"></label><button data-find>후보 찾기</button><select data-choices hidden aria-label="인포블록 후보"></select><details data-manual><summary>구분자 직접 입력</summary><label>시작<input data-start></label><label>끝<input data-end></label></details><pre data-preview aria-live="polite">최근 AI 답변에서 등록할 범위를 찾아 주세요.</pre><button data-add disabled>이 형식 등록</button><div data-list></div></div>';
    const q=k=>host.querySelector('[data-'+k+']');
    let selected=null,results=[];
    function preview(p,sample){
        selected=p;q('preview').textContent=sample||'현재 대화에서 이 범위를 찾지 못했어요.';
        q('add').disabled=!p?.start||!p.end||patterns.some(v=>pairKey(v)===pairKey(p));
    }
    function choose(){
        const b=results[Number(q('choices').value)];
        if(!b)return;
        q('start').value=b.start;q('end').value=b.end;
        preview({mode:b.mode,start:b.start,end:b.end},b.sample);
    }
    function find(){
        results=findCandidates(ctx,q('term').value);const select=q('choices');select.replaceChildren();
        select.hidden=!results.length;
        results.forEach((b,i)=>select.add(new Option('#'+b.number+' · '+b.start+' … '+b.end,String(i))));
        if(results.length){select.value='0';choose();}
        else{q('start').value=q('end').value='';preview(null,'일치하는 블록이 없어요. 짧은 문구로 찾거나 구분자를 직접 입력해 주세요.');}
    }
    q('find').onclick=find;q('choices').onchange=choose;
    q('term').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();find();}};
    q('start').oninput=q('end').oninput=()=>{const p={start:q('start').value,end:q('end').value};preview(p,latestInfo(ctx,[p]));};
    function list(){
        q('list').replaceChildren();
        for(const p of patterns){
            const row=document.createElement('div'),label=document.createElement('span'),remove=document.createElement('button');
            label.textContent=p.start+' … '+p.end;remove.textContent='🗑';remove.setAttribute('aria-label',label.textContent+' 삭제');
            remove.onclick=()=>{patterns.splice(patterns.indexOf(p),1);save();list();if(selected)preview(selected,q('preview').textContent);};
            row.append(label,remove);q('list').append(row);
        }
    }
    q('add').onclick=()=>{if(selected&&!q('add').disabled){patterns.push(selected);save();list();q('add').disabled=true;}};
    list();
}
