/**
 * 🏠 그남의 집 v0.1 (구 챗씨부동산)
 * SillyTavern Extension
 * 거주지(주소/구조) + 소지품 인벤토리 + 자체 포인트
 */

import { event_types } from '../../../events.js';
import {
    buildWorldClassifyPrompt,
    buildAddressGeneratePrompt,
    buildHouseMovePrompt,
    buildItemPoolPrompt,
    buildFoodListPrompt,
    buildLorebookExportPrompt,
    buildSpaceLabelsPrompt,
    buildDiscoveryCheckPrompt,
    buildItemInjectionText,
    buildFoodBundleInjectionText,
} from './prompts.js';
import { rememberItems, planBatch, selectUnique, finalizeBatch } from './generation.js';

import { createShop } from './shop.js';
import { injection as giftInjection } from './shop-prompts.js';

let giftShop;
function getGiftShop() {
    return giftShop ??= createShop({
        ctx: () => SillyTavern.getContext(), charData: getCharData, settings: getSettings,
        save, esc, parse: parseJSON, light: callAILight,
        analyzeRequest: async (prompt,signal) => callAILight((await buildManualContext(true)) + '\n\n' + prompt,signal),
        allItems: gatherAllItems, unique: selectUnique, points: getTotalPoints,
        record: recordPointChange, remember: rememberItems, uid, ooc: isOOCOnly,
        refresh() {
            if (state.currentTab === 'shop' && state.isPanelOpen) renderBody();
            else { refreshHeaderPoints(); refreshHeaderInjectBadge(); }
        },
    });
}
const MODULE_NAME = 'chatssi_realestate';
const BASE_POINTS = 1000;
const REFILL_INTERVAL_MS = 1 * 60 * 60 * 1000; // 1시간
const REFILL_AMOUNT = 10;
// 보상이 클수록 당첨 확률(weight)은 낮아짐 — 합 100 기준 비중
const ROULETTE_OUTCOMES = [
    { key: 'lose', label: '꽝', pct: -100, weight: 15, color: '#5b5650' },
    { key: 'p10', label: '+10%', pct: 10, weight: 35, color: '#f3c969' },
    { key: 'p30', label: '+30%', pct: 30, weight: 25, color: '#e8a13d' },
    { key: 'p50', label: '+50%', pct: 50, weight: 15, color: '#d97b29' },
    { key: 'p70', label: '+70%', pct: 70, weight: 7, color: '#c0392b' },
    { key: 'p100', label: '+100%', pct: 100, weight: 3, color: '#8e44ad' },
];
const ITEM_CAP = 12;

const SPACES = [
    { key: 'kitchen', label: '주방', emoji: '🍳', food: true },
    { key: 'living',  label: '거실', emoji: '🛋️', food: false },
    { key: 'bath',    label: '욕실', emoji: '🛁', food: false },
    { key: 'bedroom', label: '침실', emoji: '👗', food: false },
    { key: 'study',   label: '서재', emoji: '📚', food: false },
    { key: 'garage',  label: '차고', emoji: '🚗', food: false },
    { key: 'storage', label: '창고', emoji: '📦', food: false },
    { key: 'secret',  label: '비밀수집', emoji: '🗃️', food: false, isCollection: true },
];

const WORLD_CATS = ['자동감지', '현실', '판타지', '시대극', '메이저IP'];
const WORLD_CAT_MAP = { '현실': 'REALISTIC', '판타지': 'FANTASY', '시대극': 'HISTORICAL', '메이저IP': 'MAJOR_IP' };

// ─── 컬러 토큰 ──────────────────────────────
// 탭1(거주지) = Deed/문서 톤, 탭2(소지품) = 귀여운 인벤토리 톤
const DEED = {
    bg: '#F7F3EA', bgCard: '#ffffff', ink: '#2B3A55',
    stamp: '#B33A3A', gold: '#C9A227', line: '#D8D2C2',
};
const CUTE = {
    bg: '#FFE8EF', bgCard: '#ffffff', text: '#3D2C3D',
    lav: '#C9B8FF', mint: '#BFEFDB', yellow: '#FFE177',
};

// ─── 기본 설정 ──────────────────────────────
const defaultSettings = {
    points: 0,
    lifetimePoints: 0,
    pointHistory: [],
    lastRefillAt: 0,
    selectedProfileName: null,
    maxTokens: 4000,
    outputLanguage: 'ko', // 'ko' | 'en'
    chatHistoryCount: 30, // buildManualContext에서 가져올 최근 채팅 메시지 개수
    discoveryEnabled: false, // 🎁 발견 기능 — 매턴 토큰 나가니까 기본 OFF, 원하는 사람만 켜기
    perChar: {}, // { [charKey]: { house:{current,history}, spaces:{key:[..]}, pantry:[], fridge:[] } }
};
const DISCOVERY_QUEUE_CAP = 12;
const DISCOVERY_READ_COUNT = 4; // 발견 판단에 읾을 최근 메시지 개수 (유저2+AI2)
const DISCOVERY_COOLDOWN_TURNS = 2; // 트리거 직후 최소 안전장치 (이후엔 모델이 장면연장 여부를 직접 판단)
const DISCOVERY_QUALITY_THRESHOLD = 7; // qualityScore가 이 이상이어야 실제로 발동 (10점 만점, 코드단 하드게이트)

// ─── 상태 ──────────────────────────────────
let state = {
    isPanelOpen: false,
    currentTab: 'house', // 'house' | 'items'
    currentSpace: 'bedroom',
    currentCategory: '자동감지',
    foodSubview: null, // null | 'pantry' | 'fridge'
};

// ─── 유틸 ──────────────────────────────────
function getSettings() {
    const ctx = SillyTavern.getContext();
    if (!ctx.extensionSettings[MODULE_NAME]) ctx.extensionSettings[MODULE_NAME] = structuredClone(defaultSettings);
    const s = ctx.extensionSettings[MODULE_NAME];
    for (const key of Object.keys(defaultSettings)) {
        if (s[key] === undefined) s[key] = structuredClone(defaultSettings[key]);
    }
    return s;
}
function save() { SillyTavern.getContext().saveSettingsDebounced(); }
function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function filterPhoneTrigger(t) {
    return (t || '').replace(/<phone_trigger[^>]*>[\s\S]*?<\/phone_trigger>/gi, '').trim();
}
// (OOC: ...) 전체를 감싸거나, 메시지가 OOC: 로 시작하는 경우 등 — "롤플 서술이 아니라 순수
// OOC 대화"로 판단되면 true. 본문 일부에 OOC가 섞여있는 정도는 정상 narrative로 취급.
function isOOCOnly(text) {
    const t = (text || '').trim();
    if (!t) return true;
    // 전체가 하나의 (OOC: ...) 괄호로만 이루어진 경우
    if (/^\(\s*OOC[\s:][\s\S]*\)$/i.test(t)) return true;
    // "OOC:" 로 시작해서 그게 메시지 대부분을 차지하는 경우 (narrative 거의 없음)
    if (/^OOC[\s:]/i.test(t) && t.length < 300) return true;
    return false;
}
function uid() { return Math.random().toString(36).slice(2, 10); }
// 가끔 AI가 emoji 필드에 실제 이모지 대신 "헬멧"같은 텍스트 단어를 써버리는 경우의 안전장치 —
// 한글/영문 글자가 섞여있으면 이모지가 아니라 텍스트로 판단하고 기본 이모지로 대체
function safeEmoji(s) {
    if (!s || /[가-힣a-zA-Z]/.test(s)) return '📦';
    return s;
}
// 비동기 생성(AI 호출) 완료 후 DOM을 갱신할 때, 그 사이 유저가 탭을 옮겨서 해당 요소가
// 이미 사라졌을 수 있음 — 그런 경우 조용히 무시 (데이터 자체는 이미 save()로 저장됐으니 안전,
// 다음에 그 탭 다시 열면 최신 데이터로 보임).
function setInnerHTML(id, html) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
    return !!el;
}

// ─── 탭2 주입(inject) — generate_interceptor 사용 ───
// setExtensionPrompt(position/depth)는 Post-History Instructions보다 앞에 끼어들 수 있어서
// (다른 확장 로그에서 PME가 generate_interceptor 쓰는 걸 확인) 우리도 생성 직전 chat 배열을
// 직접 건드리는 인터셉터 방식으로 전환 — 이러면 PHI를 포함해 진짜로 모든 것보다 뒤에 들어감.
function collectActiveInjectionText(type) {
    const data = getCharData();
    const parts = [];
    for (const spaceKey of Object.keys(data.spaces || {})) {
        const slot = data.spaces[spaceKey];
        if (slot?.empty) continue;
        for (const it of slot?.items || []) {
            if (it.injected) parts.push(buildItemInjectionText(it));
        }
    }
    for (const subtype of ['pantry', 'fridge']) {
        if (data[`${subtype}BundleInjected`]) {
            const list = (data[subtype]?.list || []).filter((it) => it.unlocked);
            if (list.length) parts.push(buildFoodBundleInjectionText(subtype, list));
        }
        for (const it of data[subtype]?.list || []) {
            if (it.injected) parts.push(buildItemInjectionText(it));
        }
    }
    for (const it of data.secretCollection?.list || []) {
        if (it.injected) parts.push(buildItemInjectionText(it));
    }
    if (type !== 'quiet') {
        const gifts = getGiftShop().active();
        if (gifts.length) parts.push(giftInjection(gifts));
    }
    return parts.join('\n\n');
}
// manifest.json의 "generate_interceptor": "csrGenerateInterceptor"가 이 이름으로 전역에서 찾음
// ⚠ 진짜 원인 발견: ST의 coreChat 배열 원소는 {role, content}가 아니라 {mes, is_user, name, extra}
// 형태임 (openai.js의 setOpenAIMessages, script.js의 formatMessageHistoryItem 둘 다 .mes/.is_user를
// 읽음). {role:'user', content:text}로 push했던 건 형태 자체가 안 맞아서 다운스트림에서 통째로
// 무시된 거였음 — 그래서 태그가 "아예 없었던" 것. 올바른 형태로 수정.
window.csrGenerateInterceptor = function (chat, _contextSize, _abort, _type) {
    try {
        const text = collectActiveInjectionText(_type);
        console.log(`[${MODULE_NAME}] generate_interceptor 호출됨. chat 배열?`, Array.isArray(chat), '| 주입할 텍스트 있음?', !!text, '| 텍스트:', text);
        if (text && Array.isArray(chat)) {
            const personaName = SillyTavern.getContext()?.name1 || 'You';
            chat.push({ mes: text, is_user: true, name: personaName, extra: {} });
            console.log(`[${MODULE_NAME}] 주입 완료. 최종 chat 길이:`, chat.length, '| 마지막 항목:', chat[chat.length - 1]);
        }
    } catch (e) { console.warn(`[${MODULE_NAME}] generate_interceptor 실패:`, e.message); }
};
// 인터셉터가 매 생성 시점에 현재 상태를 그대로 읽어가기 때문에, setExtensionPrompt 방식과 달리
// "다시 등록"해줄 필요가 없음 — 토글만 데이터에 저장해두면 끝.

