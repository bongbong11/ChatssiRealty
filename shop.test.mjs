import assert from 'node:assert/strict';
import test from 'node:test';
import {createShop, draw, odds, structured} from './shop.js';
import {itemFields, injection} from './shop-prompts.js';
import {latestInfo} from './shop-info.js';
import {selectUnique,rememberItems} from './generation.js';

test('paid tiers, adult mode and usable flat records',async()=>{
    for(const row of Object.values(odds))assert.equal(row.reduce((a,b)=>a+b),100);
    assert.equal(draw(1000,'self',true).adultProduct,true);
    let repairs=0;
    const result=await structured('p',itemFields,async()=>'bad',async()=>{repairs++;return '{"name":"책","tmi":"헌책방에서 샀다.","price":4}';},s=>{try{return JSON.parse(s);}catch{return null;}},()=>{},r=>r.name&&r.tmi);
    assert.equal(repairs,1);assert.equal(result.price,'4');assert.equal(result.brand,'');
});
test('adult lottery selects the exact item type before generation',t=>{
    const random=t.mock.method(Math,'random',()=>0.00499);
    for(const cost of [50,150,300,500,1000])assert.equal(draw(cost,'self',true).itemType,'open-cup bra');
    random.mock.mockImplementation(()=>0.005);
    assert.equal(draw(50,'self',true).adultProduct,false);
    assert.equal(draw(1000,'self',true).itemType,'open-cup bra');
});
test('latest enabled block and narrative-only injection',()=>{
    const ctx={chat:[{mes:'[a]old[/a]'},{mes:'[a]new[/a]'},{is_user:true,mes:'[a]user[/a]'}]};
    assert.equal(latestInfo(ctx,[{start:'[a]',end:'[/a]'}]),'[a]new[/a]');
    assert.ok(!injection([{name:'book',cost:987654,rarity:'EPIC'}]).includes('987654'));
});
class Element {
    constructor(){this.nodes=new Map();this.children=[];}
    set innerHTML(v){this.nodes.clear();this.children=[];this.firstElementChild=new Element();this.lastElementChild=new Element();}
    querySelector(s){if(!this.nodes.has(s))this.nodes.set(s,new Element());return this.nodes.get(s);}
    append(...els){this.children.push(...els);}
    setAttribute(){} showModal(){} addEventListener(){} remove(){} close(){}
}
test('shop draws charge once, pending save, injection, deletion and chat change during request',async()=>{
    let id='room A',resolveRequest,dialog;
    const character={house:{},generationHistory:[]},settings={points:2000};
    globalThis.document={querySelector:()=>null,createElement:()=>new Element(),body:{append:d=>{dialog=d;}}};
    const discoveries=[];
    globalThis.toastr={warning(){},info:message=>discoveries.push(message)};
    const body=new Element(),ctx=()=>({chatId:id,name2:'Hero',name1:'Persona',chat:[]});
    const attempts=[];
    const api={ctx,charData:()=>character,settings:()=>settings,esc:String,refresh:()=>shop.render(body),
        save(){},parse:JSON.parse,light:p=>{
            if(p.startsWith('Classify the product'))return Promise.resolve(id==='adult test'?'NO':'YES');
            if(id==='adult test')attempts.push(JSON.parse(p.split('\n\n').at(-1)));
            return new Promise(r=>{resolveRequest=r;});
        },analyzeRequest:async()=>'{"world":"local"}',
        allItems:()=>shop.items(),unique:selectUnique,points:()=>settings.points,record(){},uid:()=>1,ooc:()=>false,remember:rememberItems};
    const shop=createShop(api);shop.render(body);
    const button=(s,i)=>body.firstElementChild.querySelector(s).children[i];
    const tick=()=>new Promise(r=>setImmediate(r));
    body.firstElementChild.querySelector('[data-analysis]').onclick();await tick();
    const attempt=()=>button('.shop-prices',0).onclick();
    attempt();id='room B';resolveRequest('{"name":"old","tmi":"old"}');await tick();
    assert.equal(settings.points,2000);assert.deepEqual(shop.items(),[]);
    id='room A';shop.render(body);
    attempt();const lateResult=resolveRequest;
    attempt();attempt();
    lateResult('{"name":"cancelled","tmi":"late reply"}');await tick();
    assert.equal(settings.points,2000);assert.equal(discoveries.length,0);
    resolveRequest('{"name":"book","tmi":"found at market"}');await tick();
    assert.equal(settings.points,1950);assert.equal(shop.items().length,1);
    assert.equal(discoveries.length,1);assert.match(discoveries[0],/book/);
    body.firstElementChild.querySelector('[data-status]').children[0].onclick();
    dialog.lastElementChild.children[0].onclick();
    button('.shop-list',0).children[0].onclick();dialog.lastElementChild.children[0].onclick();
    assert.equal(shop.active().length,1);id='room B';assert.equal(shop.active().length,0);
    id='room A';shop.render(body);button('.shop-list',0).children[1].onclick();dialog.lastElementChild.children[0].onclick();
    assert.equal(shop.items().length,0);assert.equal(settings.points,1950);
    id='initial house';
    const storeProfile=await shop.analyzeInitial(()=>true,{});
    storeProfile();
    assert.equal(character.shopRooms['chat:initial house'].profile.world,'local');
    assert.equal(await shop.analyzeInitial(()=>true,{}),undefined);
    id='adult test';shop.render(body);
    body.firstElementChild.querySelector('[data-analysis]').onclick();await tick();
    const adult=body.firstElementChild.querySelector('[data-adult]');adult.checked=true;adult.onchange();
    attempt();
    for(let i=0;i<2;i++){resolveRequest('{"name":"임산부 리클라이너","tmi":"휴식용 의자"}');await tick();}
    assert.equal(attempts.length,2);
    assert.ok(attempts[0].itemType);
    for(const key of ['adultProduct','recipient','category','rarity','itemType'])assert.equal(attempts[1][key],attempts[0][key]);
    assert.equal(attempts[1].previousAttempt.rejectedName,'임산부 리클라이너');
    assert.equal(shop.items().length,0);assert.equal(settings.points,1950);
});

const {findCandidates}=await import('./shop-info.js');
test('find selected raw answer even after a newer plain mention; reuse attribute tag on another turn',()=>{
    const ctx={chat:[{mes:'<STATUS lang="ko">\nDay  3\n</STATUS>'},{mes:'Day 3 again'}]};
    const [pattern]=findCandidates(ctx,'day 3');
    assert.equal(pattern.number,1);
    ctx.chat.push({mes:'<status lang="en">Day 4</status>'});
    assert.match(latestInfo(ctx,[pattern]),/Day 4/);
    assert.equal(findCandidates({chat:[{mes:'<상태>서울</상태>'}]},'서울').length,1);
});
