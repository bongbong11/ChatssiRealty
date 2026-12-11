import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
    .replace(/^import [^\n]+\n/m, '')
    .replace(/^import \{[\s\S]*?\} from '\.\/prompts\.js';\s*/m, '')
    .replace(/^import \{[^\n]+\} from '\.\/generation\.js';\s*/m, '')
    .replace(/^import .* from '\.\/shop(?:-prompts)?\.js';$/gm, '')
    .replace('export async function onActivate()', 'async function onActivate()')
    .replace(/jQuery\(async \(\) => \{[\s\S]*$/, '');
const char = { avatar: 'hero.png', name: 'Hero', description: '원본 설명', personality: '원본 성격', scenario: '원본 상황' };
const settings = { weaveKit: { enabled: false }, chatssi_realestate: {
    points: 100, lifetimePoints: 100, lastRefillAt: Date.now(), perChar: {},
} };
const context = {
    extensionSettings: settings, characters: [char], characterId: 0, chatId: 'chat-a',
    chat: [], name1: 'User', powerUserSettings: { persona_description: '페르소나 설명' },
    getWorldInfoPrompt: async () => ({ worldInfoString: '일반 로어북' }), saveSettingsDebounced() {},
};
const sandbox = { window: {}, SillyTavern: { getContext: () => context }, structuredClone, console, Date, Math, Map, Set };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
const run = (code) => vm.runInContext(code, sandbox);

let profile = await run('readProfileSource()');
assert.match(profile.sheet, /원본 설명/);
assert.equal(profile.kit, null);
assert.match(await run('buildManualContext()'), /원본 설명/);
run("getCharData().characterProfileSummary = '출처가 없는 옛 요약'; getCharData().profileSummaryVersion = 2");
sandbox.profile = profile;
assert.equal(run('getCachedProfileSummary(profile)'), '출처가 없는 옛 요약');
context.powerUserSettings.persona_description = '바뀐 페르소나';
const personaChanged = await run('readProfileSource()');
sandbox.personaChanged = personaChanged;
assert.equal(run('getCachedProfileSummary(personaChanged)'), '');
context.powerUserSettings.persona_description = '페르소나 설명';

settings.weaveKit.enabled = true;
let currentSheet = 'DESCRIPTION:\n위브 슬롯 설명\n\nPOST-HISTORY INSTRUCTIONS:\n위브 지침';
let currentEntries = { 0: { comment: '성격', content: '위브 성격', disable: false },
    1: { comment: '킨크', content: '비활성 항목', disable: true },
    2: { comment: 'NPC', content: '위브 NPC', disable: false } };
sandbox.weaveKitReaderSource = async () => ({ sheet: currentSheet, entries: currentEntries, book: '위브키트/slot-a', books: [] });
profile = await run('readProfileSource()');
assert.match(profile.sheet, /위브 슬롯 설명/);
assert.doesNotMatch(profile.sheet, /원본 설명/);
assert.match(profile.outletText, /위브 성격/);
assert.match(profile.outletText, /위브 NPC/);
assert.doesNotMatch(profile.outletText, /비활성 항목/);
const contextText = await run('buildManualContext()');
assert.match(contextText, /위브 지침/);
assert.match(contextText, /페르소나 설명/);
assert.match(contextText, /일반 로어북/);
assert.doesNotMatch(contextText, /원본 설명/);

sandbox.profile = profile;
run("getCharData().characterProfileSummary = '슬롯 A 요약'; getCharData().profileSummaryVersion = 2");
run(`getCharData().profileSourceFingerprint = '${profile.fingerprint}'`);
assert.equal(run('getCachedProfileSummary(profile)'), '슬롯 A 요약');
currentSheet = 'DESCRIPTION:\n수정된 슬롯 설명';
assert.equal(run('getCachedProfileSummary(profile)'), '슬롯 A 요약');
let changed = await run('readProfileSource()');
sandbox.changed = changed;
assert.equal(run('getCachedProfileSummary(changed)'), '');
currentEntries[0].content = '수정된 성격';
changed = await run('readProfileSource()');
sandbox.changed = changed;
assert.equal(run('getCachedProfileSummary(changed)'), '');
const enabledFingerprint = changed.fingerprint;
currentEntries[0].disable = true;
changed = await run('readProfileSource()');
assert.notEqual(changed.fingerprint, enabledFingerprint);
context.powerUserSettings.persona_description = '다른 페르소나';
assert.notEqual((await run('readProfileSource()')).fingerprint, changed.fingerprint);
settings.weaveKit.enabled = false;
changed = await run('readProfileSource()');
sandbox.changed = changed;
assert.match(changed.sheet, /원본 설명/);
assert.equal(run('getCachedProfileSummary(changed)'), '');

// A selected, non-triggered character lore entry is read without changing normal WI activation.
let loreContent = '로어북에 옮겨 둔 인물 설정';
sandbox.worldMock = { loadWorldInfo: async () => ({ entries: {
    7: { comment: '인물 설정', content: loreContent, disable: false },
    8: { comment: '숨긴 설정', content: '읽으면 안 됨', disable: true },
} }) };
run('loadWorldInfoModule = async () => worldMock');
run("getCharData().profileLoreSourceId = 'original'; getCharData().profileLoreSelection = [{book:'인물 로어',uid:'7'},{book:'인물 로어',uid:'8'}]");
profile = await run('readProfileSource()');
assert.equal(profile.lore.length, 1);
assert.match(await run('buildManualContext()'), /로어북에 옮겨 둔 인물 설정/);
const beforeEdit = profile.fingerprint;
loreContent = '수정된 인물 설정';
profile = await run('readProfileSource()');
assert.notEqual(profile.fingerprint, beforeEdit);
sandbox.profile = profile;
assert.equal(run('getCachedProfileSummary(profile)'), '');

// A slot intentionally left blank must never be filled from the original card.
settings.weaveKit.enabled = true;
currentSheet = '';
currentEntries = {};
profile = await run('readProfileSource()');
assert.equal(profile.sheet, '');
assert.equal(profile.lore.length, 0, 'Another source mode must not reuse the old lore selection');
assert.doesNotMatch(await run('buildManualContext()'), /원본 설명/);

// The Connection Manager route receives the selected slot, not the original card.
currentSheet = 'DESCRIPTION:\n연결 프로필용 슬롯';
settings.chatssi_realestate.selectedProfileName = 'test';
settings.connectionManager = { profiles: [{ id: 'p1', name: 'test' }] };
let sent = '';
context.ConnectionManagerRequestService = { sendRequest: async (_id, messages) => {
    sent = messages[0].content; return '{"ok":true}';
} };
await run("callAI('집 생성 프롬프트')");
assert.match(sent, /연결 프로필용 슬롯/);
assert.doesNotMatch(sent, /원본 설명/);

// The default SillyTavern route keeps its original prompt and native context path.
settings.chatssi_realestate.selectedProfileName = null;
let quietOptions;
context.generateQuietPrompt = async (options) => { quietOptions = options; return '{"ok":true}'; };
settings.weaveKit.enabled = false;
await run("callAI('첫 집 생성 프롬프트')");
assert.match(quietOptions.quietPrompt, /수정된 인물 설정/);
settings.weaveKit.enabled = true;
await run("callAI('기존 생성 프롬프트')");
assert.equal(quietOptions.quietPrompt, '기존 생성 프롬프트');
assert.equal(quietOptions.skipWIAN, false);

// A reader error is not treated as an inactive Weave Kit session.
sandbox.weaveKitReaderSource = async () => { throw new Error('위브 자료 읽기 실패'); };
await assert.rejects(run('readProfileSource()'), /위브 자료 읽기 실패/);
sandbox.weaveKitReaderSource = async () => ({ sheet: currentSheet, entries: currentEntries, book: '위브키트/slot-a', books: [] });

// The global lorebook list is an array. It must appear even with Weave Kit OFF
// and no character-linked book (the user's common setup).
char.data = { extensions: {} };
const loadedBooks = [];
sandbox.worldMock = { world_info: { charLore: [] }, selected_world_info: ['전역 인물 로어'], METADATA_KEY: 'world',
    loadWorldInfo: async (name) => {
        assert.notEqual(name, '위브키트/slot-a', 'The virtual Weave book is not a real file');
        loadedBooks.push(name);
        return { entries: {
            7: { comment: '인물 설정', content: '설정 본문', disable: false },
            8: { comment: '비활성', content: '숨김', disable: true },
        } };
    } };
run('loadWorldInfoModule = async () => worldMock');
let pickerModal;
let pickerHandlers;
sandbox.document = { body: { appendChild(node) { pickerModal = node; } }, createElement() {
    pickerHandlers = {};
    return { style: {}, innerHTML: '', remove() {},
        querySelector(selector) { return { addEventListener(_type, fn) { pickerHandlers[selector] = fn; } }; },
        querySelectorAll() { return [{ dataset: { sourceIdx: '0' } }]; } };
} };
const openPicker = async () => {
    const pending = run('chooseInitialProfileSources()');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(pickerModal);
    pickerHandlers['#csr-source-confirm']();
    return pending;
};
settings.weaveKit.enabled = false;
let picked = await openPicker();
assert.equal(picked.sourceId, 'original');
assert.equal(picked.selected[0].uid, '7');
assert.equal(picked.selected[0].book, '전역 인물 로어');
assert.match(pickerModal.innerHTML, /현재 캐릭터 카드/);
assert.match(pickerModal.innerHTML, /전역 인물 로어/);
settings.weaveKit.enabled = true;
sandbox.weaveKitReaderSource = async () => ({ sheet: currentSheet, entries: currentEntries,
    book: '위브키트/slot-a', books: ['인물 로어', '위브키트/slot-a'] });
picked = await openPicker();
assert.equal(picked.sourceId, '위브키트/slot-a');
assert.match(pickerModal.innerHTML, /위브키트 현재 슬롯/);
assert.equal(loadedBooks.filter((name) => name === '전역 인물 로어').length, 2);
assert.ok(loadedBooks.includes('인물 로어'));

// An in-flight request from an old slot cannot write a house or summary.
run("classifyWorld = async () => { weaveKitReaderSource = async () => ({sheet:'다른 슬롯',entries:{},book:'위브키트/slot-b',books:[]}); return {category:'REALISTIC'}; }");
assert.equal(await run("generateHouse('', false)"), null);
assert.equal(run('getCharData().house.current'), null);

console.log('Weave Kit source and cache tests passed');

context.chatId='original-room';
run("Object.assign(getCharData(),{house:{current:{name:'legacy'},history:['old']},spaces:{desk:{}},shopRooms:{'chat:original-room':{items:[1]},'chat:other-room':{items:[2]}}})");
run('resetCurrentRoom(true)');
assert.equal(run('getCharData().house.current'),null);
assert.ok(run('getCharData().spaces.desk'));
assert.equal(run("getCharData().shopRooms['chat:original-room'].items[0]"),1);
run('resetCurrentRoom(false)');
assert.equal(run('getCharData().spaces.desk'),undefined);
assert.equal(run('getCharData().shopRooms'),undefined);
context.chatId='other-room';
assert.equal(run('getCharData().house.current'),null);
assert.equal(run("getCharData().shopRooms"),undefined);

// Each room owns its data. Inheritance remaps shop keys and copies all records.
context.chatId='source-room';
run("Object.assign(getCharData(),{house:{current:{name:'source house'},history:[]},spaces:{desk:{items:[{name:'pen'}]}},generationHistory:[{name:'old item'}],shopRooms:{'chat:source-room':{profile:{world:'fantasy'},items:[{name:'gift',injected:true}],pending:{name:'pending'}}}})");
context.chatId='new-room';
assert.equal(run('getCharData().house.current'),null);
run("inheritRoom('chat:source-room')");
assert.equal(run('getCharData().house.current.name'),'source house');
assert.equal(run("getCharData().shopRooms['chat:new-room'].items[0].name"),'gift');
run("getCharData().shopRooms['chat:new-room'].items[0].name='copied'");
context.chatId='source-room';
assert.equal(run("getCharData().shopRooms['chat:source-room'].items[0].name"),'gift');
const pointsBeforeReset=run('getSettings().points');
context.chatId='new-room';
run('resetCurrentRoom()');
assert.equal(run('getSettings().points'),pointsBeforeReset);
assert.equal(run('getCharData().characterProfileSummary'),undefined);
context.chatId='source-room';
assert.equal(run("getCharData().shopRooms['chat:source-room'].items[0].name"),'gift');
run('getCharData().spaceLabels={};getCharData().shopRooms.empty={items:[]};cleanUnusedData()');
assert.equal(run('getCharData().spaceLabels'),undefined);
assert.ok(run('getCharData().shopRooms.empty'));
sandbox.backup=JSON.stringify({format:'ChatssiRealty-backup',version:1,settings:settings.chatssi_realestate});
assert.equal(run("validateBackup(backup).perChar['hero.png'].roomOverrides['chat:source-room'].shopRooms['chat:source-room'].items[0].name"),'gift');
assert.throws(()=>run("validateBackup('{}')"));
assert.equal(run('validateBackup(backup).points'),undefined);
assert.equal(run('validateBackup(backup).pointHistory'),undefined);
const sharedPoints=run('getSettings().points');
run('Object.assign(getSettings(),validateBackup(backup))');
assert.equal(run('getSettings().points'),sharedPoints);
assert.throws(()=>run('validateBackup(JSON.stringify({format:"ChatssiRealty-backup",version:2,settings:{perChar:{broken:{}}}}))'));

// The account receipt survives extension reset and restoring an older extension backup.
sandbox.navigator={};
sandbox.document={getElementById:()=>null};
sandbox.toastr={success(){},error(){}};
run('refreshHeaderPoints=()=>{}');
const beforeReward=run('getSettings().points');
await run('claimWelcome()');
await run('claimWelcome()');
assert.equal(run('getSettings().points'),beforeReward+5000);
run('SillyTavern.getContext().extensionSettings[MODULE_NAME]=validateBackup(backup)');
assert.equal(run('welcomeClaimed()'),true);

// Closing the panel releases its document-level drag listeners.
sandbox.AbortController=AbortController;
sandbox.document=Object.assign(new EventTarget(),{body:{style:{}}});
sandbox.handle=new EventTarget();
sandbox.panel={style:{},offsetWidth:300,getBoundingClientRect:()=>({left:10,top:10})};
sandbox.window.innerWidth=1000;
sandbox.window.innerHeight=800;
run('globalThis.disposeTestDrag=makeDraggable(panel,handle)');
const down=new Event('mousedown');
Object.assign(down,{clientX:10,clientY:10});
sandbox.handle.closest=()=>null;
sandbox.handle.dispatchEvent(down);
run('disposeTestDrag()');
const move=new Event('mousemove');
Object.assign(move,{clientX:100,clientY:100});
sandbox.document.dispatchEvent(move);
assert.equal(sandbox.panel.style.left,undefined);

// Partial recovery retains readable records and reports every skipped item.
sandbox.partial=JSON.stringify({format:'ChatssiRealty-backup',version:2,settings:{perChar:{
    'recovered.png':{shopRooms:{'chat:old':{items:[{name:'kept'},null,{bad:true}],profile:{world:'fantasy'},pending:{name:'pending'}}}},
    'nested.png':{roomOverrides:{'chat:nested':{house:{current:{name:'home'}}}}},
    'broken.png':null,
}}});
const recovered=run('recoverBackup(partial)');
assert.equal(recovered.characters,2);
assert.ok(recovered.warnings.length>0);
assert.equal(recovered.settings.perChar['recovered.png'].shopRooms['chat:old'].items.length,1);
assert.deepEqual(Array.from(recovered.settings.perChar['recovered.png'].discovery.queue),[]);
assert.equal(recovered.settings.perChar['nested.png'].roomOverrides['chat:nested'].house.current.name,'home');
assert.throws(()=>run("recoverBackup('{broken')"));
run('getSettings().points=777;getSettings().perChar={existing:emptyRoom()}');
const backupsBefore=run('savedBackups().length');
run('applyRecoveredBackup({...backupChoices(recoverBackup(partial))[0],characterKey:getCharKey()})');
assert.equal(run('getSettings().points'),777);
assert.equal(run('savedBackups().length'),backupsBefore+1);
assert.ok(run('JSON.parse(savedBackups()[0].raw).room'));
assert.ok(run('getSettings().perChar.existing'));
assert.equal(run("JSON.parse(savedBackups()[0].raw).room.points"),undefined);
assert.equal(run("JSON.parse(savedBackups()[0].raw).room.backups"),undefined);
const activeBeforeFailure=run('getSettings().perChar');
let saves=0;
context.saveSettingsDebounced=()=>{if(++saves===2)throw Error('save failed');};
assert.throws(()=>run('applyRecoveredBackup(backupChoices(recoverBackup(backup))[0])'));
assert.equal(run('getSettings().perChar'),activeBeforeFailure);
context.saveSettingsDebounced=()=>{};
const beforeCleanup=run('savedBackups().length');
run('cleanUnusedData()');
assert.equal(run('savedBackups().length'),beforeCleanup);
const deleteId=run('savedBackups()[0].id');
const deleteButton={getAttribute:()=>deleteId};
sandbox.document.querySelectorAll=selector=>selector==='[data-backup-delete]'?[deleteButton]:[];
context.Popup={show:{confirm:async()=>1}};
context.POPUP_RESULT={AFFIRMATIVE:1};
run('renderBody=()=>{};chooseBackupRoom=async choices=>choices[0];bindBackupList()');
const recordsBeforeDelete=run('getSettings().perChar');
await deleteButton.onclick();
assert.equal(run('savedBackups().length'),beforeCleanup-1);
assert.equal(run('getSettings().perChar'),recordsBeforeDelete);
const backupsBeforeCancel=run('savedBackups().length');
context.Popup.show.confirm=async()=>0;
await run('previewBackup(partial)');
assert.equal(run('savedBackups().length'),backupsBeforeCancel);
assert.equal(run('getSettings().perChar'),recordsBeforeDelete);
// Room backups contain one room, and restoring into another room remaps gifts only there.
context.chatId='backup-source';
run("Object.assign(getCharData(),{house:{current:{name:'source house'},history:[]},shopRooms:{'chat:backup-source':{items:[{name:'source gift'}],profile:{world:'local'}}}})");
const entry=run('createBackup()');
const payload=JSON.parse(entry.raw);
assert.equal(payload.version,3);
assert.equal(payload.roomKey,'chat:backup-source');
assert.equal(payload.settings,undefined);
assert.equal(payload.room.roomOverrides,undefined);
context.chatId='backup-target';
run("getCharData().house.current={name:'target before restore'}");
const otherCharacter=JSON.stringify(run('getSettings().perChar.existing'));
sandbox.roomBackup=entry.raw;
run('applyRecoveredBackup(backupChoices(recoverBackup(roomBackup))[0])');
assert.equal(run('getCharData().house.current.name'),'source house');
assert.equal(run("getCharData().shopRooms['chat:backup-target'].items[0].name"),'source gift');
assert.equal(JSON.stringify(run('getSettings().perChar.existing')),otherCharacter);
assert.ok(run("JSON.parse(savedBackups()[0].raw).room.house.current.name==='target before restore'"));
context.chatId='backup-source';
assert.equal(run("getCharData().shopRooms['chat:backup-source'].items[0].name"),'source gift');
assert.equal(run('backupChoices(recoverBackup(roomBackup),getCharKey()).length'),1);
assert.equal(run("backupChoices(recoverBackup(roomBackup),'another-character.png').length"),0);
assert.throws(()=>run("applyRecoveredBackup({...backupChoices(recoverBackup(roomBackup))[0],characterKey:'another-character.png'})"));
assert.ok(!run('renderBackupList()').includes('data-backup-restore'));
assert.ok(run('renderBackupList()').includes('data-backup-export'));
run('SillyTavern.getContext().extensionSettings[MODULE_NAME]=structuredClone(defaultSettings)');
assert.equal(run('welcomeClaimed()'),true);