// ─── 캐릭터 키 (캐릭터 단위로 데이터 보관 — chat 단위 아님) ───
function getCharKey() {
    const ctx = SillyTavern.getContext();
    const char = ctx.characters?.[ctx.characterId];
    return char?.avatar || ctx.name2 || 'default';
}
function getCharacterStore() {
    const s = getSettings();
    const key = getCharKey();
    if (!s.perChar[key]) {
        s.perChar[key] = { house: { current: null, history: [] }, spaces: {}, pantry: null, fridge: null, discovery: { queue: [] }, secretCollection: { list: [] }, updatedAt: Date.now() };
    }
    const d = s.perChar[key];
    if (!d.discovery) d.discovery = { queue: [] }; // 기존 캐릭터 데이터 마이그레이션 안전망
    if (!d.secretCollection) d.secretCollection = { list: [] };
    return d;
}
function currentRoomKey() {
    const id = SillyTavern.getContext().chatId;
    return id ? 'chat:' + id : '';
}
function emptyRoom() {
    return {house:{current:null,history:[]},spaces:{},pantry:null,fridge:null,
        discovery:{queue:[]},secretCollection:{list:[]},updatedAt:Date.now()};
}
function legacyRoom(base,key) {
    const {roomOverrides,shopRooms,legacyRoomOwner,...data}=base;
    const copy=structuredClone(data);
    if(shopRooms?.[key])copy.shopRooms={[key]:structuredClone(shopRooms[key])};
    return copy;
}
function getCharData() {
    const base=getCharacterStore(),key=currentRoomKey();
    if(!key)return base;
    base.roomOverrides??={};
    base.legacyRoomOwner??=Object.keys(base.roomOverrides)[0];
    if(!base.roomOverrides[key]){
        const adopt=!base.legacyRoomOwner||!!base.shopRooms?.[key];
        base.roomOverrides[key]=adopt?legacyRoom(base,key):emptyRoom();
        base.legacyRoomOwner??=key;
        save();
    }
    return base.roomOverrides[key];
}
function resetCurrentRoom(houseOnly=false) {
    const key=currentRoomKey();
    if(!key)return;
    const base=getCharacterStore(),previous=getCharData(),next=emptyRoom();
    if(houseOnly){
        const {house,...rest}=previous;
        Object.assign(next,structuredClone(rest));
    }
    createBackup('채팅방 초기화 전 자동 사본');
    base.roomOverrides[key]=next;
    save();
}
function inheritRoom(sourceKey) {
    const base=getCharacterStore(),key=currentRoomKey();
    if(!key)throw Error('채팅방을 먼저 열어 주세요.');
    const source=sourceKey==='legacy'?legacyRoom(base,key):base.roomOverrides?.[sourceKey]||
        (base.shopRooms?.[sourceKey]?{...emptyRoom(),shopRooms:{[sourceKey]:base.shopRooms[sourceKey]}}:null);
    if(!source)throw Error('원본 기록을 찾지 못했어요.');
    const copy=structuredClone(source);
    const gift=copy.shopRooms?.[sourceKey==='legacy'?key:sourceKey];
    delete copy.shopRooms;
    if(gift)copy.shopRooms={[key]:gift};
    createBackup('기록 계승 전 자동 사본');
    base.roomOverrides[key]=copy;
    save();
}
function cleanUnusedData() {
    let count=0;
    for(const base of Object.values(getSettings().perChar)){
        for(const data of [base,...Object.values(base.roomOverrides||{})]){
            for(const field of ['shopRooms','spaceLabels']){
                if(data[field]&&typeof data[field]==='object'&&Object.keys(data[field]).length===0){
                    delete data[field];count++;
                }
            }
        }
    }
    save();
    return count;
}
function backupSettings(settings) {
    const {points,lifetimePoints,lastRefillAt,pointHistory,...records}=settings;
    return structuredClone(records);
}
const BACKUP_STORE='chatssi_realestate_backups';
function savedBackups() {
    const settings=SillyTavern.getContext().extensionSettings;
    return settings[BACKUP_STORE]??=[];
}
function createBackup(label='직접 만든 백업') {
    if(!currentRoomKey())throw Error('채팅방을 먼저 열어 주세요.');
    const payload={format:'ChatssiRealty-backup',version:3,createdAt:new Date().toISOString(),
        characterKey:getCharKey(),roomKey:currentRoomKey(),room:roomSnapshot(getCharData(),currentRoomKey(),currentRoomKey())};
    const entry={id:uid(),label,characterKey:payload.characterKey,roomKey:payload.roomKey,createdAt:payload.createdAt,raw:JSON.stringify(payload)};
    savedBackups().unshift(entry);
    save();
    return entry;
}
function exportBackup(entry) {
    const url=URL.createObjectURL(new Blob([entry.raw],{type:'application/json'}));
    const link=document.createElement('a');
    const name=(entry.roomKey||'기존백업').replace(/^chat:/,'').replace(/[\\/:*?"<>|]/g,'_');
    const date=new Date(entry.createdAt);
    const stamp=[date.getFullYear(),date.getMonth()+1,date.getDate(),date.getHours(),date.getMinutes(),date.getSeconds()].map(value=>String(value).padStart(2,'0')).join('-');
    link.href=url;link.download=name+'-'+stamp+'.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function downloadBackup() {
    createBackup();
    renderBody();
    document.getElementById('csr-backup-list').open=true;
    toastr.success('백업 목록에 저장했어요.');
}
function recoverBackup(text) {
    const payload=JSON.parse(text,(key,value)=>{
        if(['__proto__','constructor','prototype'].includes(key))throw Error('허용되지 않는 백업 키예요.');
        return value;
    });
    const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
    const single=payload?.version===3;
    if(single&&(!payload.characterKey||!payload.roomKey||typeof payload.characterKey!=='string'||typeof payload.roomKey!=='string'))throw Error('백업의 채팅방 식별값이 없어요.');
    const data=single?{perChar:{[payload.characterKey]:{...emptyRoom(),roomOverrides:{[payload.roomKey]:payload.room}}}}:payload?.settings;
    if(payload?.format!=='ChatssiRealty-backup'||![1,2,3].includes(payload.version)||!object(data)||!object(data.perChar)){
        throw Error('그남의 집 백업 형식을 읽을 수 없어요. 원본 파일은 보존돼요.');
    }
    const warnings=[];
    const warn=(path,action)=>warnings.push(path+' — '+action);
    let rooms=0,items=0;
    function records(value,path) {
        if(!Array.isArray(value)){
            if(value!==undefined)warn(path,'목록 형식 손상, 빈 목록으로 복구');
            return [];
        }
        const result=value.filter(entry=>object(entry)&&typeof entry.name==='string'&&entry.name.trim());
        if(result.length!==value.length)warn(path,(value.length-result.length)+'개 손상 항목 제외');
        items+=result.length;
        return structuredClone(result);
    }
    function room(value,path) {
        if(!object(value)||!['house','spaces','discovery','secretCollection','shopRooms','characterProfileSummary','roomOverrides'].some(key=>key in value)){
            warn(path,'기록 형식 손상, 해당 묶음 제외');
            return null;
        }
        const result={...structuredClone(value),...emptyRoom()};
        for(const [key,entry] of Object.entries(value)){
            if(!['house','spaces','pantry','fridge','discovery','secretCollection','shopRooms','roomOverrides'].includes(key))result[key]=structuredClone(entry);
        }
        for(const key of ['house','spaces','discovery','secretCollection']){
            if(!object(value[key]))warn(path+'.'+key,'빠진 기본 항목 보완');
        }
        const house=object(value.house)?value.house:{};
        result.house={...house,current:object(house.current)?house.current:null,
            history:Array.isArray(house.history)?house.history.filter(object):[]};
        if(house.current!=null&&!object(house.current))warn(path+'.house.current','손상된 집 제외');
        if(house.history!==undefined&&(!Array.isArray(house.history)||result.house.history.length!==house.history.length))warn(path+'.house.history','손상된 이사 기록 제외');
        for(const [key,slot] of Object.entries(object(value.spaces)?value.spaces:{})){
            if(!object(slot)){warn(path+'.spaces.'+key,'손상된 공간 제외');continue;}
            result.spaces[key]={...slot,items:records(slot.items,path+'.spaces.'+key)};
        }
        for(const key of ['pantry','fridge']){
            if(value[key]!=null){
                if(object(value[key]))result[key]={...value[key],list:records(value[key].list,path+'.'+key)};
                else warn(path+'.'+key,'손상된 음식 목록 제외');
            }
        }
        result.discovery={...(object(value.discovery)?value.discovery:{}),queue:records(value.discovery?.queue,path+'.discovery')};
        result.secretCollection={list:records(value.secretCollection?.list,path+'.secretCollection')};
        if(value.generationHistory!==undefined)result.generationHistory=records(value.generationHistory,path+'.generationHistory');
        if(value.shopRooms!==undefined){
            result.shopRooms={};
            if(!object(value.shopRooms))warn(path+'.shopRooms','손상된 선물 묶음 제외');
            for(const [key,shop] of Object.entries(object(value.shopRooms)?value.shopRooms:{})){
                if(!object(shop)){warn(path+'.shopRooms.'+key,'손상된 상점 제외');continue;}
                const entry={...shop,items:records(shop.items,path+'.shopRooms.'+key),
                    target:['self','persona','random'].includes(shop.target)?shop.target:'random',adult:shop.adult===true};
                if(shop.profile!==undefined){
                    if(object(shop.profile))entry.profile=Object.fromEntries(Object.entries(shop.profile).filter(([,v])=>typeof v==='string'));
                    else {delete entry.profile;warn(path+'.shopRooms.'+key+'.profile','손상된 분석 제외');}
                }
                if(shop.pending!==undefined){
                    const pending=records([shop.pending],path+'.shopRooms.'+key+'.pending');
                    if(pending.length)entry.pending=pending[0];else delete entry.pending;
                }
                result.shopRooms[key]=entry;
            }
        }
        rooms++;
        return result;
    }
    const perChar={};
    for(const [key,value] of Object.entries(data.perChar)){
        const base=room(value,key);
        if(!base)continue;
        if(value.roomOverrides!==undefined){
            base.roomOverrides={};
            if(!object(value.roomOverrides))warn(key+'.roomOverrides','손상된 채팅방 묶음 제외');
            for(const [id,entry] of Object.entries(object(value.roomOverrides)?value.roomOverrides:{})){
                const recovered=room(entry,key+'.'+id);
                if(recovered)base.roomOverrides[id]=recovered;
            }
        }
        perChar[key]=base;
    }
    if(Object.keys(data.perChar).length&&!Object.keys(perChar).length)throw Error('복구할 수 있는 캐릭터 기록을 찾지 못했어요. 원본 파일과 현재 기록은 보존돼요.');
    return {settings:{perChar},warnings,characters:Object.keys(perChar).length,rooms,items,single};
}
function validateBackup(text) {
    return recoverBackup(text).settings;
}
function roomSnapshot(source,sourceKey,targetKey) {
    const {roomOverrides,shopRooms,legacyRoomOwner,...data}=structuredClone(source);
    if(shopRooms?.[sourceKey])data.shopRooms={[targetKey]:shopRooms[sourceKey]};
    return data;
}
function backupChoices(recovered,onlyCharacter) {
    const choices=[];
    for(const [characterKey,base] of Object.entries(recovered.settings.perChar)){
        if(onlyCharacter&&characterKey!==onlyCharacter)continue;
        for(const [key,data] of Object.entries(base.roomOverrides||{})){
            choices.push({characterKey,key,room:data,label:characterKey+' / '+key.replace(/^chat:/,'')});
        }
        if(recovered.single)continue;
        for(const key of Object.keys(base.shopRooms||{})){
            if(!base.roomOverrides?.[key])choices.push({characterKey,key,room:base,label:characterKey+' / '+key.replace(/^chat:/,'')+'（기존 기록）'});
        }
        choices.push({characterKey,key:'legacy',room:base,label:characterKey+' / 기존 공용 기록'});
    }
    return choices;
}
function chooseBackupRoom(choices) {
    if(!choices.length)throw Error('이 캐릭터에 해당하는 채팅방 기록이 없어요.');
    if(choices.length===1)return Promise.resolve(choices[0]);
    return new Promise(resolve=>{
        const dialog=document.createElement('dialog');
        dialog.id='csr-shop-dialog';dialog.style.height='fit-content';
        dialog.innerHTML='<h3>복원할 채팅방 선택</h3><select>'+choices.map((choice,i)=>'<option value="'+i+'">'+esc(choice.label)+'</option>').join('')+'</select><div class="shop-actions"><button data-select>선택</button><button data-cancel>취소</button></div>';
        let selected;
        dialog.querySelector('[data-select]').onclick=()=>{selected=choices[Number(dialog.querySelector('select').value)];dialog.close();};
        dialog.querySelector('[data-cancel]').onclick=()=>dialog.close();
        dialog.addEventListener('close',()=>{dialog.remove();resolve(selected);},{once:true});
        document.body.append(dialog);dialog.showModal();
    });
}
async function previewBackup(raw) {
    try{
        if(!currentRoomKey())throw Error('복원할 채팅방을 먼저 열어 주세요.');
        const target=getCharData(),key=currentRoomKey(),character=getCharKey();
        const recovered=recoverBackup(raw);
        const source=await chooseBackupRoom(backupChoices(recovered,character));
        if(!source)return;
        const {Popup,POPUP_RESULT}=SillyTavern.getContext();
        const details='불러올 기록 '+source.label+'\n복원할 현재 채팅방 '+key.replace(/^chat:/,'')+
            '\n\n'+(recovered.warnings.length?recovered.warnings.join('\n'):'손상된 항목을 발견하지 못했어요.')+
            '\n\n선택한 방의 기록으로 현재 방만 교체할까요? 현재 방의 사본을 먼저 보관하고 포인트는 유지해요.';
        if(await Popup.show.confirm('채팅방 복구 미리보기',esc(details).replace(/\n/g,'<br>'))!==POPUP_RESULT.AFFIRMATIVE)return;
        if(getCharKey()!==character||currentRoomKey()!==key||getCharData()!==target)throw Error('채팅방이 바뀌었어요. 다시 선택해 주세요.');
        applyRecoveredBackup(source);
        renderBody();toastr.success('이 채팅방 기록 복원 완료');
    }catch(e){toastr.error(e.message);}
}
function applyRecoveredBackup(source) {
    const key=currentRoomKey(),base=getCharacterStore(),previous=getCharData();
    if(!key||!source?.room)throw Error('복원할 채팅방을 선택해 주세요.');
    if(source.characterKey!==getCharKey())throw Error('같은 캐릭터의 기록만 불러올 수 있어요.');
    const replacement=roomSnapshot(source.room,source.key,key);
    createBackup('복원 전 자동 사본');
    try{
        base.roomOverrides[key]=replacement;
        save();
    }catch(error){
        base.roomOverrides[key]=previous;
        throw error;
    }
}
function restoreBackup() {
    const input=document.createElement('input');
    input.type='file';input.accept='.json,application/json';
    input.onchange=async()=>{
        if(!input.files?.[0])return;
        try{
            const raw=await input.files[0].text();
            // Keep the exact source even if its format cannot be recovered.
            savedBackups().unshift({id:uid(),label:'가져온 파일 · '+input.files[0].name,characterKey:getCharKey(),roomKey:currentRoomKey(),createdAt:new Date().toISOString(),raw});
            save();
            await previewBackup(raw);
            if(state.isPanelOpen&&state.currentTab==='settings')renderBody();
        }catch(e){toastr.error(e.message);}
    };
    input.click();
}
function renderBackupList() {
    const entries=savedBackups().filter(entry=>!entry.characterKey||(entry.characterKey===getCharKey()&&entry.roomKey===currentRoomKey()));
    return '<details id="csr-backup-list"><summary>이 채팅방 백업 · '+entries.length+'개</summary>'+
        entries.map(entry=>'<div class="csr-backup-row"><span>'+esc(entry.roomKey?entry.roomKey.replace(/^chat:/,''):'기존 전체 백업')+' · '+esc(new Date(entry.createdAt).toLocaleString())+'<small>'+esc(entry.label)+'</small></span>'+
            '<button data-backup-export="'+esc(entry.id)+'">파일 저장</button>'+
            '<button data-backup-delete="'+esc(entry.id)+'" aria-label="백업 삭제">🗑</button></div>').join('')+'</details>';
}
function bindBackupList() {
    for(const action of ['export','delete']){
        document.querySelectorAll('[data-backup-'+action+']').forEach(button=>{
            button.onclick=async()=>{
                const id=button.getAttribute('data-backup-'+action);
                const entry=savedBackups().find(value=>value.id===id);
                if(!entry)return;
                if(action==='export'){exportBackup(entry);return;}
                const {Popup,POPUP_RESULT}=SillyTavern.getContext();
                if(await Popup.show.confirm('백업 삭제','선택한 백업만 삭제할까요? 현재 사용 중인 기록은 유지돼요.')!==POPUP_RESULT.AFFIRMATIVE)return;
                const backups=savedBackups(),index=backups.findIndex(value=>value.id===id);
                if(index>=0)backups.splice(index,1);
                save();renderBody();
            };
        });
    }
}
function showInheritance() {
    if(!currentRoomKey()){toastr.warning('채팅방을 먼저 열어 주세요.');return;}
    const base=getCharacterStore(),key=currentRoomKey(),target=getCharData(),character=getCharKey();
    const keys=[...new Set([...Object.keys(base.roomOverrides||{}),...Object.keys(base.shopRooms||{})])].filter(k=>k!==key);
    const backups=savedBackups().filter(entry=>!entry.characterKey||entry.characterKey===character);
    const dialog=document.createElement('dialog');
    dialog.id='csr-shop-dialog';dialog.style.height='fit-content';
    dialog.innerHTML='<h3>기록 불러오기</h3><select aria-label="불러올 기록">'+
        '<optgroup label="저장된 백업">'+backups.map((entry,i)=>'<option value="backup:'+i+'">'+
            esc(entry.roomKey?entry.roomKey.replace(/^chat:/,''):'기존 백업')+' · '+esc(new Date(entry.createdAt).toLocaleString())+' · '+esc(entry.label)+'</option>').join('')+'</optgroup>'+
        '<optgroup label="같은 캐릭터의 다른 채팅방">'+keys.map((k,i)=>'<option value="room:'+i+'">'+esc(k.slice(5))+'</option>').join('')+
        '<option value="legacy">기존 캐릭터 공용 기록</option></optgroup></select>'+
        '<p>선택한 시점이나 이전 방의 집·소지품·발견·선물·분석을 현재 방에 불러와요. 포인트는 유지돼요.</p>'+
        '<div class="shop-actions"><button data-copy>선택한 기록 불러오기</button><button data-file>백업 파일 선택</button><button data-close>닫기</button></div>';
    dialog.querySelector('[data-close]').onclick=()=>{dialog.close();dialog.remove();};
    dialog.querySelector('[data-file]').onclick=()=>{dialog.close();restoreBackup();};
    dialog.querySelector('[data-copy]').onclick=async()=>{
        const selected=dialog.querySelector('select').value;
        if(currentRoomKey()!==key||getCharKey()!==character||getCharData()!==target)return;
        if(selected.startsWith('backup:')){
            const entry=backups[Number(selected.slice(7))];
            dialog.close();
            if(entry)await previewBackup(entry.raw);
            return;
        }
        const {Popup,POPUP_RESULT}=SillyTavern.getContext();
        if(await Popup.show.confirm('기록 불러오기','현재 방의 기록을 선택한 기록으로 교체할까요? 현재 방의 사본을 먼저 보관해요.')!==POPUP_RESULT.AFFIRMATIVE)return;
        if(currentRoomKey()!==key||getCharKey()!==character||getCharData()!==target)return;
        const source=selected==='legacy'?'legacy':keys[Number(selected.slice(5))];
        inheritRoom(source);dialog.close();dialog.remove();renderBody();toastr.success('기록 불러오기 완료');
    };
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    document.body.append(dialog);dialog.showModal();
}
const WELCOME_RECEIPT='chatssi_realestate_welcome5000';
function welcomeClaimed() {
    return !!SillyTavern.getContext().extensionSettings[WELCOME_RECEIPT];
}
async function claimWelcome() {
    const claim=async()=>{
        if(welcomeClaimed())return;
        const settings=getSettings();
        checkRefill();
        SillyTavern.getContext().extensionSettings[WELCOME_RECEIPT]={claimedAt:Date.now()};
        settings.points+=5000;
        settings.lifetimePoints+=5000;
        recordPointChange(settings,5000,'일회성 선물 보상');
        save();
        document.getElementById('csr-welcome-gift')?.parentElement.remove();
        refreshHeaderPoints();
        toastr.success('선물 보상 5,000P를 받았어요!');
    };
    if(navigator.locks)await navigator.locks.request('csr-welcome-claim',claim);
    else await claim();
}

// ─── 포인트 시스템 ──────────────────────────
function pointDay(timestamp) {
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function recordPointChange(settings, delta, label, timestamp = Date.now()) {
    if (!delta) return;
    if (!Array.isArray(settings.pointHistory)) settings.pointHistory = [];
    settings.pointHistory.push({ timestamp, delta, label });
    // Keep recent entries only so frequent game rewards cannot grow settings forever.
    const cutoff = timestamp - 30 * 24 * 60 * 60 * 1000;
    settings.pointHistory = settings.pointHistory.filter((entry) => entry.timestamp >= cutoff).slice(-1000);
}
function checkRefill() {
    const s = getSettings();
    const now = Date.now();
    if (!s.lastRefillAt) { s.lastRefillAt = now; s.points = BASE_POINTS; s.lifetimePoints = BASE_POINTS; recordPointChange(s, BASE_POINTS, '시작 포인트', now); save(); return; }
    const elapsed = now - s.lastRefillAt;
    if (elapsed >= REFILL_INTERVAL_MS) {
        const cycles = Math.floor(elapsed / REFILL_INTERVAL_MS);
        s.points += REFILL_AMOUNT * cycles;
        s.lifetimePoints += REFILL_AMOUNT * cycles;
        recordPointChange(s, REFILL_AMOUNT * cycles, cycles === 1 ? '자동 충전' : `자동 충전 (${cycles}회)`, now);
        s.lastRefillAt += REFILL_INTERVAL_MS * cycles;
        save();
    }
}
function getTotalPoints() {
    checkRefill();
    return getSettings().points;
}
function addEasterEggPoints(input) {
    const raw = String(input ?? '').trim();
    if (!/^[1-9]\d*$/.test(raw)) return 0;
    const amount = Number(raw);
    checkRefill();
    const s = getSettings();
    if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(s.points + amount) ||
        !Number.isSafeInteger(s.lifetimePoints + amount)) return 0;
    s.points += amount;
    s.lifetimePoints += amount;
    recordPointChange(s, amount, '숨은 포인트 추가');
    save();
    return amount;
}
function spendPoints(amount, label = '아이템 잠금 해제') {
    checkRefill();
    const s = getSettings();
    if (s.points >= amount) { s.points -= amount; recordPointChange(s, -amount, label); save(); return true; }
    toastr.warning('포인트가 부족해요.');
    return false;
}

// Only accept achievements sent by the installed MINIGAME iframe. Award values live here,
// so a game message cannot choose an arbitrary point amount.
const MINIGAME_REWARDS = {
    solitaire: { achievement: 'complete', points: 20, label: '솔리테어 완성' },
    slide: { achievement: 'complete', points: 10, label: '슬라이드 퍼즐 완성' },
    match: { achievement: 'complete', points: 15, label: '매치3 목표 달성' },
    sudoku: { achievement: 'complete', points: 25, label: '스도쿠 완성' },
    snake: { achievement: 'score', points: 5, label: '스네이크 점수 보상' },
    brick: { achievement: 'score', points: 5, label: '벽돌깨기 점수 보상' },
};
const rewardedMinigameEvents = new Set();
let minigameRewardListenerRegistered = false;
function handleMinigameReward(event) {
    const frame = document.querySelector('#st-mini-games-overlay iframe');
    if (!frame || event.source !== frame.contentWindow || event.origin !== window.location.origin) return;
    const { source, type, version, game, achievement, eventId } = event.data || {};
    const reward = MINIGAME_REWARDS[game];
    if (source !== 'st-mini-games' || type !== 'reward' || version !== 1 ||
        !reward || reward.achievement !== achievement || typeof eventId !== 'string' ||
        !eventId || eventId.length > 100 || rewardedMinigameEvents.has(eventId)) return;
    rewardedMinigameEvents.add(eventId);
    if (rewardedMinigameEvents.size > 200) rewardedMinigameEvents.delete(rewardedMinigameEvents.values().next().value);
    checkRefill();
    const settings = getSettings();
    settings.points += reward.points;
    settings.lifetimePoints += reward.points;
    recordPointChange(settings, reward.points, reward.label);
    save();
    refreshHeaderPoints();
    frame.contentWindow.postMessage({ source: 'chatssi-realty', type: 'reward-credited',
        eventId, points: reward.points, label: reward.label }, window.location.origin);
    toastr.success(`🎮 ${reward.label}! +${reward.points}P`);
}

// ─── 룰렛(도박성 베팅) ───────────────────────
function pickRouletteOutcome() {
    const total = ROULETTE_OUTCOMES.reduce((sum, o) => sum + o.weight, 0);
    let r = Math.random() * total;
    for (const o of ROULETTE_OUTCOMES) {
        if (r < o.weight) return o;
        r -= o.weight;
    }
    return ROULETTE_OUTCOMES[0];
}
// bet: 그남의 집 자체 보유 포인트(s.points) 기준
function spinRoulette(bet) {
    const s = getSettings();
    bet = Math.floor(bet);
    if (!Number.isFinite(bet) || bet <= 0) return { error: '베팅 금액을 입력해주세요' };
    if (bet > s.points) return { error: `자체 보유 포인트(${s.points}P)보다 많이 베팅할 수 없어요` };

    const outcome = pickRouletteOutcome();
    if (outcome.pct < 0) {
        s.points -= bet;
        recordPointChange(s, -bet, '룰렛 꽝');
    } else {
        const gain = Math.round(bet * outcome.pct / 100);
        s.points += gain;
        s.lifetimePoints += gain;
        recordPointChange(s, gain, `룰렛 ${outcome.label}`);
    }
    save();
    return { outcome, bet, newPoints: s.points };
}

// ─── AI 호출 ────────────────────────────────
// 캐릭터 자료의 출처만 선택한다. 생성 프롬프트와 기존 로어북 발동 규칙은 그대로 둔다.
function sourceFingerprint(value) {
    const text = JSON.stringify(value);
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(36);
}
async function loadWorldInfoModule() { return import('/scripts/world-info.js'); }
async function activeWeaveSource() {
    const ctx = SillyTavern.getContext();
    if (ctx.extensionSettings?.weaveKit?.enabled !== true || typeof globalThis.weaveKitReaderSource !== 'function') return null;
    const char = ctx.characters?.[ctx.characterId];
    let kit;
    try { kit = await globalThis.weaveKitReaderSource(char); }
    catch (error) { console.warn(`[${MODULE_NAME}] 위브키트 자료 조회 실패:`, error); throw error; }
    if (!kit) return null; // OFF, no bound slot, or outlet not active: original card path.
    if (typeof kit.sheet !== 'string' || !kit.entries || typeof kit.book !== 'string') throw new Error('위브키트 자료 형식이 올바르지 않아요.');
    return kit;
}
async function selectedLoreEntries(keys) {
    if (!Array.isArray(keys) || !keys.length) return [];
    const world = await loadWorldInfoModule();
    const names = [...new Set(keys.map((item) => item.book))];
    const books = new Map(await Promise.all(names.map(async (name) => [name, await world.loadWorldInfo(name)])));
    return keys.map(({ book, uid }) => {
        const entry = books.get(book)?.entries?.[uid];
        return entry && !entry.disable && typeof entry.content === 'string' && entry.content.trim()
            ? { book, uid, title: entry.comment || book, content: entry.content } : null;
    }).filter(Boolean);
}
async function readProfileSource(selection) {
    const ctx = SillyTavern.getContext();
    const char = ctx.characters?.[ctx.characterId];
    const kit = await activeWeaveSource();
    const entries = kit ? Object.values(kit.entries).filter((entry) => !entry.disable && typeof entry.content === 'string' && entry.content.trim()) : [];
    const data = getCharData();
    const sourceId = kit?.book || 'original';
    const keys = selection ?? (data.profileLoreSourceId === sourceId ? data.profileLoreSelection : []) ?? [];
    const lore = await selectedLoreEntries(keys);
    const persona = ctx.powerUserSettings?.persona_description || '';
    const sheet = kit ? kit.sheet : [char?.description, char?.personality, char?.scenario].filter(Boolean).join('\n');
    const outletText = entries.map((entry) => `[${entry.comment || '분리 정보'}]\n${entry.content}`).join('\n\n');
    const fingerprint = sourceFingerprint([getCharKey(), kit?.book || '', sheet, outletText, persona, lore]);
    const cacheable = !(ctx.extensionSettings?.weaveKit?.enabled === true && typeof globalThis.weaveKitReaderSource !== 'function');
    return { kit, sheet, outletText, outlets: entries, lore, fingerprint, persona, selection: keys, cacheable };
}
function selectedLoreText(source, existingText = '') {
    return source.lore.filter((entry) => !existingText.includes(entry.content))
        .map((entry) => `[${entry.book} · ${entry.title}]\n${entry.content}`).join('\n\n');
}
// 로어북(월드인포) — isDryRun=true로 호출해서 실제 생성 이벤트(WORLD_INFO_ACTIVATED 등)는
// 안 발생시키고 텍스트만 가져옴. 현재 챗 내용 기준으로 키워드 매칭된 엔트리만 반영됨.
// 챗히스토리는 매턴 바뀌니까 항상 새로 읽어야 함 — 캐싱 대상 아님.
async function fetchLorebookText(maxLen = 8000) {
    const ctx = SillyTavern.getContext();
    try {
        // getWorldInfoPrompt가 내부적으로 messages[depth].trim()을 호출하므로, chat 객체 배열이
        // 아니라 .mes 텍스트만 뽑은 "문자열 배열"을 역순(최근 메시지가 depth 0)으로 넘겨야 함.
        const chatForWI = (ctx.chat || []).map((m) => m?.mes || '').reverse();
        const wi = await ctx.getWorldInfoPrompt?.(chatForWI, 16384, true);
        const text = (wi?.worldInfoString || '').slice(0, maxLen);
        console.log(`[${MODULE_NAME}] 로어북 조회 결과 — 매칭된 텍스트 길이: ${text.length}자`);
        return text;
    } catch (e) { console.warn(`[${MODULE_NAME}] 로어북 읽기 실패:`, e.message); return ''; }
}
// 캐릭터시트/페르소나는 롤플 중 거의 안 바뀌므로, 집 생성할 때 한 번 압축 요약해서
// data.characterProfileSummary로 캐싱해두고, 이후엔 그걸 재사용 (매번 풀로 다시 안 읽음).
// 챗히스토리/로어북만 매턴 새로 읽으면 됨 (서사 따라 계속 쌓이니까).
function getCachedProfileSummary(source) {
    const data = getCharData();
    // Version 1 summaries may contain a relationship state that has since changed.
    if (source?.cacheable && !source.kit && !source.selection.length && data.profileSummaryVersion === 2 &&
        data.characterProfileSummary && !data.profileSourceFingerprint) {
        // Existing non-Weave summaries have no signature yet. Bind them to today's
        // source once; later sheet/persona edits will then invalidate them.
        data.profileSourceFingerprint = source.fingerprint;
        save();
    }
    return source?.cacheable && data.profileSummaryVersion === 2 && data.profileSourceFingerprint === source.fingerprint
        ? (data.characterProfileSummary || '') : '';
}
// 프로필 선택 시: 직접 모은 컨텍스트(캐시 요약/캐릭터시트+페르소나, 로어북, 최근 챗) + 프롬프트를
// ConnectionManager로 전송. 프로필 미선택 시: generateQuietPrompt로 ST가 로어북/AN/챗을 자동으로
// 섞어서 생성 (현재 연결 사용)
async function buildManualContext(fullSource = false) {
    const ctx = SillyTavern.getContext();
    const char = ctx.characters?.[ctx.characterId];
    const personaName = ctx.name1 || '';
    const source = await readProfileSource();
    const cachedProfile = fullSource ? '' : getCachedProfileSummary(source);
    if (fullSource && !source.cacheable) throw Error('위브키트 자료가 준비된 뒤 다시 분석해 주세요.');
    const worldInfo = await fetchLorebookText(8000);
    // 캐시된 압축 요약이 있으면 그걸 쓰고, 없으면(아직 집 생성 전 등) 풀로 직접 읽음 — 부트스트랩 안전망
    const charBlock = cachedProfile
        ? `[캐릭터/페르소나 요약 (캐시됨)]\n${cachedProfile}`
        : (() => {
            const charDesc = source.kit ? source.sheet : source.sheet.slice(0, 8000);
            const personaDesc = (ctx.powerUserSettings?.persona_description || '').slice(0, 4000);
            return [
                charDesc ? `[캐릭터 시트]\n${charDesc}` : '',
                source.outlets.length ? source.outlets.filter((entry) => !worldInfo.includes(entry.content))
                    .map((entry) => `[${entry.comment || '분리 정보'}]\n${entry.content}`).join('\n\n') : '',
                personaDesc ? `[페르소나: ${personaName}]\n${personaDesc}` : '',
            ].filter(Boolean).join('\n\n');
        })();
    const recentChat = (ctx.chat || []).slice(-(getSettings().chatHistoryCount || 30)).map((m) => `${m.is_user ? (personaName || '유저') : (char?.name || 'AI')}: ${m.mes}`).join('\n').slice(-12000);
    const selectedLore = cachedProfile ? '' : selectedLoreText(source, worldInfo + source.outletText);
    return [
        charBlock,
        worldInfo ? `[로어북]\n${worldInfo}` : '',
        selectedLore ? `[집 생성 때 선택한 인물 자료]\n${selectedLore}` : '',
        recentChat ? `[최근 대화]\n${recentChat}` : '',
    ].filter(Boolean).join('\n\n');
}
// 발견 기능처럼 "이미 자체적으로 필요한 맥락(최근 메시지 몇 개)을 프롬프트 안에 담고 있어서
// 추가 컨텍스트가 필요 없는" 가벼운 호출용 — buildManualContext()도 안 거치고, 로어북/AN도
// 스킵(skipWIAN:true)해서 매턴 도는 호출이 무거워지지 않게 함.
async function callAILight(prompt, signal) {
    signal?.throwIfAborted();
    const ctx = SillyTavern.getContext();
    const s = getSettings();
    const profileName = s.selectedProfileName;

    if (profileName && ctx.ConnectionManagerRequestService) {
        const profiles = ctx.extensionSettings?.['connectionManager']?.profiles || [];
        const profile = profiles.find((p) => p.name === profileName);
        if (profile) {
            const response = await ctx.ConnectionManagerRequestService.sendRequest(
                profile.id, [{ role: 'user', content: prompt }], s.maxTokens || 4000,
                { stream: false, ...(signal && {signal}), extractData: true, includePreset: true, includeInstruct: false },
            );
            let raw = '';
            if (typeof response === 'string') raw = response;
            else if (typeof response?.content === 'string') raw = response.content;
            else if (response?.choices?.[0]?.message?.content) raw = response.choices[0].message.content;
            else if (response?.content?.[0]?.text) raw = response.content[0].text;
            return filterPhoneTrigger(raw);
        }
    }

    // 프로필 미선택 — 로어북/AN까지 전부 스킵, 순수 프롬프트만
    signal?.throwIfAborted();
    const result = await ctx.generateQuietPrompt({
        quietPrompt: prompt,
        quietToLoud: true,
        skipWIAN: true,
    });
    return filterPhoneTrigger(result || '');
}
async function callAI(prompt, signal) {
    signal?.throwIfAborted();
    const ctx = SillyTavern.getContext();
    const s = getSettings();
    const profileName = s.selectedProfileName;

    if (profileName && ctx.ConnectionManagerRequestService) {
        const profiles = ctx.extensionSettings?.['connectionManager']?.profiles || [];
        const profile = profiles.find((p) => p.name === profileName);
        if (profile) {
            const context = await buildManualContext();
            const content = context ? `${context}\n\n${prompt}` : prompt;
            const response = await ctx.ConnectionManagerRequestService.sendRequest(
                profile.id, [{ role: 'user', content }], s.maxTokens || 4000,
                { stream: false, ...(signal && {signal}), extractData: true, includePreset: true, includeInstruct: false },
            );
            let raw = '';
            if (typeof response === 'string') raw = response;
            else if (typeof response?.content === 'string') raw = response.content;
            else if (response?.choices?.[0]?.message?.content) raw = response.choices[0].message.content;
            else if (response?.content?.[0]?.text) raw = response.content[0].text;
            return filterPhoneTrigger(raw);
        }
    }

    // 프로필 미선택 — ST가 원래 붙이는 맥락은 유지. 선택한 비발동 로어북만 보충.
    const source = await readProfileSource();
    const extra = source.lore.length ? (getCachedProfileSummary(source) || selectedLoreText(source, await fetchLorebookText(8000))) : '';
    signal?.throwIfAborted();
    const result = await ctx.generateQuietPrompt({
        quietPrompt: extra ? `[집 생성 때 선택한 인물 자료]\n${extra}\n\n${prompt}` : prompt,
        quietToLoud: true,
        skipWIAN: false,
    });
    return filterPhoneTrigger(result || '');
}
function parseJSON(raw) {
    if (!raw) { console.warn(`[${MODULE_NAME}] AI 응답이 비어있음`); return null; }
    const cleaned = String(raw).replace(/```json|```/g, '').trim();
    try {
        return JSON.parse(cleaned);
    } catch (e) {
        // 모델이 캐릭터 말투로 응답하면서 JSON 앞뒤에 다른 텍스트를 붙였을 수 있음 — 본문 중 JSON만 추출 시도
        const match = cleaned.match(/\{[\s\S]*\}/) || cleaned.match(/\[[\s\S]*\]/);
        if (match) {
            try { return JSON.parse(match[0]); } catch (e2) { /* 그래도 실패 */ }
        }
        console.error(`[${MODULE_NAME}] JSON 파싱 실패 — 원본 응답:`, raw);
        return null;
    }
}

// ─── 거주지 생성 / 이사가기 / 로어북 export ───
async function classifyWorld(userHint, signal) {
    const lang = getSettings().outputLanguage || 'ko';
    const forcedCategory = WORLD_CAT_MAP[state.currentCategory] || null; // '자동감지'면 null(AI 자동판단)
    const raw = await callAI(buildWorldClassifyPrompt('', userHint, lang, forcedCategory),signal);
    return parseJSON(raw) || { category: forcedCategory || 'REALISTIC', subtype: '', location_hint: '' };
}
async function generateHouse(userHint, isMove, active=()=>true, job={}) {
    const lang = getSettings().outputLanguage || 'ko';
    const charKey = getCharKey();
    const data = getCharData();
    const source = await readProfileSource();
    if(!active())return null;
    const worldClass = await classifyWorld(userHint,active.signal);
    if (getCharKey() !== charKey || (await readProfileSource()).fingerprint !== source.fingerprint || getCharData() !== data || !active()) return null;
    const hasCachedProfile = !!getCachedProfileSummary(source);
    const prompt = isMove
        ? buildHouseMovePrompt('', worldClass, data.house.current, lang, hasCachedProfile)
        : buildAddressGeneratePrompt('', worldClass, userHint, lang, hasCachedProfile);
    const card = parseJSON(await callAI(prompt,active.signal));
    if (getCharKey() !== charKey || (await readProfileSource()).fingerprint !== source.fingerprint || getCharData() !== data || !active()) return null;
    if (!card) return null;
    if(!isMove && currentRoomKey()){
        const storeGiftProfile=await getGiftShop().analyzeInitial(active,job);
        if(!active())return null;
        const latest=await readProfileSource();
        if(latest.fingerprint!==source.fingerprint || !active())return null;
        storeGiftProfile?.();
    }
    card._worldClass = worldClass;
    card._wealthTier = card.wealthTier || 'middle'; // 숨겨진 재산등급 — 어떤 카드 UI에도 안 보임
    delete card.wealthTier; // 보이는 필드에서는 제거
    if (card.characterProfileSummary && !hasCachedProfile && source.cacheable) {
        // Legacy summaries included transient relationship state; replace them once.
        data.characterProfileSummary = card.characterProfileSummary;
        data.profileSummaryVersion = 2;
        data.profileSourceFingerprint = source.fingerprint;
    }
    delete card.characterProfileSummary; // 보이는 필드에서는 제거
    if (data.house.current) data.house.history.unshift(data.house.current);
    data.house.current = card;
    save();
    if(state.isPanelOpen&&state.currentTab==='shop')renderBody();
    return card;
}
async function exportLorebook(signal) {
    const lang = getSettings().outputLanguage || 'ko';
    const data = getCharData();
    if (!data.house.current) return null;
    const { _worldClass, _wealthTier, ...cardForExport } = data.house.current; // 메타정보는 줄글 변환 대상에서 제외
    return await callAI(buildLorebookExportPrompt(cardForExport, lang),signal);
}

// 탭2 고정 공간(주방/거실/욕실/침실/서재/차고/창고)의 "기능"은 안 바뀌고 "이름/이모지"만
// 세계관에 맞게 바뀜 — 집 생성 후 유저가 명시적으로 버튼을 눌러야 적용됨 (자동 아님)
async function applyWorldLabelsToSpaces(active=()=>true) {
    const lang = getSettings().outputLanguage || 'ko';
    const data = getCharData();
    const worldClass = data.house.current?._worldClass;
    if (!worldClass) { toastr.warning('먼저 집을 생성해주세요 (세계관 정보가 필요해요).'); return false; }
    const currentLabels = Object.fromEntries(SPACES.filter((s) => !s.isCollection).map((s) => [s.key, { label: s.label, emoji: s.emoji }]));
    currentLabels.pantry = { label: '팬트리', emoji: '🥫' };
    currentLabels.fridge = { label: '냉장고', emoji: '🧊' };
    const result = parseJSON(await callAI(buildSpaceLabelsPrompt(worldClass, currentLabels, lang),active.signal));
    if(!active())return false;
    if (!result) { toastr.error('명칭 변경에 실패했어요 (AI 응답을 JSON으로 해석하지 못함).'); return false; }
    data.spaceLabels = result;
    save();
    toastr.success('세계관에 맞게 탭2 이름이 바뀌었어요!');
    return true;
}
// 실제 화면에 표시할 라벨/이모지 — 변경된 게 있으면 그걸, 없으면 기본값
function getSpaceDisplay(spaceKey) {
    const def = SPACES.find((s) => s.key === spaceKey);
    const override = getCharData().spaceLabels?.[spaceKey];
    return { label: override?.label || def.label, emoji: override?.emoji || def.emoji, food: def.food };
}
// 팬트리/냉장고는 SPACES 7개 고정 카테고리에 안 들어있고 주방 안의 서브카테고리라 별도 처리
function getFoodSubDisplay(subtype) {
    const defaults = { pantry: { label: '팬트리', emoji: '🥫' }, fridge: { label: '냉장고', emoji: '🧊' } };
    const override = getCharData().spaceLabels?.[subtype];
    return { label: override?.label || defaults[subtype].label, emoji: override?.emoji || defaults[subtype].emoji };
}

// 클립보드 쓰기 — 비동기 AI 호출 후라 유저 제스처(transient activation)가 만료돼서
// navigator.clipboard.writeText가 막힐 수 있음 → execCommand 폴백, 그래도 안 되면 수동복사 모달
async function copyToClipboard(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch (e) {
        console.warn(`[${MODULE_NAME}] clipboard.writeText 실패, execCommand 폴백 시도:`, e.message);
    }
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) return true;
    } catch (e2) {
        console.warn(`[${MODULE_NAME}] execCommand 폴백도 실패:`, e2.message);
    }
    showManualCopyModal(text);
    return false;
}
function showManualCopyModal(text) {
    document.getElementById('csr-copy-modal')?.remove();
    const mw = Math.min(320, window.innerWidth * 0.9);
    const ml = Math.max(10, (window.innerWidth - mw) / 2);
    const mt = Math.max(10, window.innerHeight * 0.15);
    const modal = document.createElement('div');
    modal.id = 'csr-copy-modal';
    modal.style.cssText = `position:fixed;top:${mt}px;left:${ml}px;width:${mw}px;background:#fff;border-radius:14px;padding:16px;font-family:system-ui;z-index:10600;box-shadow:0 8px 40px rgba(0,0,0,.4)`;
    modal.innerHTML = `
        <div style="font-size:12px;font-weight:800;color:${DEED.ink};margin-bottom:8px">자동 복사가 막혔어요 — 아래 텍스트를 직접 선택해서 복사해주세요</div>
        <textarea id="csr-copy-ta" readonly style="width:100%;height:160px;font-size:11px;padding:8px;border:1px solid ${DEED.line};border-radius:8px;box-sizing:border-box">${esc(text)}</textarea>
        <button id="csr-copy-modal-close" style="margin-top:8px;width:100%;padding:8px;border:none;border-radius:10px;background:${DEED.ink};color:${DEED.bg};font-weight:800;cursor:pointer;font-size:12px">닫기</button>
    `;
    document.body.appendChild(modal);
    const ta = document.getElementById('csr-copy-ta');
    ta.focus(); ta.select();
    document.getElementById('csr-copy-modal-close')?.addEventListener('click', () => modal.remove());
}

