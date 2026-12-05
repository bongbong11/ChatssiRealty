function recentMessages(ctx) {
    return (ctx.chat || []).slice(-100).reverse().filter(m=>!m.is_user && !m.is_system && typeof m.mes==='string');
}
export function latestInfo(ctx, patterns = []) {
    for (const m of recentMessages(ctx)) {
        for (const {start,end} of patterns) {
            if (!start || !end) continue;
            const finish=m.mes.lastIndexOf(end);
            const begin=m.mes.lastIndexOf(start,finish-start.length);
            if(begin>=0 && finish>=begin+start.length && finish-begin<4000)
                return m.mes.slice(begin,finish+end.length);
        }
    }
    return '';
}
export function bindInfo(host,ctx,settings,save) {
    const patterns=settings.infoBlockPatterns??=[];
    host.innerHTML='<summary>선물상점 인포블록</summary><p>최근 답변에서 날짜나 장소 문구를 찾아 범위를 확인하거나 구분자를 직접 입력해 주세요.</p><input placeholder="검색할 문구"><button type="button">자동 찾기</button><select hidden aria-label="찾은 범위"></select><input placeholder="시작 문자열"><input placeholder="종료 문자열"><pre></pre><button type="button">등록</button><div></div>';
    const [needle,start,end]=host.querySelectorAll('input');
    const [find,add]=host.querySelectorAll('button');
    const candidates=host.querySelector('select'),preview=host.querySelector('pre');
    function show(){preview.textContent=latestInfo(ctx,[{start:start.value,end:end.value}])||'현재 채팅에서 일치하는 범위가 없어요.';}
    function apply(){const pair=JSON.parse(candidates.value);start.value=pair[0];end.value=pair[1];show();}
    find.onclick=()=>{
        const term=needle.value.trim();
        if(!term)return;
        candidates.replaceChildren();
        const m=recentMessages(ctx).find(m=>m.mes.includes(term));
        if(m){
            const at=m.mes.indexOf(term),before=m.mes.slice(0,at);
            const pairs=[...before.matchAll(/<([\w:-]+)>/g)].reverse().map(x=>[x[0],'</'+x[1]+'>']);
            pairs.push(...[...before.matchAll(/\[([\w가-힣 :-]+)\]/g)].reverse().map(x=>[x[0],'[/'+x[1]+']']),['```','```'],['---','---']);
            for(const [a,b] of pairs){
                const i=before.lastIndexOf(a),j=m.mes.indexOf(b,at+term.length);
                if(i<0||j<0||j-i>4000||m.mes.slice(i+a.length,at).includes(b))continue;
                const value=JSON.stringify([a,b]);
                if(!Array.from(candidates.options).some(o=>o.value===value))candidates.add(new Option(a+' … '+b,value));
            }
        }
        candidates.hidden=!candidates.length;
        if(candidates.length)apply();else preview.textContent='구분자를 직접 입력해 주세요.';
    };
    candidates.onchange=apply;start.oninput=end.oninput=show;
    function list(){
        const container=host.lastElementChild;container.replaceChildren();
        for(const p of patterns){
            const remove=document.createElement('button');remove.type='button';
            remove.textContent=p.start+' … '+p.end+' 🗑';remove.onclick=()=>{patterns.splice(patterns.indexOf(p),1);save();list();};container.append(remove);
        }
    }
    add.onclick=()=>{
        if(!start.value||!end.value||patterns.some(p=>p.start===start.value&&p.end===end.value))return;
        patterns.push({start:start.value,end:end.value});save();list();show();
    };
    list();
}