// ─── 아이템 풀 ──────────────────────────────
async function generateItemPool(spaceKey, isReroll = false, active=()=>true) {
    const displayLabel = getSpaceDisplay(spaceKey).label;
    const lang = getSettings().outputLanguage || 'ko';
    const data = getCharData();
    const worldClass = data.house.current?._worldClass || (await classifyWorld('',active.signal));
    if(!active())return null;
    const existing = data.spaces[spaceKey];
    const pinned = (isReroll && existing && !existing.empty) ? existing.items.filter((it) => it.pinned) : [];
    const plan = planBatch(ITEM_CAP, pinned, 4 + Math.floor(Math.random() * 3));
    if (!plan.count) return existing;
    const excludedItems = [
        ...((existing && !existing.empty) ? existing.items : []),
        ...gatherAllItems(),
        ...(data.generationHistory || []),
    ];
    const opts = { isReroll, pinnedItems: pinned.map((it) => ({ name: it.name, conceptKey: it.conceptKey, unlockCost: it.unlockCost })),
        excludedItems: excludedItems.map((it) => ({ name: it.name, conceptKey: it.conceptKey })).slice(-120),
        count: plan.count, specialCount: plan.specialCount, countryHint: data.house.current?.location || '' };

    const result = parseJSON(await callAI(buildItemPoolPrompt('', worldClass, spaceKey, displayLabel, lang, opts),active.signal));
    if (!active() || getCharData() !== data) return null;
    if (!result) return null;
    if (result.empty && pinned.length) return existing;

    if (result.empty && !pinned.length) {
        data.spaces[spaceKey] = { empty: true, emptyReason: result.emptyReason };
    } else {
        const newItems = finalizeBatch(selectUnique(result.items, excludedItems, plan.count), plan.specialCount)
            .map((it) => {
                const unlockCost = it.unlockCost || 0;
                return { ...it, id: uid(), unlockCost, unlocked: unlockCost === 0, pinned: false, injected: false, createdAt: Date.now() };
            });
        if (isReroll && !newItems.length) return existing;
        const finalItems = isReroll ? [...pinned, ...newItems].slice(0, ITEM_CAP) : newItems;
        data.spaces[spaceKey] = { empty: false, items: finalItems };
        rememberItems(data, newItems);
    }
    save();
    return data.spaces[spaceKey];
}
function unlockItem(spaceKey, idx) {
    const slot = getCharData().spaces[spaceKey];
    const item = slot?.items?.[idx];
    if (!item || item.unlocked) return false;
    if (!spendPoints(item.unlockCost, `아이템 잠금 해제: ${item.name || '이름 없음'}`)) return false;
    item.unlocked = true;
    save();
    return true;
}
function togglePin(spaceKey, idx) {
    const item = getCharData().spaces[spaceKey]?.items?.[idx];
    if (!item) return;
    item.pinned = !item.pinned;
    save();
}
async function generateFoodList(subtype, isReroll = false, active=()=>true) {
    const lang = getSettings().outputLanguage || 'ko';
    const data = getCharData();
    const worldClass = data.house.current?._worldClass || (await classifyWorld('',active.signal));
    if(!active())return null;
    const existing = data[subtype];
    const pinned = (isReroll && existing && !existing.empty) ? existing.list.filter((it) => it.pinned) : [];
    const plan = planBatch(10, pinned, 2 + Math.floor(Math.random() * 2));
    if (!plan.count) return existing; // Keep legacy over-cap pins intact.
    const excludedItems = [
        ...((existing && !existing.empty) ? existing.list : []),
        ...gatherAllItems(),
        ...(data.generationHistory || []),
    ];
    const opts = { isReroll, pinnedItems: pinned.map((it) => ({ name: it.name, conceptKey: it.conceptKey, unlockCost: it.unlockCost })),
        excludedItems: excludedItems.map((it) => ({ name: it.name, conceptKey: it.conceptKey })).slice(-120),
        count: plan.count, specialCount: plan.specialCount, countryHint: data.house.current?.location || '' };

    const result = parseJSON(await callAI(buildFoodListPrompt('', worldClass, subtype, lang, opts),active.signal));
    if (!active() || getCharData() !== data) return null;
    if (!result) return null;
    if (result.empty && pinned.length) return existing;

    if (result.empty && !pinned.length) {
        data[subtype] = { empty: true };
    } else {
        const newList = finalizeBatch(selectUnique(result.list, excludedItems, plan.count), plan.specialCount, true).map((it) => {
            const unlockCost = it.unlockCost || 0;
            return { ...it, id: uid(), unlockCost, unlocked: unlockCost === 0, pinned: false, injected: false };
        });
        if (isReroll && !newList.length) return existing;
        data[subtype] = { empty: false, list: isReroll ? [...pinned, ...newList] : newList };
        rememberItems(data, newList);
    }
    save();
    return data[subtype];
}
function unlockFoodItem(subtype, idx) {
    const item = getCharData()[subtype]?.list?.[idx];
    if (!item || item.unlocked) return false;
    if (!spendPoints(item.unlockCost, `음식 잠금 해제: ${item.name || '이름 없음'}`)) return false;
    item.unlocked = true;
    save();
    return true;
}
function toggleFoodPin(subtype, idx) {
    const item = getCharData()[subtype]?.list?.[idx];
    if (!item) return;
    item.pinned = !item.pinned;
    save();
}

// ─── 주입 토글 ──────────────────────────────
function toggleItemInjection(item) {
    if (!item.id) item.id = uid(); // 업데이트 이전에 생성된 아이템 대비 안전장치
    item.injected = !item.injected;
    save();
    return item.injected;
}
function toggleFoodBundleInjection(subtype) {
    const data = getCharData();
    const flagKey = `${subtype}BundleInjected`;
    data[flagKey] = !data[flagKey];
    save();
    return data[flagKey];
}

// ─── 🎁 발견 기능 (역주입 — 채팅에서 정보를 읽어와 UI로 가져옴) ───────
// 탭2 전체(방+펜트리/냉장고) + 비밀수집 + 현재 발견함 큐 — 중복 방지용 양방향 제외 목록
function gatherAllItems() {
    const data = getCharData();
    const items = [];
    for (const slot of Object.values(data.spaces || {})) {
        if (slot?.empty) continue;
        for (const it of slot?.items || []) if (it.name) items.push(it);
    }
    for (const subtype of ['pantry', 'fridge']) {
        const slot = data[subtype];
        if (slot && !slot.empty) for (const it of slot.list || []) if (it.name) items.push(it);
    }
    for (const it of data.secretCollection?.list || []) if (it.name) items.push(it);
    for (const it of data.discovery?.queue || []) if (it.name) items.push(it);
    items.push(...getGiftShop().items());
    return items;
}
async function checkForHiddenItemDiscovery(force = false, active=()=>true) {
    try {
        const s = getSettings();
        if (!s.discoveryEnabled && !force) { console.log(`[${MODULE_NAME}] 발견 체크 스킵 (기능 꺼짐)`); return; }
        const data = getCharData();
        const ctx = SillyTavern.getContext();
        const lastMsg = (ctx.chat || []).slice(-1)[0];
        if (!lastMsg) { console.log(`[${MODULE_NAME}] 발견 체크 스킵 (채팅 없음)`); return; }
        if (!force && lastMsg.is_user) { console.log(`[${MODULE_NAME}] 발견 체크 스킵 (마지막이 유저 메시지)`); return; } // AI 메시지에만 반응
        if (!force && isOOCOnly(lastMsg.mes)) { console.log(`[${MODULE_NAME}] 발견 체크 스킵 (OOC 응답으로 판단됨)`); return; } // 롤플 진행이 아니라 OOC 대화면 스킵
        // 짧은 하드 쿨다운 — 바로 직후 연속 트리거(과거 6턴 고정이었던 거 너무 임의적이라 줄임)만
        // 막는 최소 안전장치. 그 이후는 모델한테 "최근에 뭘 발견했었는지" 알려주고 같은 장면
        // 연장인지 직접 판단하게 시킴 (빈도 강제 아니라 판단 기반 — 원래 의도에 더 맞음).
        if (!force && data.discovery.cooldownTurns > 0) {
            data.discovery.cooldownTurns--;
            data.discovery.turnsSinceLastTrigger = (data.discovery.turnsSinceLastTrigger || 0) + 1;
            save();
            console.log(`[${MODULE_NAME}] 발견 체크 스킵 (하드 쿨다운 중, 남은 턴: ${data.discovery.cooldownTurns})`);
            return;
        }

        const lang = s.outputLanguage || 'ko';
        const worldClass = data.house.current?._worldClass || { category: 'REALISTIC', subtype: '', location_hint: '' };
        const charName = ctx.characters?.[ctx.characterId]?.name || 'AI';
        const recentText = (ctx.chat || []).slice(-DISCOVERY_READ_COUNT)
            .map((m) => `${m.is_user ? (ctx.name1 || '유저') : charName}: ${m.mes}`).join('\n');
        const excludeNames = [...gatherAllItems(), ...(data.generationHistory || [])]
            .slice(-120).map((it) => ({ name: it.name, conceptKey: it.conceptKey }));
        // 탭1 집 생성 시 같이 뽑아둔 숨겨진 재산등급(_wealthTier) — 유저에게는 안 보이는 정보,
        // 비싼 아이템 생성 시 일관성 체크용으로만 내부적으로 사용
        const houseCard = data.house.current;
        const wealthHint = houseCard?._wealthTier ? `wealthTier=${houseCard._wealthTier}` : '';
        // 캐릭터/페르소나는 캐싱된 압축 요약 재사용(풀로 다시 안 읽음), 로어북은 서사 따라 계속
        // 쌓이니까 매턴 새로 읽음 — chatHistoryCount 설정과 무관하게 이 체크 전용으로 가볍게
        const source = await readProfileSource();
        const lorebookText = await fetchLorebookText(4000);
        const freshOutlets = source.outlets.filter((entry) => !lorebookText.includes(entry.content))
            .map((entry) => `[${entry.comment || '분리 정보'}]\n${entry.content}`).join('\n\n');
        const profileSummary = getCachedProfileSummary(source) || (source.kit
            ? [source.sheet, freshOutlets, selectedLoreText(source, lorebookText + source.outletText)].filter(Boolean).join('\n\n')
            : [ctx.characters?.[ctx.characterId]?.description, ctx.characters?.[ctx.characterId]?.personality].filter(Boolean).join('\n'))
            .slice(0, source.kit ? 12000 : 3000);
        const profileContext = [
            profileSummary ? `[캐릭터/페르소나 요약 (캐시됨)]\n${profileSummary}` : '',
            lorebookText ? `[로어북]\n${lorebookText}` : '',
        ].filter(Boolean).join('\n\n');
        // 최근 트리거 기록 — 모델이 "같은 장면 연장인지" 판단할 수 있게 같이 넘김
        if(!active())return;
        const elapsedTurns=(data.discovery.turnsSinceLastTrigger || 0) + 1;
        const recentTriggerNote = data.discovery.lastTriggerSummary
            ? `Recent trigger history: ${elapsedTurns} AI turn(s) ago, you discovered: "${data.discovery.lastTriggerSummary}". Judge scene-continuation against this as instructed above.`
            : '';
        console.log(`[${MODULE_NAME}] 발견 체크 실행 — 최근 ${DISCOVERY_READ_COUNT}개 메시지 분석 중...`, { recentText, worldClass, wealthHint, profileContext, recentTriggerNote });

        const result = parseJSON(await callAILight(buildDiscoveryCheckPrompt(recentText, worldClass, profileContext, wealthHint, houseCard?.location || '', excludeNames, recentTriggerNote, lang),active.signal));
        if (!active() || getCharData() !== data) return null;
        data.discovery.turnsSinceLastTrigger=elapsedTurns;
        console.log(`[${MODULE_NAME}] 발견 체크 결과:`, result);
        save(); // turnsSinceLastTrigger 증가분 저장
        if (!result?.triggered) { if (force) toastr.info('이번엔 트리거 안 됐어요 (정상 — 장면이 안 맞으면 그런 거예요)'); return; }
        // 모델이 triggered:true를 줘도, qualityScore가 기준 미달이면 코드 단에서 강제로 무효화 —
        // 프롬프트 글로만 자율규제 시키는 것보다 확실한 하드 게이트
        const score = Number(result.qualityScore) || 0;
        if (score < DISCOVERY_QUALITY_THRESHOLD) {
            console.log(`[${MODULE_NAME}] 발견 거부 (품질점수 ${score} < 기준 ${DISCOVERY_QUALITY_THRESHOLD}):`, result.name);
            if (force) toastr.info(`품질점수 미달로 거부됨 (${score}/10)`);
            return;
        }

        if (!selectUnique([result], [...gatherAllItems(), ...(data.generationHistory || [])], 1).length) return;
        const item = { id: uid(), emoji: result.emoji || '🎁', name: result.name || '', conceptKey: result.conceptKey || '', brand: result.brand || '', tmi: result.tmi || '', foundAt: Date.now() };
        if (data.discovery.queue.length >= DISCOVERY_QUEUE_CAP) data.discovery.queue.shift(); // 12개 꽉 차면 가장 오래된 것부터 FIFO 제거
        data.discovery.queue.push(item);
        rememberItems(data, [item]);
        data.discovery.cooldownTurns = DISCOVERY_COOLDOWN_TURNS; // 트리거 직후 하드 쿨다운
        data.discovery.turnsSinceLastTrigger = 0;
        data.discovery.lastTriggerSummary = `${item.name} — ${(item.tmi || '').slice(0, 100)}`;
        save();

        toastr.info(`🎁 수집가가 ${charName}가 몰래 가지고 있는 물건정보를 빼왔어요!`);
        if (state.isPanelOpen && state.currentTab === 'discovery') renderBody();
    } catch (e) { console.warn(`[${MODULE_NAME}] 발견 체크 실패:`, e.message); }
}

// 탭을 옮겼다가 돌아와도 로딩 상태를 표시하고 같은 캐릭터의 중복 요청을 막는다.
const collectionJobs = new Map();
function collectionKey(kind) {
    return JSON.stringify([getCharKey(), currentRoomKey(), kind]);
}
function bindCollection(id, kind, tab, work) {
    const button = document.getElementById(id);
    if (!button) return;
    const key = collectionKey(kind);
    if (collectionJobs.has(key)) button.textContent = '수집 취소';
    button.onclick = async () => {
        const redraw = () => {
            if (state.isPanelOpen && state.currentTab === tab && collectionKey(kind) === key) renderBody();
        };
        const previous = collectionJobs.get(key);
        if (previous) {
            collectionJobs.delete(key);
            previous.controller.abort();
            previous.cancel?.();
            redraw();
            return;
        }
        const job = { controller: new AbortController() };
        const data = getCharData();
        const active = () => collectionJobs.get(key) === job && collectionKey(kind) === key && getCharData() === data;
        active.signal = job.controller.signal;
        collectionJobs.set(key, job);
        button.textContent = '수집 취소';
        try {
            await work(active, job);
        } catch (e) {
            if (active()) toastr.error(e.message);
        } finally {
            if (collectionJobs.get(key) === job) {
                collectionJobs.delete(key);
                redraw();
            }
        }
    };
}
function houseLoadingMarkup(msg) {
    return `<div class="csr-house-loading" role="status" aria-live="polite">
        <div class="csr-road-scene" aria-hidden="true">
            <div class="csr-moving-truck"></div>
            <div class="csr-moving-road"></div>
        </div>
        <div class="csr-house-loading-label">${esc(msg)}</div>
    </div>`;
}
// ─── 렌더링: 거주지 카드 ────────────────────
function formatWorldClass(wc) {
    if (!wc) return '-';
    const labels = { REALISTIC: '현실', FANTASY: '판타지', HISTORICAL: '시대극', MAJOR_IP: '메이저IP' };
    const base = labels[wc.category] || wc.category || '-';
    if (wc.category === 'MAJOR_IP' && wc.subtype) return `${base} (${wc.subtype})`;
    if (wc.subtype) return `${base} · ${wc.subtype}`;
    return base;
}
function deedRow(label, value) {
    return `<div style="border-bottom:1px dashed ${DEED.line};padding-bottom:6px">
        <div style="font-size:9px;color:${DEED.gold};font-weight:800;letter-spacing:.4px;text-transform:uppercase">${esc(label)}</div>
        <div style="font-size:12px;color:${DEED.ink};font-weight:700;margin-top:2px;word-break:break-word">${esc(value ?? '-')}</div>
    </div>`;
}
function showHistoryPopup(idx) {
    const card = getCharData().house.history[idx];
    if (!card) return;
    document.getElementById('csr-history-popup')?.remove();
    const appendixHtml = card.appendix?.length
        ? `<ul style="margin:8px 0 0;padding-left:16px;font-size:11px;color:${DEED.ink};opacity:.8;line-height:1.6">
            ${card.appendix.map((a) => `<li>${esc(a)}</li>`).join('')}
        </ul>`
        : '';
    // 룰렛/아이템모달 방식과 동일: flex 중앙정렬+inset:0 대신 창 크기 기준 top/left를 미리 계산해서
    // 고정 배치 — 모바일 뷰포트 변화로 위로 솟구쳐서 안 내려오는 문제 방지.
    const mw = Math.min(340, window.innerWidth * 0.9);
    const ml = Math.max(10, (window.innerWidth - mw) / 2);
    const mt = Math.max(10, Math.min(window.innerHeight * 0.1, window.innerHeight - 500));
    const mh = Math.min(window.innerHeight * 0.8, window.innerHeight - mt - 10);

    const modal = document.createElement('div');
    modal.id = 'csr-history-popup';
    modal.style.cssText = `position:fixed;top:${mt}px;left:${ml}px;width:${mw}px;max-height:${mh}px;overflow-y:auto;background:${DEED.bgCard};border-radius:16px;padding:18px 16px;font-family:system-ui;z-index:10800;box-shadow:0 8px 40px rgba(0,0,0,.4)`;
    modal.innerHTML = `
            <button id="csr-history-popup-close" style="position:absolute;top:10px;right:10px;border:none;background:none;font-size:14px;color:${DEED.ink};opacity:.6;cursor:pointer">✕</button>
            <h3 style="font-family:'Georgia',serif;margin:0 0 12px;color:${DEED.ink};font-size:15px">📦 이전 거주지</h3>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 12px">
                ${deedRow('세계관', formatWorldClass(card._worldClass))}
                ${deedRow('거주형태', card.residenceType)}
                ${deedRow('가격', card.price)}
                ${deedRow('건물유형', card.buildingType)}
                ${deedRow('방·욕실', `${card.rooms ?? '-'}룸 · ${card.bathrooms ?? '-'}욕실`)}
                ${deedRow('구조', card.structureStyle)}
                ${deedRow('마당', card.hasYard ? '있음' : '없음')}
                ${deedRow('차고', card.hasGarage ? '있음' : '없음')}
                ${deedRow('위치', card.location)}
                ${deedRow('주소', card.address)}
                ${deedRow('입주시기', card.moveInDate)}
                ${deedRow('상태', card.status)}
                ${deedRow('인테리어', card.interiorStyle)}
                ${deedRow('리모델링', card.renovation)}
            </div>
            <div style="margin-top:14px;background:#FBF8F1;border:1px dashed ${DEED.line};border-radius:12px;padding:12px 13px">
                <div style="font-size:10px;font-weight:800;color:${DEED.gold};margin-bottom:5px">🏷 집 이야기</div>
                <p style="margin:0;font-size:11px;color:${DEED.ink};line-height:1.6;opacity:.9">${esc(card.story)}</p>
            </div>
            ${appendixHtml}`;
    document.body.appendChild(modal);
    document.getElementById('csr-history-popup-close')?.addEventListener('click', () => modal.remove());
}
function renderDeed() {
    const data = getCharData();
    const card = data.house.current;
    const ctx = SillyTavern.getContext();
    const charName = ctx.characters?.[ctx.characterId]?.name || '캐릭터';

    if (!card) {
        return `<div style="text-align:center;color:${DEED.ink};opacity:.6;font-size:12px;padding:30px 10px">아직 생성된 거주지가 없어요.<br>위에서 "집 생성하기"를 눌러주세요.</div>`;
    }
    const historyHtml = data.house.history.length
        ? `<details style="margin-top:12px;border-top:1px solid ${DEED.line};padding-top:9px">
            <summary style="font-size:11px;font-weight:800;color:${DEED.ink};cursor:pointer">거주 이력 (${data.house.history.length})</summary>
            <ul style="margin:8px 0 0;padding-left:0;list-style:none;font-size:11px;color:${DEED.ink};opacity:.85;line-height:1.6">
                ${data.house.history.map((h, i) => `
                    <li style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 0;border-bottom:1px dashed ${DEED.line}">
                        <span class="csr-history-item" data-idx="${i}" style="cursor:pointer;flex:1">${esc(h.location)} · ${esc(h.residenceType)} (${esc(h.moveInDate)})</span>
                        <button class="csr-history-del" data-idx="${i}" title="이 이력 삭제" style="border:none;background:none;color:${DEED.ink};opacity:.5;cursor:pointer;font-size:12px;flex-shrink:0;padding:2px 4px">✕</button>
                    </li>`).join('')}
            </ul>
        </details>`
        : '';
    const appendixHtml = card.appendix?.length
        ? `<details style="margin-top:12px;border-top:1px solid ${DEED.line};padding-top:9px">
            <summary style="font-size:11px;font-weight:800;color:${DEED.ink};cursor:pointer">부록 · 추가 자산 / TMI</summary>
            <ul style="margin:8px 0 0;padding-left:16px;font-size:11px;color:${DEED.ink};opacity:.8;line-height:1.6">
                ${card.appendix.map((a) => `<li>${esc(a)}</li>`).join('')}
            </ul>
        </details>`
        : '';

    return `
    <div style="background:${DEED.bgCard};border:1px solid ${DEED.line};border-radius:14px;padding:18px 16px;position:relative;overflow:hidden">
        <h3 style="font-family:'Georgia',serif;margin:0 0 12px;color:${DEED.ink};font-size:16px">${esc(charName)}의 거처</h3>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 12px">
            ${deedRow('세계관', formatWorldClass(card._worldClass))}
            ${deedRow('거주형태', card.residenceType)}
            ${deedRow('가격', card.price)}
            ${deedRow('건물유형', card.buildingType)}
            ${deedRow('방·욕실', `${card.rooms ?? '-'}룸 · ${card.bathrooms ?? '-'}욕실`)}
            ${deedRow('구조', card.structureStyle)}
            ${deedRow('마당', card.hasYard ? '있음' : '없음')}
            ${deedRow('차고', card.hasGarage ? '있음' : '없음')}
            ${deedRow('위치', card.location)}
            ${deedRow('주소', card.address)}
            ${deedRow('입주시기', card.moveInDate)}
            ${deedRow('상태', card.status)}
            ${deedRow('인테리어', card.interiorStyle)}
            ${deedRow('리모델링', card.renovation)}
        </div>
        <div style="margin-top:14px;background:#FBF8F1;border:1px dashed ${DEED.line};border-radius:12px;padding:12px 13px">
            <div style="font-size:10px;font-weight:800;color:${DEED.gold};margin-bottom:5px">🏷 집 이야기</div>
            <p style="margin:0;font-size:11px;color:${DEED.ink};line-height:1.6;opacity:.9">${esc(card.story)}</p>
        </div>
        <button id="csr-move-btn" style="width:100%;margin-top:14px;padding:10px;border:none;border-radius:12px;background:${DEED.ink};color:${DEED.bg};font-weight:800;font-size:12px;cursor:pointer">🚚 이사가기</button>
        <button id="csr-lore-btn" style="width:100%;margin-top:10px;padding:10px;border:1px dashed ${DEED.gold};border-radius:12px;background:#FBF6E8;color:#8a6d1a;font-weight:800;font-size:11px;cursor:pointer">📋 로어북용 복사</button>
        <button id="csr-apply-world-labels-btn" style="width:100%;margin-top:10px;padding:10px;border:1px dashed ${DEED.ink};border-radius:12px;background:#fff;color:${DEED.ink};font-weight:800;font-size:11px;cursor:pointer">🌍 세계관에 맞게 탭2 이름 변경</button>
        ${appendixHtml}
        ${historyHtml}
    </div>`;
}

// ─── 렌더링: 아이템 그리드 / 식료품 ──────────
function renderItemGrid(spaceKey) {
    const slot = getCharData().spaces[spaceKey];
    if (!slot) return `<div style="text-align:center;color:${CUTE.text};opacity:.6;font-size:12px;padding:30px 10px;grid-column:1/-1">아래 버튼으로 불러와주세요.</div>`;
    if (slot.empty) return `<div style="text-align:center;color:${CUTE.text};opacity:.6;font-size:12px;padding:30px 10px;grid-column:1/-1">${esc(slot.emptyReason || '이 세계관에는 존재하지 않는 공간이에요.')}</div>`;
    return slot.items.map((it, idx) => {
        if (!it.unlocked) {
            return `<div class="csr-item-slot" data-action="unlock" data-idx="${idx}" style="aspect-ratio:1;border-radius:14px;background:repeating-linear-gradient(45deg,#fff,#fff 6px,#f6eef5 6px,#f6eef5 12px);display:flex;flex-direction:column;align-items:center;justify-content:center;position:relative;cursor:pointer">
                <div style="font-size:22px">🔒</div>
                <div style="position:absolute;bottom:5px;font-size:9px;background:${CUTE.yellow};border-radius:8px;padding:2px 6px;font-weight:800;color:${CUTE.text}">${it.unlockCost}P 해금</div>
            </div>`;
        }
        return `<div class="csr-item-slot" data-action="open" data-idx="${idx}" style="aspect-ratio:1;border-radius:14px;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;position:relative;cursor:pointer">
            <div style="font-size:22px">${esc(safeEmoji(it.emoji))}</div>
            <div style="font-size:9px;color:${CUTE.text};font-weight:800;margin-top:3px;text-align:center;padding:0 4px">${esc(it.name)}</div>
            ${it.pinned ? `<div style="position:absolute;top:4px;right:4px;font-size:10px">📌</div>` : ''}
        </div>`;
    }).join('');
}
function renderFoodList(subtype) {
    const slot = getCharData()[subtype];
    if (!slot) return `<div style="text-align:center;color:${CUTE.text};opacity:.6;font-size:12px;padding:20px">${collectionJobs.has(collectionKey('food:'+subtype))?'불러오는 중...':'아직 수집한 목록이 없어요.'}</div>`;
    if (slot.empty) return `<div style="text-align:center;color:${CUTE.text};opacity:.6;font-size:12px;padding:20px">이 시대/세계관엔 해당 공간이 없어요.</div>`;
    return slot.list.map((f, idx) => {
        if (!f.unlocked) {
            return `<div class="csr-food-row" data-action="unlock" data-idx="${idx}" style="display:flex;align-items:center;justify-content:space-between;padding:9px 0;border-bottom:1px dashed #f1d8e0;cursor:pointer">
                <div style="font-size:12px;color:${CUTE.text};font-weight:700">🔒 ???</div>
                <div style="font-size:9px;background:${CUTE.yellow};padding:2px 7px;border-radius:8px;font-weight:800;color:${CUTE.text}">${f.unlockCost}P 해금</div>
            </div>`;
        }
        const clickable = !!f.tmi;
        return `<div class="csr-food-row" ${clickable ? `data-action="open" data-idx="${idx}"` : ''} style="display:flex;align-items:center;justify-content:space-between;padding:9px 0;border-bottom:1px dashed #f1d8e0;${clickable ? 'cursor:pointer' : ''}">
            <div style="font-size:12px;color:${CUTE.text};font-weight:700">${esc(safeEmoji(f.emoji))} ${esc(f.name)} ${f.pinned ? '📌' : ''}</div>
            <div style="font-size:10px;color:#9b8aa0;font-weight:700">${esc(f.qty)}</div>
        </div>`;
    }).join('');
}

// ─── 렌더링: 탭 본문 ────────────────────────
function renderHouseTab() {
    const hasHouse = !!getCharData().house.current;
    const loadingMessage = collectionJobs.get(collectionKey('house'))?.message;
    return `
    <div style="padding:14px">
        <div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap">
            ${WORLD_CATS.map((c) => `<div class="csr-cat-chip" aria-pressed="${c === state.currentCategory}" data-cat="${esc(c)}" style="flex:none;padding:7px 12px;border-radius:999px;background:${c === state.currentCategory ? DEED.ink : '#fff'};color:${c === state.currentCategory ? DEED.bg : DEED.ink};border:1px solid ${DEED.line};font-size:11px;font-weight:800;cursor:pointer;white-space:nowrap">${esc(c)}</div>`).join('')}
        </div>
        <input id="csr-ref-input" style="width:100%;border:1px solid ${DEED.line};background:#fff;border-radius:10px;padding:10px 12px;font-size:12px;color:${DEED.ink};margin-bottom:10px;box-sizing:border-box" placeholder="예: 뉴욕 맨하탄 · 조선 한성 · 해리포터-런던 · 비워두면 자동">
        ${!hasHouse ? `<button id="csr-generate-btn"  style="width:100%;padding:12px;border:none;border-radius:12px;background:${DEED.ink};color:${DEED.bg};font-weight:800;font-size:13px;cursor:pointer;margin-bottom:16px">집 생성하기</button>` : ''}
        <div id="csr-deed-container">${loadingMessage ? houseLoadingMarkup(loadingMessage)+(hasHouse?'<button id="csr-move-btn">이사 취소</button>':'') : renderDeed()}</div>
    </div>`;
}
function renderItemsTab() {
    return `
    <div style="padding:14px">
        <div style="display:grid;grid-template-columns:repeat(4, 1fr);gap:6px;padding-bottom:10px">
            ${SPACES.map((s) => { const d = getSpaceDisplay(s.key); return `<div class="csr-space-chip" aria-pressed="${s.key === state.currentSpace}" data-space="${s.key}" style="display:flex;align-items:center;justify-content:center;gap:4px;line-height:1.4;padding:7px 6px;border-radius:999px;background:${s.key === state.currentSpace ? CUTE.lav : '#fff'};color:${CUTE.text};font-size:10px;font-weight:800;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><span style="font-size:13px;flex-shrink:0">${esc(d.emoji)}</span><span style="overflow:hidden;text-overflow:ellipsis">${esc(d.label)}</span></div>`; }).join('')}
        </div>
        <div id="csr-tab2-body"></div>
    </div>`;
}
function renderTab2Body() {
    if (state.currentSpace === 'kitchen' && state.foodSubview) {
        const data = getCharData();
        const bundleOn = !!data[`${state.foodSubview}BundleInjected`];
        const hasSlot = !!data[state.foodSubview];
        const pantryD = getFoodSubDisplay('pantry');
        const fridgeD = getFoodSubDisplay('fridge');
        const curD = state.foodSubview === 'pantry' ? pantryD : fridgeD;
        return `
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap">
            <button id="csr-back-btn" style="border:none;background:rgba(0,0,0,.06);border-radius:10px;padding:7px 11px;font-weight:800;font-size:11px;color:${CUTE.text};cursor:pointer">‹ 뒤로</button>
            <div style="font-size:14px;font-weight:800;color:${CUTE.text}">${esc(curD.emoji)} ${esc(curD.label)}</div>
            <div style="display:flex;gap:6px;margin-left:auto">
                <button class="csr-food-switch" data-sub="pantry" style="border:none;padding:6px 12px;border-radius:999px;font-size:10px;font-weight:800;background:${state.foodSubview === 'pantry' ? CUTE.lav : '#fff'};color:${CUTE.text};cursor:pointer">${esc(pantryD.label)}</button>
                <button class="csr-food-switch" data-sub="fridge" style="border:none;padding:6px 12px;border-radius:999px;font-size:10px;font-weight:800;background:${state.foodSubview === 'fridge' ? CUTE.lav : '#fff'};color:${CUTE.text};cursor:pointer">${esc(fridgeD.label)}</button>
            </div>
        </div>
        <div style="background:#fff;border-radius:14px;padding:4px 13px;margin-bottom:10px">${renderFoodList(state.foodSubview)}</div>
        ${hasSlot ? `
        <div style="display:flex;gap:8px">
            <button id="csr-food-reroll-btn" style="flex:1;padding:8px;border-radius:12px;border:none;background:${CUTE.mint};font-weight:800;font-size:11px;color:${CUTE.text};cursor:pointer">🔄 새로채우기</button>
            <button id="csr-food-bundle-inject-btn" style="flex:1;padding:8px;border-radius:12px;border:none;background:${bundleOn ? CUTE.yellow : CUTE.lav};font-weight:800;font-size:11px;color:${CUTE.text};cursor:pointer">${bundleOn ? '✅ 주입중' : '📡 목록 주입하기'}</button>
        </div>` : '<button id="csr-food-reroll-btn">불러오기</button>'}`;
    }
    if (state.currentSpace === 'secret') {
        const list = getCharData().secretCollection.list;
        const d = getSpaceDisplay('secret');
        if (!list.length) {
            return `<div style="text-align:center;color:${CUTE.text};opacity:.6;font-size:12px;padding:30px 10px">
                ${esc(d.emoji)} 아직 비밀수집함이 비어있어요.<br>🎁 발견함에서 저장하면 여기 쌓여요.
            </div>`;
        }
        return `<div style="max-height:50vh;overflow-y:auto;background:#fff;border-radius:14px;padding:4px 13px">
            ${list.map((it, idx) => `
                <div class="csr-secret-row" data-idx="${idx}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 0;border-bottom:1px dashed #f1d8e0;cursor:pointer">
                    <div style="font-size:12px;color:${CUTE.text};font-weight:700;flex:1">${esc(safeEmoji(it.emoji))} ${esc(it.name)} ${it.injected ? '📡' : ''}</div>
                    ${it.brand ? `<div style="font-size:10px;color:#9b8aa0;font-weight:700;flex-shrink:0">${esc(it.brand)}</div>` : ''}
                    <button class="csr-secret-del" data-idx="${idx}" title="삭제" style="border:none;background:none;color:${CUTE.text};opacity:.4;cursor:pointer;font-size:12px;flex-shrink:0;padding:2px 4px">✕</button>
                </div>`).join('')}
        </div>
        <div style="margin-top:8px;font-size:10px;color:${CUTE.text};opacity:.6;text-align:center">${list.length}개 수집됨</div>`;
    }
    // 주방 포함 모든 공간: 표준 12개 그리드. 주방일 때만 위에 팬트리/냉장고 보기 버튼 추가.
    const isKitchen = state.currentSpace === 'kitchen';
    const slot = getCharData().spaces[state.currentSpace];
    let kitchenNav = '';
    if (isKitchen) {
        const pantryD2 = getFoodSubDisplay('pantry');
        const fridgeD2 = getFoodSubDisplay('fridge');
        kitchenNav = `
        <div style="display:flex;gap:8px;margin-bottom:12px">
            <button id="csr-pantry-btn" style="flex:1;min-width:0;padding:9px 6px;border-radius:12px;border:none;background:${CUTE.mint};font-weight:800;font-size:11px;color:${CUTE.text};cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(pantryD2.emoji)} ${esc(pantryD2.label)} 보기</button>
            <button id="csr-fridge-btn" style="flex:1;min-width:0;padding:9px 6px;border-radius:12px;border:none;background:${CUTE.mint};font-weight:800;font-size:11px;color:${CUTE.text};cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(fridgeD2.emoji)} ${esc(fridgeD2.label)} 보기</button>
        </div>`;
    }
    return `
    ${kitchenNav}
    ${!slot ? `<button id="csr-load-space-btn" style="width:100%;padding:10px;border:none;border-radius:12px;background:${CUTE.lav};color:${CUTE.text};font-weight:800;font-size:12px;cursor:pointer;margin-bottom:10px">불러오기</button>` : ''}
    <div id="csr-item-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin-bottom:10px">${renderItemGrid(state.currentSpace)}</div>
    ${slot ? `<button id="csr-room-reroll-btn" style="width:100%;padding:9px;border-radius:12px;border:none;background:${CUTE.mint};font-weight:800;font-size:11px;color:${CUTE.text};cursor:pointer">🔄 다시 채우기 (핀 제외, 대부분 무잠금 + 일부만 잠금)</button>` : ''}`;
}

// ─── 🎁 발견함 탭 ────────────────────────────
function renderDiscoveryTab() {
    const queue = getCharData().discovery.queue;
    if (!queue.length) {
        return `<div style="text-align:center;color:${DEED.ink};opacity:.6;font-size:12px;padding:40px 10px">
            아직 발견한 게 없어요.<br>롤플 중에 가끔, 아주 드물게 뭔가 나타날 수 있어요.
        </div>`;
    }
    return `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:9px">
        ${queue.map((it, idx) => `
            <div class="csr-discovery-slot" data-idx="${idx}" style="aspect-ratio:1;border-radius:14px;background:#1a1a1a;display:flex;align-items:center;justify-content:center;position:relative;cursor:pointer;overflow:hidden">
                <span style="font-size:26px;opacity:.5;filter:brightness(0)">🎁</span>
                <span style="position:absolute;font-size:22px;font-weight:900;color:#fff">?</span>
            </div>`).join('')}
    </div>
    <div style="margin-top:10px;font-size:10px;color:${DEED.ink};opacity:.5;text-align:center">${queue.length}/${DISCOVERY_QUEUE_CAP}개 미확인</div>`;
}
function bindDiscoveryTab() {
    document.querySelectorAll('.csr-discovery-slot').forEach((el) => el.addEventListener('click', () => {
        showDiscoveryRevealPopup(parseInt(el.dataset.idx));
    }));
}
function showDiscoveryRevealPopup(idx) {
    const item = getCharData().discovery.queue[idx];
    if (!item) return;
    document.getElementById('csr-discovery-popup')?.remove();
    // 다른 모달들과 동일한 안전 패턴: flex 중앙정렬+inset:0 대신 고정 px 좌표로 배치
    const mw = Math.min(280, window.innerWidth * 0.85);
    const ml = Math.max(10, (window.innerWidth - mw) / 2);
    const mt = Math.max(10, window.innerHeight * 0.18);

    const modal = document.createElement('div');
    modal.id = 'csr-discovery-popup';
    modal.style.cssText = `position:fixed;top:${mt}px;left:${ml}px;width:${mw}px;background:${DEED.bgCard};border-radius:18px;padding:22px 18px;text-align:center;font-family:system-ui;z-index:11000;box-shadow:0 8px 40px rgba(0,0,0,.5)`;
    modal.innerHTML = `
        <button id="csr-discovery-close" style="position:absolute;top:10px;right:12px;border:none;background:none;font-size:14px;color:${DEED.ink};opacity:.6;cursor:pointer">✕</button>
        <div id="csr-discovery-stage" style="height:100px;display:flex;align-items:center;justify-content:center;position:relative">
            <div id="csr-discovery-box" style="font-size:48px;filter:brightness(0)">🎁</div>
            <div id="csr-discovery-flash" style="position:absolute;width:10px;height:10px;border-radius:50%;background:#fff;opacity:0"></div>
            <div id="csr-discovery-emoji" style="position:absolute;font-size:48px;opacity:0;transform:scale(0)">${esc(safeEmoji(item.emoji))}</div>
        </div>
        <div id="csr-discovery-info" style="opacity:0;transform:translateY(8px);transition:opacity .4s,transform .4s">
            <div style="font-weight:800;font-size:14px;color:${DEED.ink};margin-top:6px">${esc(item.name)}</div>
            ${item.brand ? `<div style="font-size:11px;color:${DEED.gold};font-weight:700;margin-top:2px">${esc(item.brand)}</div>` : ''}
            <div style="font-size:11px;color:#555;line-height:1.6;background:#FFF7E8;border-radius:10px;padding:10px;margin-top:10px;text-align:left">${esc(item.tmi)}</div>
        </div>
        <div id="csr-discovery-actions" style="opacity:0;display:flex;gap:8px;margin-top:12px;transition:opacity .4s">
            <button id="csr-discovery-discard" style="flex:1;padding:9px;border:1px solid ${DEED.line};border-radius:12px;background:#fff;color:${DEED.ink};font-weight:800;font-size:12px;cursor:pointer">버리기</button>
            <button id="csr-discovery-save" style="flex:1;padding:9px;border:none;border-radius:12px;background:${DEED.ink};color:${DEED.bg};font-weight:800;font-size:12px;cursor:pointer">저장할까요?</button>
        </div>
    `;
    document.body.appendChild(modal);
    document.getElementById('csr-discovery-close')?.addEventListener('click', () => modal.remove());

    // ── 리빌 애니메이션 시퀀스: 흔들림 → 플래시 → 아이템 등장 → 정보/버튼 페이드인 ──
    const box = document.getElementById('csr-discovery-box');
    const flash = document.getElementById('csr-discovery-flash');
    const emojiEl = document.getElementById('csr-discovery-emoji');
    box.style.animation = 'csr-box-shake 0.6s ease-in-out';
    setTimeout(() => {
        box.style.transition = 'opacity .15s';
        box.style.opacity = '0';
        flash.style.transition = 'transform .5s ease-out, opacity .5s ease-out';
        flash.style.opacity = '1';
        flash.style.transform = 'scale(18)';
        setTimeout(() => { flash.style.opacity = '0'; }, 350);
        setTimeout(() => {
            emojiEl.style.transition = 'opacity .3s, transform .3s cubic-bezier(.34,1.56,.64,1)';
            emojiEl.style.opacity = '1';
            emojiEl.style.transform = 'scale(1)';
            document.getElementById('csr-discovery-info').style.opacity = '1';
            document.getElementById('csr-discovery-info').style.transform = 'translateY(0)';
        }, 300);
        setTimeout(() => { document.getElementById('csr-discovery-actions').style.opacity = '1'; }, 600);
    }, 600);

    document.getElementById('csr-discovery-discard')?.addEventListener('click', () => {
        const data = getCharData();
        data.discovery.queue = data.discovery.queue.filter((it) => it.id !== item.id);
        save();
        modal.remove();
        toastr.info('아쉽지만 그냥 흘려보냈어요.');
        if (state.currentTab === 'discovery') renderBody();
    });
    document.getElementById('csr-discovery-save')?.addEventListener('click', () => {
        const data = getCharData();
        data.discovery.queue = data.discovery.queue.filter((it) => it.id !== item.id);
        data.secretCollection.list.unshift({ id: item.id, emoji: item.emoji, name: item.name, brand: item.brand, tmi: item.tmi, foundAt: item.foundAt, injected: false });
        save();
        modal.remove();
        toastr.success('🗃️ 비밀수집함에 저장했어요!');
        if (state.currentTab === 'discovery') renderBody();
    });
}

// ─── 모달 ───────────────────────────────────
function showSecretItemPopup(idx) {
    const item = getCharData().secretCollection.list[idx];
    if (!item) return;
    document.getElementById('csr-secret-popup')?.remove();
    const mw = Math.min(280, window.innerWidth * 0.85);
    const ml = Math.max(10, (window.innerWidth - mw) / 2);
    const mt = Math.max(10, window.innerHeight * 0.18);
    const modal = document.createElement('div');
    modal.id = 'csr-secret-popup';
    modal.style.cssText = `position:fixed;top:${mt}px;left:${ml}px;width:${mw}px;background:#fff;border-radius:18px;padding:20px;font-family:system-ui;z-index:10500;box-shadow:0 8px 40px rgba(0,0,0,.4)`;
    modal.innerHTML = `
        <button id="csr-secret-close-x" style="position:absolute;top:10px;right:12px;background:none;border:none;cursor:pointer;font-size:14px;color:${CUTE.text};opacity:.6">✕</button>
        <div style="font-size:30px;text-align:center;margin-bottom:6px">${esc(safeEmoji(item.emoji))}</div>
        <div style="font-weight:800;font-size:15px;color:${CUTE.text};text-align:center">${esc(item.name)}</div>
        ${item.brand ? `<div style="font-weight:700;color:#9b8aa0;margin:4px 0 10px;font-size:12px;text-align:center">${esc(item.brand)}</div>` : ''}
        <div style="font-size:11px;color:#555;line-height:1.55;background:#FFF7E8;border-radius:10px;padding:10px;margin-top:8px">${esc(item.tmi)}</div>
        <button id="csr-secret-inject" style="margin-top:9px;width:100%;padding:9px;border:none;border-radius:12px;background:${item.injected ? CUTE.yellow : CUTE.lav};color:${CUTE.text};font-weight:800;cursor:pointer;font-size:11px">${item.injected ? '✅ 주입중 (눌러서 해제)' : '📡 주입하기'}</button>
        <button id="csr-secret-close" style="margin-top:7px;width:100%;padding:9px;border:none;border-radius:12px;background:${CUTE.text};color:#fff;font-weight:800;cursor:pointer;font-size:12px">닫기</button>
    `;
    document.body.appendChild(modal);
    document.getElementById('csr-secret-close')?.addEventListener('click', () => modal.remove());
    document.getElementById('csr-secret-close-x')?.addEventListener('click', () => modal.remove());
    document.getElementById('csr-secret-inject')?.addEventListener('click', () => {
        const nowInjected = toggleItemInjection(item);
        toastr.success(nowInjected ? '주입을 시작했어요 (다음 턴부터 반영)' : '주입을 해제했어요');
        refreshHeaderInjectBadge();
        modal.remove();
    });
}
// kind: 'room' | 'food'
function showItemModal(kind, containerKey, idx) {
    const data = getCharData();
    const item = kind === 'room' ? data.spaces[containerKey].items[idx] : data[containerKey].list[idx];
    document.getElementById('csr-modal')?.remove();

    // 챗틀로얄 방식: flex 중앙정렬 대신 창 크기 기준으로 top/left를 미리 계산해서 고정 배치
    // (모바일 키보드 등으로 뷰포트 높이가 바뀌어도 모달이 다시 중앙정렬되며 위로 솟구치는 문제 방지)
    const mw = Math.min(300, window.innerWidth * 0.9);
    const ml = Math.max(10, (window.innerWidth - mw) / 2);
    const mt = Math.max(10, Math.min(window.innerHeight * 0.15, window.innerHeight - 320));

    const modal = document.createElement('div');
    modal.id = 'csr-modal';
    modal.style.cssText = `position:fixed;top:${mt}px;left:${ml}px;width:${mw}px;background:#fff;border-radius:18px;padding:20px;font-family:system-ui;z-index:10500;box-shadow:0 8px 40px rgba(0,0,0,.4)`;
    modal.innerHTML = `
        <button id="csr-modal-close-x" style="position:absolute;top:10px;right:12px;background:none;border:none;cursor:pointer;font-size:14px;color:${CUTE.text};opacity:.6">✕</button>
        <div style="font-weight:800;font-size:15px;color:${CUTE.text};padding-right:18px">${kind === 'room' ? esc(item.brand) : `${esc(safeEmoji(item.emoji))} ${esc(item.name)}`}</div>
        ${kind === 'room' ? `<div style="font-weight:800;color:${DEED.stamp};margin:5px 0 10px;font-size:13px">${esc(item.price)}</div>` : `<div style="font-size:10px;color:#9b8aa0;margin:4px 0 10px">${esc(item.qty || '')}</div>`}
        <div style="font-size:11px;color:#555;line-height:1.55;background:#FFF7E8;border-radius:10px;padding:10px">${esc(item.tmi)}</div>
        <button id="csr-modal-pin" style="margin-top:9px;width:100%;padding:9px;border:none;border-radius:12px;background:${CUTE.yellow};font-weight:800;color:${CUTE.text};cursor:pointer;font-size:11px">${item.pinned ? '📌 고정 해제' : '📌 고정하기'}</button>
        <button id="csr-modal-inject" style="margin-top:7px;width:100%;padding:9px;border:none;border-radius:12px;background:${item.injected ? CUTE.yellow : CUTE.lav};color:${CUTE.text};font-weight:800;cursor:pointer;font-size:11px">${item.injected ? '✅ 주입중 (눌러서 해제)' : '📡 주입하기'}</button>
        <button id="csr-modal-close" style="margin-top:7px;width:100%;padding:9px;border:none;border-radius:12px;background:${CUTE.text};color:#fff;font-weight:800;cursor:pointer;font-size:12px">닫기</button>
    `;
    document.body.appendChild(modal);
    document.getElementById('csr-modal-close')?.addEventListener('click', () => modal.remove());
    document.getElementById('csr-modal-close-x')?.addEventListener('click', () => modal.remove());
    document.getElementById('csr-modal-pin')?.addEventListener('click', () => {
        if (kind === 'room') togglePin(containerKey, idx);
        else toggleFoodPin(containerKey, idx);
        renderBody();
        modal.remove();
    });
    document.getElementById('csr-modal-inject')?.addEventListener('click', () => {
        const nowInjected = toggleItemInjection(item);
        toastr.success(nowInjected ? '주입을 시작했어요 (다음 턴부터 반영)' : '주입을 해제했어요');
        refreshHeaderInjectBadge();
        modal.remove();
    });
}

// ─── 메인 렌더 / 바인딩 ─────────────────────
function refreshHeaderPoints() {
    const el = document.getElementById('csr-header-pts');
    if (el) el.textContent = `${getTotalPoints()} P`;
}
function showPointHistoryPopup() {
    checkRefill();
    document.getElementById('csr-point-history-popup')?.remove();
    const settings = getSettings();
    const today = pointDay(Date.now());
    const entries = (Array.isArray(settings.pointHistory) ? settings.pointHistory : [])
        .filter((entry) => entry && pointDay(entry.timestamp) === today && Number.isFinite(entry.delta))
        .reverse();
    const earned = entries.reduce((sum, entry) => sum + Math.max(0, entry.delta), 0);
    const spent = entries.reduce((sum, entry) => sum + Math.max(0, -entry.delta), 0);
    const width = Math.min(320, window.innerWidth * 0.9);
    const popup = document.createElement('div');
    popup.id = 'csr-point-history-popup';
    popup.style.cssText = `position:fixed;top:${Math.max(10, window.innerHeight * 0.12)}px;left:${Math.max(10, (window.innerWidth - width) / 2)}px;width:${width}px;box-sizing:border-box;max-height:75vh;overflow-y:auto;background:${DEED.bgCard};border-radius:18px;padding:20px 16px;font-family:system-ui;z-index:10901;box-shadow:0 8px 40px rgba(0,0,0,.4);color:${DEED.ink}`;
    popup.innerHTML = `
        <button id="csr-point-history-close" style="position:absolute;top:10px;right:12px;border:none;background:none;font-size:14px;color:${DEED.ink};cursor:pointer">✕</button>
        <h3 style="margin:0 0 4px;font-size:15px">오늘의 포인트 내역</h3>
        <div style="font-size:10px;opacity:.65;margin-bottom:12px">${today} · 그남의 집 자체 포인트 ${settings.points}P</div>
        <div style="display:flex;gap:8px;font-size:12px;font-weight:800;margin-bottom:14px"><span style="flex:1;color:#2e8b57">적립 +${earned}P</span><span style="flex:1;color:#c0392b">사용 -${spent}P</span><span style="flex:1">합계 ${earned - spent >= 0 ? '+' : ''}${earned - spent}P</span></div>
        ${entries.length ? entries.map((entry) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:8px 0;border-top:1px solid ${DEED.line};font-size:11px"><span style="min-width:0;overflow-wrap:anywhere">${esc(entry.label)} <span style="opacity:.55">${new Date(entry.timestamp).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}</span></span><b style="white-space:nowrap;color:${entry.delta > 0 ? '#2e8b57' : '#c0392b'}">${entry.delta > 0 ? '+' : ''}${entry.delta}P</b></div>`).join('') : '<div style="font-size:11px;opacity:.65;padding:8px 0">오늘 기록된 포인트 변동이 없어요.</div>'}
        <div style="font-size:10px;opacity:.55;margin-top:12px">이 기능을 설치한 뒤의 변동부터 기록됩니다.</div>`;
    document.body.appendChild(popup);
    popup.querySelector('#csr-point-history-close')?.addEventListener('click', () => popup.remove());
}

// ─── 주입 현황 요약 ──────────────────────────
function getActiveInjections() {
    const data = getCharData();
    const list = [];
    for (const spaceKey of Object.keys(data.spaces || {})) {
        const slot = data.spaces[spaceKey];
        if (slot?.empty) continue;
        for (const it of slot?.items || []) {
            if (it.injected) list.push({ label: `${safeEmoji(it.emoji)} ${it.name}`, kind: 'item', item: it });
        }
    }
    for (const subtype of ['pantry', 'fridge']) {
        if (data[`${subtype}BundleInjected`]) {
            const fd = getFoodSubDisplay(subtype);
            list.push({ label: `${fd.emoji} ${fd.label} 목록 전체`, kind: 'bundle', subtype });
        }
        for (const it of data[subtype]?.list || []) {
            if (it.injected) list.push({ label: `${safeEmoji(it.emoji)} ${it.name}`, kind: 'item', item: it });
        }
    }
    for (const it of data.secretCollection?.list || []) {
        if (it.injected) list.push({ label: `${safeEmoji(it.emoji)} ${it.name}`, kind: 'item', item: it });
    }
    for (const item of getGiftShop().active()) list.push({ label: '🛍️ ' + item.name, kind: 'item', item });
    return list;
}
function refreshHeaderInjectBadge() {
    const btn = document.getElementById('csr-header-inject-btn');
    if (!btn) return;
    const count = getActiveInjections().length;
    btn.textContent = `📡 ${count}`;
    btn.style.opacity = count > 0 ? '1' : '.5';
}
function showInjectionSummaryPanel() {
    document.getElementById('csr-inject-summary')?.remove();
    const mw = Math.min(280, window.innerWidth * 0.85);
    const ml = Math.max(10, window.innerWidth - mw - 20);
    const mt = 60;
    const panel = document.createElement('div');
    panel.id = 'csr-inject-summary';
    panel.style.cssText = `position:fixed;top:${mt}px;left:${ml}px;width:${mw}px;max-height:60vh;overflow-y:auto;background:#fff;border-radius:14px;padding:14px;font-family:system-ui;z-index:10700;box-shadow:0 8px 40px rgba(0,0,0,.4)`;

    function renderList() {
        const items = getActiveInjections();
        panel.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
                <div style="font-weight:800;font-size:13px;color:${DEED.ink}">📡 주입중인 내용</div>
                <button id="csr-inject-summary-close" style="background:none;border:none;cursor:pointer;font-size:13px;color:${DEED.ink};opacity:.6">✕</button>
            </div>
            ${items.length === 0
                ? `<div style="font-size:11px;color:${DEED.ink};opacity:.6;text-align:center;padding:14px 0">현재 주입중인 게 없어요.</div>`
                : items.map((entry, i) => `
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 0;border-bottom:1px dashed ${DEED.line}">
                        <span style="font-size:12px;color:${DEED.ink}">${esc(entry.label)}</span>
                        <button class="csr-inject-remove" data-idx="${i}" style="font-size:10px;background:${CUTE.yellow};border:none;border-radius:8px;padding:3px 8px;font-weight:800;color:${CUTE.text};cursor:pointer;flex-shrink:0">해제</button>
                    </div>`).join('')}
        `;
        panel.querySelector('#csr-inject-summary-close')?.addEventListener('click', () => panel.remove());
        panel.querySelectorAll('.csr-inject-remove').forEach((btn) => btn.addEventListener('click', () => {
            const entry = items[parseInt(btn.dataset.idx)];
            if (entry.kind === 'bundle') toggleFoodBundleInjection(entry.subtype);
            else toggleItemInjection(entry.item);
            refreshHeaderInjectBadge();
            renderList();
        }));
    }
    renderList();
    document.body.appendChild(panel);
}

// ─── 룰렛 UI ─────────────────────────────────
function buildRouletteGradient() {
    let acc = 0;
    const stops = ROULETTE_OUTCOMES.map((o) => {
        const start = acc;
        acc += (o.weight / 100) * 360;
        return `${o.color} ${start}deg ${acc}deg`;
    });
    return `conic-gradient(${stops.join(',')})`;
}
function getOutcomeMidAngle(key) {
    let acc = 0;
    for (const o of ROULETTE_OUTCOMES) {
        const start = acc;
        acc += (o.weight / 100) * 360;
        if (o.key === key) return (start + acc) / 2;
    }
    return 0;
}
function showRoulettePopup() {
    document.getElementById('csr-roulette-popup')?.remove();
    const s = getSettings();
    const hasMinigame = typeof window.stMiniGamesOpen === 'function';

    // 챗틀로얄/아이템모달 방식과 동일: flex 중앙정렬+inset:0 대신 창 크기 기준 top/left를 미리 계산해서
    // 고정 배치 — 모바일에서 숫자 입력창에 키보드가 뜨며 뷰포트가 바뀌어도 모달이 위로 솟구쳐서
    // 안 내려오는 문제를 방지함.
    const mw = Math.min(300, window.innerWidth * 0.9);
    const ml = Math.max(10, (window.innerWidth - mw) / 2);
    const mt = Math.max(10, Math.min(window.innerHeight * 0.12, window.innerHeight - 420));

    const modal = document.createElement('div');
    modal.id = 'csr-roulette-popup';
    modal.style.cssText = `position:fixed;top:${mt}px;left:${ml}px;width:${mw}px;background:${DEED.bgCard};border-radius:18px;padding:20px 16px;text-align:center;font-family:system-ui;z-index:10900;box-shadow:0 8px 40px rgba(0,0,0,.4)`;
    modal.innerHTML = `
        <button id="csr-roulette-close" style="position:absolute;top:10px;right:12px;border:none;background:none;font-size:14px;color:${DEED.ink};opacity:.6;cursor:pointer">✕</button>
        <h3 style="font-family:'Georgia',serif;margin:0 0 4px;color:${DEED.ink};font-size:15px">🎰 포인트 룰렛</h3>
        <div style="font-size:10px;color:${DEED.ink};opacity:.6;margin-bottom:14px">자체 보유 ${s.points}P</div>
        <div style="position:relative;width:170px;height:170px;margin:0 auto 16px">
          <div id="csr-roulette-wheel" style="width:170px;height:170px;border-radius:50%;background:${buildRouletteGradient()};border:4px solid ${DEED.ink};transition:transform 3s cubic-bezier(.17,.67,.12,.99)"></div>
          <div style="position:absolute;top:-10px;left:50%;transform:translateX(-50%);width:0;height:0;border-left:9px solid transparent;border-right:9px solid transparent;border-top:16px solid ${DEED.ink}"></div>
        </div>
        <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:6px;font-size:9px;color:${DEED.ink};opacity:.75;margin-bottom:14px">
          ${ROULETTE_OUTCOMES.map((o) => `<span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${o.color};margin-right:2px;vertical-align:middle"></span>${o.label}</span>`).join('')}
        </div>
        <div style="display:flex;gap:6px;margin-bottom:10px">
                <input id="csr-roulette-bet" type="number" min="1" max="${s.points}" value="${Math.min(10, s.points)}" placeholder="베팅 포인트" style="flex:1;padding:8px;border:1px solid ${DEED.line};border-radius:10px;font-size:12px;text-align:center">
                <button id="csr-roulette-spin-btn" style="padding:8px 14px;border:none;border-radius:10px;background:${DEED.ink};color:${DEED.bg};font-weight:800;font-size:12px;cursor:pointer" ${s.points <= 0 ? 'disabled' : ''}>스핀</button>
              </div>
        <div id="csr-roulette-result" style="font-size:12px;font-weight:800;color:${DEED.ink};min-height:18px"></div>
        ${hasMinigame ? `<button id="csr-open-minigame" style="width:100%;margin-top:12px;padding:9px;border:1px solid ${DEED.line};border-radius:10px;background:#FBF6E8;color:${DEED.ink};font-weight:800;font-size:12px;cursor:pointer">🎮 포인트 벌러가기</button>
        <div style="font-size:10px;color:${DEED.ink};opacity:.6;margin-top:5px">스네이크 5점·벽돌깨기 100점마다 5P · 퍼즐 완료 10~25P</div>` : ''}
    `;
    document.body.appendChild(modal);
    document.getElementById('csr-roulette-close')?.addEventListener('click', () => modal.remove());
    document.getElementById('csr-open-minigame')?.addEventListener('click', () => {
        modal.remove();
        closeFloat();
        window.stMiniGamesOpen();
    });

    document.getElementById('csr-roulette-spin-btn')?.addEventListener('click', () => {
        const betInput = document.getElementById('csr-roulette-bet');
        const bet = parseInt(betInput.value, 10);
        const spinBtn = document.getElementById('csr-roulette-spin-btn');
        const resultEl = document.getElementById('csr-roulette-result');
        const wheel = document.getElementById('csr-roulette-wheel');

        // 결과(당첨/꽝, 포인트 반영)는 미리 확정하고, 룰렛 휠은 그 결과에 맞춰 시각적으로만 돎
        const result = spinRoulette(bet);
        if (result.error) { toastr.warning(result.error); return; }

        spinBtn.disabled = true;
        betInput.disabled = true;
        resultEl.textContent = '';

        const mid = getOutcomeMidAngle(result.outcome.key);
        const spins = 5; // 시각적 회전 바퀴수
        const rotateTo = spins * 360 + ((360 - mid) % 360);
        wheel.style.transform = `rotate(${rotateTo}deg)`;

        setTimeout(() => {
            const isWin = result.outcome.pct > 0;
            resultEl.style.color = isWin ? '#2e8b57' : '#c0392b';
            resultEl.textContent = isWin
                ? `🎉 ${result.outcome.label}! +${Math.round(result.bet * result.outcome.pct / 100)}P (보유 ${result.newPoints}P)`
                : `💀 꽝! -${result.bet}P (보유 ${result.newPoints}P)`;
            refreshHeaderPoints();
            setTimeout(() => { modal.remove(); }, 2200);
        }, 3100);
    });
}
function renderBody() {
    const body = document.getElementById('csr-content');
    if (!body) return;
    document.body.classList.toggle('csr-st-theme', getSettings().appearance === 'st');
    refreshHeaderPoints();
    refreshHeaderInjectBadge();
    if (state.currentTab === 'house') {
        body.innerHTML = renderHouseTab();
        bindHouseTab();
    } else if (state.currentTab === 'items') {
        body.innerHTML = renderItemsTab();
        setInnerHTML('csr-tab2-body', renderTab2Body());
        bindItemsTab();
    } else if (state.currentTab === 'shop') {
        getGiftShop().render(body);
    } else if (state.currentTab === 'discovery') {
        body.innerHTML = `<div style="padding:14px">${renderDiscoveryTab()}</div>`;
        bindDiscoveryTab();
    } else if (state.currentTab === 'settings') {
        body.innerHTML = `<div style="padding:14px">${renderSettingsTabInner()}</div>`;
        bindSettingsTabInner();
        const info = document.createElement('details');
        info.className = 'csr-shop-info';
        body.firstElementChild.append(info);
        getGiftShop().bindInfo(info);
    }
}

async function chooseInitialProfileSources(active=()=>true, job={}) {
    const ctx = SillyTavern.getContext();
    const char = ctx.characters?.[ctx.characterId];
    const identity = `${getCharKey()}|${ctx.chatId || ''}`;
    if (ctx.extensionSettings?.weaveKit?.enabled === true && typeof globalThis.weaveKitReaderSource !== 'function') {
        throw new Error('위브키트가 아직 로드되지 않았어요. 잠시 후 다시 눌러 주세요.');
    }
    const kit = await activeWeaveSource();
    const world = await loadWorldInfoModule();
    const characterKey = String(char?.avatar || '').replace(/\.[^/.]+$/, '');
    const extraBooks = world.world_info?.charLore?.find((link) => link.name === characterKey)?.extraBooks || [];
    const names = [...new Set([
        char?.data?.extensions?.world,
        ...(Array.isArray(extraBooks) ? extraBooks : []),
        ...(Array.isArray(world.selected_world_info) ? world.selected_world_info : [world.selected_world_info]),
        ctx.chatMetadata?.[world.METADATA_KEY],
        ctx.powerUserSettings?.persona_description_lorebook,
        ...(kit?.books || []),
    ].filter((name) => typeof name === 'string' && name.trim() && !name.startsWith('위브키트/') && name !== kit?.book))];
    const groups = await Promise.all(names.map(async (book) => {
        const data = await world.loadWorldInfo(book);
        if (!data?.entries) throw new Error(`연결 로어북을 읽지 못했어요: ${book}`);
        return { book, entries: Object.entries(data.entries)
            .filter(([, entry]) => !entry?.disable && typeof entry?.content === 'string' && entry.content.trim())
            .map(([uid, entry]) => ({ book, uid, title: entry.comment || (Array.isArray(entry.key) ? entry.key.join(', ') : String(entry.key || '')) || uid })) };
    }));
    if(!active())return null;
    const choices = groups.flatMap((group) => group.entries);
    const data = getCharData();
    const previous = new Set((data.profileLoreSourceId === (kit?.book || 'original') ? data.profileLoreSelection || [] : [])
        .map(({ book, uid }) => `${book}\u0000${uid}`));
    const width = Math.min(370, window.innerWidth * 0.92);
    const modal = document.createElement('div');
    modal.id = 'csr-source-picker';
    modal.style.cssText = `position:fixed;top:${Math.max(10, window.innerHeight * 0.1)}px;left:${Math.max(10, (window.innerWidth - width) / 2)}px;width:${width}px;box-sizing:border-box;max-height:80vh;display:flex;flex-direction:column;background:${DEED.bgCard};border-radius:16px;padding:17px;z-index:10902;box-shadow:0 8px 40px rgba(0,0,0,.4);font-family:system-ui;color:${DEED.ink}`;
    let choiceIndex = 0;
    modal.innerHTML = `<h3 style="font-size:14px;margin:0 0 6px">집 생성에 읽을 자료</h3>
        <div style="font-size:11px;margin-bottom:11px">${kit ? '위브키트 현재 슬롯의 캐시트와 켜진 성격·킨크·NPC 정보를 읽어요.' : '현재 캐릭터 카드의 캐시트를 읽어요.'} 페르소나와 최근 대화는 기존대로 읽어요.</div>
        <div style="font-size:11px;font-weight:800;margin-bottom:7px">연결 로어북에서 추가할 항목</div>
        <div style="overflow-y:auto;min-height:0;flex:1;border:1px solid ${DEED.line};border-radius:9px;padding:8px">${groups.length ? groups.map((group) => `<div style="font-size:11px;font-weight:800;margin:8px 0 3px">${esc(group.book)}</div>${group.entries.length ? group.entries.map((entry) => `<label style="display:flex;gap:7px;align-items:start;font-size:11px;padding:3px 0;cursor:pointer"><input type="checkbox" data-source-idx="${choiceIndex++}" ${previous.has(`${entry.book}\u0000${entry.uid}`) ? 'checked' : ''}><span>${esc(entry.title)}</span></label>`).join('') : '<div style="font-size:10px;opacity:.6">활성 항목 없음</div>'}`).join('') : '<div style="font-size:11px;opacity:.6">연결된 로어북이 없어요.</div>'}</div>
        <div style="font-size:10px;opacity:.6;margin-top:8px">선택한 항목으로 첫 집을 만들고 선물상점 정보도 함께 분석해요.</div>
        <div style="display:flex;gap:8px;margin-top:12px"><button id="csr-source-cancel" style="flex:1;padding:9px;border:1px solid ${DEED.line};border-radius:9px;background:#fff;color:${DEED.ink};cursor:pointer">취소</button><button id="csr-source-confirm" style="flex:1;padding:9px;border:none;border-radius:9px;background:${DEED.ink};color:${DEED.bg};font-weight:800;cursor:pointer">이 자료로 생성</button></div>`;
    document.body.appendChild(modal);
    return new Promise((resolve) => {
        let settled = false;
        const finish = (selection) => { if (settled) return; settled = true; modal.remove(); resolve(selection); };
        job.cancel=()=>finish(null);
        modal.querySelector('#csr-source-cancel').addEventListener('click', () => finish(null));
        modal.querySelector('#csr-source-confirm').addEventListener('click', async () => {
            if (`${getCharKey()}|${SillyTavern.getContext().chatId || ''}` !== identity) { finish(null); toastr.warning('대화가 바뀌었어요. 다시 선택해 주세요.'); return; }
            try {
                if ((await activeWeaveSource())?.book !== kit?.book) {
                    finish(null); toastr.warning('위브키트 적용 슬롯이 바뀌었어요. 다시 선택해 주세요.'); return;
                }
            } catch (error) { finish(null); toastr.error(`위브키트 자료 조회 실패: ${error.message}`); return; }
            const selected = [...modal.querySelectorAll('[data-source-idx]:checked')]
                .map((node) => choices[Number(node.dataset.sourceIdx)])
                .filter(Boolean).map(({ book, uid }) => ({ book, uid }));
            finish({ selected, sourceId: kit?.book || 'original' });
        });
    });
}
function bindHouseTab() {
    document.querySelectorAll('.csr-cat-chip').forEach((el) => el.addEventListener('click', () => {
        state.currentCategory = el.dataset.cat;
        renderBody();
    }));
    bindCollection('csr-generate-btn','house','house',async(active,job)=>{
        const hint=document.getElementById('csr-ref-input')?.value||'';
        const choice=await chooseInitialProfileSources(active,job);
        if(!choice||!active())return;
        const data=getCharData();
        data.profileLoreSelection=choice.selected;
        data.profileLoreSourceId=choice.sourceId;
        save();
        job.message='짐을 싣고 새 집으로 가는 중...';
        if(state.currentTab==='house')setInnerHTML('csr-deed-container',houseLoadingMarkup(job.message));
        const card=await generateHouse(hint,false,active,job);
        if(!card&&active())toastr.error('거주지 생성에 실패했어요.');
    });
    bindDeedButtons();
}
function bindDeedButtons() {
    bindCollection('csr-move-btn','house','house',async(active,job)=>{
        const hint=document.getElementById('csr-ref-input')?.value||'';
        job.message='새 거처로 이사 가는 중...';
        renderBody();
        const card=await generateHouse(hint,true,active);
        if(active()&&card)toastr.success('이사 완료!');
    });
    bindCollection('csr-lore-btn','export','house',async active=>{
        const text=await exportLorebook(active.signal);
        if(!active())return;
        if(!text)throw Error('줄글 변환에 실패했어요.');
        if(await copyToClipboard(text))toastr.success('줄글로 정리해서 복사했어요!');
    });
    bindCollection('csr-apply-world-labels-btn','labels','house',active=>applyWorldLabelsToSpaces(active));
    document.querySelectorAll('.csr-history-item').forEach((el) => el.addEventListener('click', () => {
        showHistoryPopup(parseInt(el.dataset.idx));
    }));
    document.querySelectorAll('.csr-history-del').forEach((el) => el.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(el.dataset.idx);
        getCharData().house.history.splice(idx, 1);
        save();
        setInnerHTML('csr-deed-container', renderDeed());
        bindDeedButtons();
        toastr.success('이력 삭제 완료');
    }));
}

function bindItemsTab() {
    document.querySelectorAll('.csr-space-chip').forEach((el) => el.addEventListener('click', () => {
        state.currentSpace = el.dataset.space;
        state.foodSubview = null;
        renderBody();
    }));
    bindTab2Body();
}
function bindTab2Body() {
    document.getElementById('csr-pantry-btn')?.addEventListener('click', () => openFoodSubview('pantry'));
    document.getElementById('csr-fridge-btn')?.addEventListener('click', () => openFoodSubview('fridge'));
    document.getElementById('csr-back-btn')?.addEventListener('click', () => { state.foodSubview = null; setInnerHTML('csr-tab2-body', renderTab2Body()); bindTab2Body(); });
    document.querySelectorAll('.csr-food-switch').forEach((btn) => btn.addEventListener('click', () => openFoodSubview(btn.dataset.sub)));
    document.querySelectorAll('.csr-secret-row').forEach((el) => el.addEventListener('click', () => showSecretItemPopup(parseInt(el.dataset.idx))));
    document.querySelectorAll('.csr-secret-del').forEach((el) => el.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(el.dataset.idx);
        getCharData().secretCollection.list.splice(idx, 1);
        save();
        setInnerHTML('csr-tab2-body', renderTab2Body());
        bindTab2Body();
        refreshHeaderInjectBadge();
        toastr.success('삭제했어요');
    }));

    document.querySelectorAll('.csr-food-row').forEach((el) => el.addEventListener('click', () => {
        const idx = parseInt(el.dataset.idx);
        const action = el.dataset.action;
        if (action === 'unlock') {
            if (unlockFoodItem(state.foodSubview, idx)) {
                setInnerHTML('csr-tab2-body', renderTab2Body());
                bindTab2Body();
                refreshHeaderPoints();
            }
        } else if (action === 'open') {
            showItemModal('food', state.foodSubview, idx);
        }
    }));

    const subtype=state.foodSubview;
    bindCollection('csr-food-reroll-btn','food:'+subtype,'items',active=>generateFoodList(subtype,!!getCharData()[subtype],active));
    document.getElementById('csr-food-bundle-inject-btn')?.addEventListener('click', () => {
        const nowOn = toggleFoodBundleInjection(state.foodSubview);
        toastr.success(nowOn ? '목록 주입을 시작했어요 (다음 턴부터 반영)' : '목록 주입을 해제했어요');
        setInnerHTML('csr-tab2-body', renderTab2Body());
        bindTab2Body();
        refreshHeaderInjectBadge();
    });

    const space=state.currentSpace;
    for(const [id,reroll] of [['csr-load-space-btn',false],['csr-room-reroll-btn',true]]){
        bindCollection(id,'space:'+space,'items',active=>generateItemPool(space,reroll,active));
    }
    document.querySelectorAll('.csr-item-slot').forEach((el) => el.addEventListener('click', async () => {
        const idx = parseInt(el.dataset.idx);
        if (el.dataset.action === 'unlock') {
            if (unlockItem(state.currentSpace, idx)) {
                setInnerHTML('csr-item-grid', renderItemGrid(state.currentSpace));
                bindTab2Body();
                refreshHeaderPoints();
            }
        } else {
            showItemModal('room', state.currentSpace, idx);
        }
    }));
}
async function openFoodSubview(subtype) {
    state.foodSubview = subtype;
    setInnerHTML('csr-tab2-body', renderTab2Body());
    bindTab2Body();
    if(!getCharData()[subtype]&&!collectionJobs.has(collectionKey('food:'+subtype))){
        document.getElementById('csr-food-reroll-btn')?.click();
    }
}

// ─── 드래그 / 리사이즈 (챗씨부인 방식 재사용) ───
function makeDraggable(panel, handle) {
    const controller=new AbortController();
    const signal=controller.signal;
    let drag = false, sx, sy, sl, st;
    const go = (cx, cy) => { drag = true; sx = cx; sy = cy; const r = panel.getBoundingClientRect(); sl = r.left; st = r.top; panel.style.right = 'auto'; document.body.style.userSelect = 'none'; };
    const mv = (cx, cy) => { if (!drag) return; const vw = window.innerWidth, vh = window.innerHeight; panel.style.left = Math.max(0, Math.min(vw - panel.offsetWidth, sl + cx - sx)) + 'px'; panel.style.top = Math.max(0, Math.min(vh - 60, st + cy - sy)) + 'px'; };
    const up = () => { drag = false; document.body.style.userSelect = ''; };
    handle.addEventListener('mousedown', (e) => { if (e.target.closest('button')) return; go(e.clientX, e.clientY); });
    document.addEventListener('mousemove', (e) => mv(e.clientX, e.clientY),{signal});
    document.addEventListener('mouseup', up,{signal});
    handle.addEventListener('touchstart', (e) => { if (e.target.closest('button')) return; const t = e.touches[0]; go(t.clientX, t.clientY); e.preventDefault(); }, { passive: false, signal });
    document.addEventListener('touchmove', (e) => { if (!drag) return; mv(e.touches[0].clientX, e.touches[0].clientY); e.preventDefault(); }, { passive: false, signal });
    document.addEventListener('touchend', up,{signal});
    return ()=>{controller.abort();up();};
}

// 숨은 기능: 상단 집 아이콘을 4초 안에 5번 누르고 PIN 1111을 입력한다.
function showHouseEasterEgg() {
    if (document.getElementById('csr-house-easter-egg')) return;
    const width = Math.min(300, window.innerWidth * 0.9);
    const modal = document.createElement('div');
    modal.id = 'csr-house-easter-egg';
    modal.style.cssText = `position:fixed;top:${Math.max(10, window.innerHeight * 0.2)}px;left:${Math.max(10, (window.innerWidth - width) / 2)}px;width:${width}px;box-sizing:border-box;background:${DEED.bgCard};border-radius:16px;padding:18px;z-index:10905;box-shadow:0 8px 40px rgba(0,0,0,.4);font-family:system-ui;color:${DEED.ink}`;
    const close = () => modal.remove();
    let redeemed = false;
    const renderStep = (amountStep = false) => {
        modal.innerHTML = `<div style="font-size:14px;font-weight:800;margin-bottom:10px">${amountStep ? '추가할 포인트' : '비밀번호'}</div>
            <input id="csr-easter-input" type="${amountStep ? 'text' : 'password'}" inputmode="numeric" autocomplete="off" placeholder="${amountStep ? '포인트 입력' : '비밀번호 입력'}" style="box-sizing:border-box;width:100%;padding:9px;border:1px solid ${DEED.line};border-radius:9px;font-size:13px;color:${DEED.ink}">
            <div style="display:flex;gap:8px;margin-top:12px"><button id="csr-easter-cancel" style="flex:1;padding:9px;border:1px solid ${DEED.line};border-radius:9px;background:#fff;color:${DEED.ink};cursor:pointer">취소</button><button id="csr-easter-submit" style="flex:1;padding:9px;border:none;border-radius:9px;background:${DEED.ink};color:${DEED.bg};font-weight:800;cursor:pointer">확인</button></div>`;
        const input = modal.querySelector('#csr-easter-input');
        const submit = () => {
            if (!amountStep) {
                if (input.value !== '1111') { input.value = ''; toastr.warning('비밀번호가 맞지 않아요.'); return; }
                renderStep(true);
                return;
            }
            if (redeemed) return;
            const amount = addEasterEggPoints(input.value);
            if (!amount) { toastr.warning('추가할 포인트를 양의 정수로 입력해 주세요.'); return; }
            redeemed = true;
            close();
            refreshHeaderPoints();
            if (state.isPanelOpen && state.currentTab === 'settings') renderBody();
            toastr.success(`포인트 +${amount}P`);
        };
        modal.querySelector('#csr-easter-cancel').addEventListener('click', close);
        modal.querySelector('#csr-easter-submit').addEventListener('click', submit);
        input.addEventListener('keydown', (event) => { if (event.key === 'Enter') submit(); });
        input.focus();
    };
    document.body.appendChild(modal);
    renderStep();
}
function bindHouseEasterEgg() {
    const icon = document.getElementById('csr-house-icon');
    let taps = [];
    icon?.addEventListener('click', () => {
        if (document.getElementById('csr-house-easter-egg')) return;
        const now = Date.now();
        taps = taps.filter((time) => now - time <= 4000);
        taps.push(now);
        if (taps.length >= 5) { taps = []; showHouseEasterEgg(); }
    });
}

// ─── 패널 ───────────────────────────────────
function injectCSS() {
    if (document.getElementById('csr-styles')) return;
    const s = document.createElement('style');
    s.id = 'csr-styles';
    s.textContent = `@keyframes csr-box-shake{0%,100%{transform:rotate(0deg)}15%{transform:rotate(-8deg)}30%{transform:rotate(8deg)}45%{transform:rotate(-8deg)}60%{transform:rotate(8deg)}75%{transform:rotate(-4deg)}90%{transform:rotate(4deg)}}
@keyframes csr-truck-drive{0%,8%{left:-130px}88%,100%{left:100%}}
.csr-house-loading{background:${DEED.bgCard};border:1px solid ${DEED.line};border-radius:14px;padding:18px 16px 20px;text-align:center;overflow:hidden}
.csr-road-scene{height:78px;position:relative;overflow:hidden;max-width:290px;margin:0 auto 10px}
.csr-moving-truck{position:absolute;left:-130px;bottom:6px;width:128px;height:70px;animation:csr-truck-drive 3.6s linear infinite}
.csr-moving-road{position:absolute;left:0;right:0;bottom:12px;border-bottom:3px solid ${DEED.ink}}
.csr-moving-road::after{content:'';display:block;border-bottom:2px dashed ${DEED.line};position:absolute;left:0;right:0;top:8px}
.csr-house-loading-label{color:${DEED.ink};font-size:12px;font-weight:800}
@media (prefers-reduced-motion: reduce){.csr-moving-truck{left:50%;transform:translateX(-50%);animation:none}}`;
    document.head.appendChild(s);
}

function createFloatingPanel() {
    return `<div id="csr-float" style="position:fixed;top:60px;right:20px;width:min(420px,95vw);height:80vh;background:${DEED.bg};border:2px solid ${DEED.ink};border-radius:6px;box-shadow:0 4px 30px rgba(0,0,0,.4);z-index:9997;display:flex;flex-direction:column;resize:both;overflow:hidden;min-width:300px;min-height:360px;font-family:system-ui,sans-serif">
        ${!welcomeClaimed()?'<div class="csr-welcome-row"><button id="csr-welcome-gift" title="한 번 받는 선물 · 5,000P" aria-label="한 번 받는 선물 5,000포인트">🎁</button></div>':''}
        <div id="csr-drag-handle" style="background:${DEED.ink};padding:10px 12px;display:flex;align-items:center;gap:10px;cursor:move;flex-shrink:0;user-select:none">
            <button id="csr-house-icon" type="button" aria-label="집" style="border:none;background:none;padding:0;font-size:16px;line-height:1;color:inherit;cursor:pointer">🏠</button>
            <div style="flex:1;font-weight:800;color:${DEED.bg};font-size:13px">그남의 집</div>
            <button id="csr-header-inject-btn" style="font-weight:700;font-size:11px;color:${DEED.bg};background:rgba(255,255,255,.1);border:none;border-radius:8px;padding:3px 9px;cursor:pointer">📡 0</button>
            <button id="csr-header-roulette-btn" title="포인트 룰렛" style="font-weight:700;font-size:12px;color:${DEED.bg};background:rgba(255,255,255,.1);border:none;border-radius:8px;padding:3px 7px;cursor:pointer">🎰</button>
            <button id="csr-header-pts" title="오늘의 포인트 내역" style="font-family:Georgia,serif;font-weight:700;font-size:12px;color:${DEED.gold};background:rgba(255,255,255,.1);border:none;border-radius:8px;padding:3px 9px;cursor:pointer">${getTotalPoints()} P</button>
            <button id="csr-close" style="background:none;border:1px solid ${DEED.bg}55;border-radius:4px;color:${DEED.bg};cursor:pointer;font-size:12px;padding:2px 7px">✕</button>
        </div>
        <div id="csr-tabs" style="display:flex;border-bottom:1px solid ${DEED.line};flex-shrink:0">
            <button class="csr-tab-btn" data-tab="house" style="flex:1;background:none;border:none;border-bottom:2px solid ${DEED.ink};padding:9px 0;cursor:pointer;color:${DEED.ink};font-size:12px;font-weight:800">🏠 거주지</button>
            <button class="csr-tab-btn" data-tab="items" style="flex:1;background:none;border:none;border-bottom:2px solid transparent;padding:9px 0;cursor:pointer;color:${DEED.ink};opacity:.5;font-size:12px;font-weight:800">🧳 소지품</button>
            <button class="csr-tab-btn" data-tab="shop" style="flex:1;background:none;border:none;border-bottom:2px solid transparent;padding:9px 0;cursor:pointer;color:${DEED.ink};opacity:.5;font-size:12px;font-weight:800">🛍️ 선물상점</button>
            <button class="csr-tab-btn" data-tab="discovery" style="flex:1;background:none;border:none;border-bottom:2px solid transparent;padding:9px 0;cursor:pointer;color:${DEED.ink};opacity:.5;font-size:12px;font-weight:800">🎁 발견함</button>
            <button class="csr-tab-btn" data-tab="settings" style="flex:1;background:none;border:none;border-bottom:2px solid transparent;padding:9px 0;cursor:pointer;color:${DEED.ink};opacity:.5;font-size:12px;font-weight:800">⚙️ 설정</button>
        </div>
        <div id="csr-content" style="flex:1;overflow-y:auto"></div>
    </div>`;
}

let _headerPointsInterval = null;
let disposePanelDrag=null;
function openFloat() {
    if (document.getElementById('csr-float')) return;
    injectCSS();
    document.body.insertAdjacentHTML('beforeend', createFloatingPanel());
    const panel = document.getElementById('csr-float');
    disposePanelDrag=makeDraggable(panel, document.getElementById('csr-drag-handle'));
    bindHouseEasterEgg();
    document.getElementById('csr-close')?.addEventListener('click', closeFloat);
    document.getElementById('csr-header-inject-btn')?.addEventListener('click', showInjectionSummaryPanel);
    document.getElementById('csr-header-roulette-btn')?.addEventListener('click', showRoulettePopup);
    document.getElementById('csr-header-pts')?.addEventListener('click', showPointHistoryPopup);
    function syncTabAppearance() {
        panel.querySelectorAll('.csr-tab-btn').forEach((b) => {
            const active = b.dataset.tab === state.currentTab;
            b.style.borderBottom = active ? `2px solid ${DEED.ink}` : '2px solid transparent';
            b.style.opacity = active ? '1' : '.5';
            if (active) b.setAttribute('aria-current', 'page');
            else b.removeAttribute('aria-current');
        });
        panel.dataset.activeTab = state.currentTab;
        panel.style.background = state.currentTab === 'shop' ? 'var(--csr-shop-paper)' :
            state.currentTab === 'items' ? CUTE.bg : DEED.bg;
        panel.querySelector('#csr-tabs').style.background = panel.style.background;
    }
    document.getElementById('csr-welcome-gift')?.addEventListener('click',claimWelcome);
    syncTabAppearance();
    panel.querySelectorAll('.csr-tab-btn').forEach((btn) => btn.addEventListener('click', () => {
        state.currentTab = btn.dataset.tab;
        syncTabAppearance();
        renderBody();
    }));
    state.isPanelOpen = true;
    renderBody();
    // 패널이 켜져있는 동안 주기적으로 헤더 포인트 갱신 (시간기반 자동충전 등 다른 액션 없이도
    // 항상 실제 값과 일치하게 — 안전장치)
    if (_headerPointsInterval) clearInterval(_headerPointsInterval);
    _headerPointsInterval = setInterval(refreshHeaderPoints, 5000);
}
function closeFloat() {
    disposePanelDrag?.();disposePanelDrag=null;
    document.getElementById('csr-float')?.remove();
    document.getElementById('csr-point-history-popup')?.remove();
    document.getElementById('csr-house-easter-egg')?.remove();
    state.isPanelOpen = false;
    if (_headerPointsInterval) { clearInterval(_headerPointsInterval); _headerPointsInterval = null; }
}
function toggleFloat() { document.getElementById('csr-float') ? closeFloat() : openFloat(); }

// ─── 설정 탭 (메인 패널 안의 ⚙️ 설정 탭) ───────
function renderSettingsTabInner() {
    const ctx = SillyTavern.getContext();
    const s = getSettings();
    const own = s.points;
    const profiles = ctx.extensionSettings?.['connectionManager']?.profiles || [];
    const saved = s.selectedProfileName || '';
    const profileOpts = profiles.map((p) => `<option value="${esc(p.name)}" ${p.name === saved ? 'selected' : ''}>${esc(p.name)}</option>`).join('');

    return `<div style="display:flex;flex-direction:column;gap:12px">
        <label class="csr-theme-setting">확장 디자인<select id="csr-theme-choice"><option value="original" ${s.appearance!=='st'?'selected':''}>기존 디자인</option><option value="st" ${s.appearance==='st'?'selected':''}>실리테마 · 상단 제목 바 고정</option></select></label>
        <div>
            <div style="font-size:11px;font-weight:800;color:${DEED.ink};margin-bottom:4px">연결 프로필 (선택 안 하면 현재 연결 + 로어북/챗 자동 포함)</div>
            <select id="csr-api-profile" style="width:100%;border:1px solid ${DEED.line};background:#fff;border-radius:10px;padding:8px 10px;font-size:12px;color:${DEED.ink};box-sizing:border-box">
                <option value="">현재 연결 그대로 (로어북/챗 자동 포함)</option>
                ${profileOpts}
            </select>
        </div>
        <div>
            <div style="font-size:11px;font-weight:800;color:${DEED.ink};margin-bottom:4px">Max Tokens</div>
            <input id="csr-max-tokens" type="number" min="500" max="16000" step="500" value="${s.maxTokens || 4000}" style="width:100%;border:1px solid ${DEED.line};background:#fff;border-radius:10px;padding:8px 10px;font-size:12px;color:${DEED.ink};box-sizing:border-box">
        </div>
        <div>
            <div style="font-size:11px;font-weight:800;color:${DEED.ink};margin-bottom:4px">불러올 최근 채팅 개수 (연결 프로필 지정 시에만 적용)</div>
            <input id="csr-chat-count" type="number" min="5" max="200" step="5" value="${s.chatHistoryCount || 30}" style="width:100%;border:1px solid ${DEED.line};background:#fff;border-radius:10px;padding:8px 10px;font-size:12px;color:${DEED.ink};box-sizing:border-box">
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;background:#fff;border:1px solid ${DEED.line};border-radius:10px;padding:10px 12px">
            <div>
                <div style="font-size:12px;font-weight:800;color:${DEED.ink}">🎁 발견 기능</div>
                <div style="font-size:10px;color:${DEED.ink};opacity:.6;margin-top:2px">롤플 중 아주 드물게 숨겨진 아이템 발견 — 매턴 짧은 AI 호출이 추가로 나가요</div>
            </div>
            <button id="csr-discovery-toggle" style="border:none;border-radius:999px;padding:6px 12px;font-weight:800;font-size:11px;cursor:pointer;background:${s.discoveryEnabled ? CUTE.yellow : '#eee'};color:${DEED.ink};flex-shrink:0">${s.discoveryEnabled ? 'ON' : 'OFF'}</button>
        </div>
        <div>
            <div style="font-size:11px;font-weight:800;color:${DEED.ink};margin-bottom:4px;display:flex;align-items:center;gap:6px">출력 언어 / Output Language<span id="csr-discovery-test-btn" style="width:12px;height:12px;border-radius:50%;background:${DEED.bg};box-shadow:0 0 0 1px rgba(0,0,0,.12),inset 0 1px 2px rgba(0,0,0,.08);cursor:pointer;flex-shrink:0"></span></div>
            <select id="csr-lang" style="width:100%;border:1px solid ${DEED.line};background:#fff;border-radius:10px;padding:8px 10px;font-size:12px;color:${DEED.ink};box-sizing:border-box">
                <option value="ko" ${s.outputLanguage === 'ko' ? 'selected' : ''}>한국어</option>
                <option value="en" ${s.outputLanguage === 'en' ? 'selected' : ''}>English</option>
            </select>
        </div>
        <div style="border-top:1px solid ${DEED.line};padding-top:10px">
            <div style="font-size:12px;color:${DEED.ink}">보유 포인트: <b>${own}P</b></div>
            <div style="font-size:10px;color:${DEED.ink};opacity:.7;margin-top:3px">⏰ 1시간마다 자동으로 10P씩 적립됩니다 (앱을 꺼두었어도 다음 접속 시 경과 시간만큼 한꺼번에 적립).</div>
        </div>
        <div style="border-top:1px solid ${DEED.line};padding-top:10px;display:flex;flex-direction:column;gap:6px">
            <button id="csr-backup-btn" style="width:100%;padding:9px;border:1px solid ${DEED.line};border-radius:12px;background:#fff;color:${DEED.ink};font-weight:800;font-size:12px;cursor:pointer">💾 백업 만들기</button>
            ${renderBackupList()}
            <button id="csr-inherit-btn" class="menu_button">📂 기록 불러오기</button>
            <button id="csr-reset-btn" style="width:100%;padding:9px;border:1px solid ${DEED.line};border-radius:12px;background:#fff;color:${DEED.ink};font-weight:800;font-size:12px;cursor:pointer">🗑 이 채팅방 데이터 초기화 (포인트 보존)</button>
            <button id="csr-full-wipe-btn" style="width:100%;padding:9px;border:1px solid ${DEED.stamp};border-radius:12px;background:#fff;color:${DEED.stamp};font-weight:800;font-size:11px;cursor:pointer">⚠️ 완전 삭제 (포인트 포함 — 확장 제거 전용)</button>
            <button id="csr-clean-btn" class="menu_button">🧹 불필요한 빈 데이터 정리</button>
        </div>
    </div>`;
}
function bindSettingsTabInner() {
    document.getElementById('csr-theme-choice')?.addEventListener('change', e => {
        getSettings().appearance = e.target.value;
        save();
        document.body.classList.toggle('csr-st-theme', e.target.value === 'st');
    });
    document.getElementById('csr-api-profile')?.addEventListener('change', (e) => {
        const s = getSettings(); s.selectedProfileName = e.target.value || null; save();
        toastr.success(e.target.value ? `"${e.target.value}" 프로필 선택됨` : '현재 연결 사용');
    });
    document.getElementById('csr-max-tokens')?.addEventListener('change', (e) => {
        const s = getSettings(); s.maxTokens = parseInt(e.target.value) || 4000; save();
    });
    document.getElementById('csr-chat-count')?.addEventListener('change', (e) => {
        const s = getSettings(); s.chatHistoryCount = parseInt(e.target.value) || 30; save();
    });
    document.getElementById('csr-discovery-toggle')?.addEventListener('click', () => {
        const s = getSettings(); s.discoveryEnabled = !s.discoveryEnabled; save();
        toastr.success(s.discoveryEnabled ? '발견 기능 켜짐' : '발견 기능 꺼짐');
        renderBody();
    });
    bindCollection('csr-discovery-test-btn','discovery-test','settings',active=>checkForHiddenItemDiscovery(true,active));
    document.getElementById('csr-lang')?.addEventListener('change', (e) => {
        const s = getSettings(); s.outputLanguage = e.target.value; save();
        toastr.success(e.target.value === 'en' ? 'Output language set to English' : '출력 언어가 한국어로 설정됐어요');
    });
    bindBackupList();
    document.getElementById('csr-backup-btn').onclick=downloadBackup;
    document.getElementById('csr-inherit-btn').onclick=showInheritance;
    document.getElementById('csr-clean-btn').onclick=()=>{
        toastr.success('빈 데이터 '+cleanUnusedData()+'개를 정리했어요.');renderBody();
    };
    document.getElementById('csr-reset-btn').onclick=async()=>{
        const key=currentRoomKey(),before=getCharData();
        if(!key){toastr.warning('채팅방을 먼저 열어 주세요.');return;}
        const {Popup,POPUP_RESULT}=SillyTavern.getContext();
        if(await Popup.show.confirm('이 채팅방 데이터 초기화','이 방의 집·소지품·발견·선물과 분석 정보를 모두 지울까요? 포인트는 보존돼요.')!==POPUP_RESULT.AFFIRMATIVE)return;
        if(currentRoomKey()!==key||getCharData()!==before)return;
        resetCurrentRoom();renderBody();toastr.success('이 채팅방 초기화 완료');
    };
    document.getElementById('csr-full-wipe-btn')?.addEventListener('click', async () => {
        const { Popup, POPUP_RESULT } = SillyTavern.getContext();
        const ok = await Popup.show.confirm('완전 삭제', '내부 백업과 포인트를 포함한 그남의 집의 모든 데이터를 완전히 삭제합니다. 확장을 제거하기 전에만 사용하세요. 되돌릴 수 없습니다. 정말 진행할까요?');
        if (ok === POPUP_RESULT.AFFIRMATIVE) {
            delete SillyTavern.getContext().extensionSettings[BACKUP_STORE];
            SillyTavern.getContext().extensionSettings[MODULE_NAME] = structuredClone(defaultSettings);
            save();
            toastr.success('완전 삭제 완료');
            renderBody();
        }
    });
}

// ─── 초기화 ─────────────────────────────────
export async function onActivate() {
    console.log(`[${MODULE_NAME}] 활성화`);
    checkRefill();
    if (!minigameRewardListenerRegistered) {
        window.addEventListener('message', handleMinigameReward);
        minigameRewardListenerRegistered = true;
    }
    // 발견 기능은 서버 재시작/페이지 새로고침마다 항상 OFF로 리셋 — 매턴 추가 AI 호출이 나가는
    // 기능이라 켜놓은 걸 깜빡하고 다니면 느려지는 걸 방지. 켜고 싶으면 그 세션에서 다시 켜야 함.
    {
        const s = getSettings();
        if (s.discoveryEnabled) { s.discoveryEnabled = false; save(); }
    }

    if (!document.getElementById('csr-wand-btn')) {
        const html = `<div id="csr-wand-btn" title="그남의 집" class="list-group-item flex-container flexGap5 interactable" role="button" tabindex="0">
            <span class="extensionsMenuExtensionButton" aria-hidden="true">🏠</span><span>그남의 집</span>
        </div>`;
        const toolbar = document.getElementById('extensionsMenu') ?? document.getElementById('top-bar');
        toolbar?.insertAdjacentHTML('beforeend', html);
        document.getElementById('csr-wand-btn')?.addEventListener('click', toggleFloat);
    }
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.isPanelOpen) closeFloat(); });
    console.log(`[${MODULE_NAME}] 초기화 완료`);
}

jQuery(async () => {
    const context = SillyTavern.getContext();
    context.eventSource.on(event_types.APP_READY, async () => { await onActivate(); });
    context.eventSource.on(event_types.CHAT_CHANGED, () => {
        document.getElementById('csr-shop-dialog')?.remove();
        document.getElementById('csr-inject-summary')?.remove();
        if (state.isPanelOpen) renderBody();
    });
    context.eventSource.on(event_types.MESSAGE_RECEIVED, () => { checkForHiddenItemDiscovery(); });
});
