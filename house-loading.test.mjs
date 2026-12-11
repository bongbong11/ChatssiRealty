import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createShop } from './shop.js';

// Exercise the actual tab handlers with a deferred generation request and a minimal DOM.
const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
    .replace(/^import [^\n]+\n/m, '')
    .replace(/^import \{[\s\S]*?\} from '\.\/prompts\.js';\s*/m, '')
    .replace(/^import \{[^\n]+\} from '\.\/generation\.js';\s*/m, '')
    .replace(/^import .* from '\.\/shop(?:-prompts)?\.js';$/gm, '')
    .replace('export async function onActivate()', 'async function onActivate()')
    .replace(/jQuery\(async \(\) => \{[\s\S]*$/, '');

async function runScenario(tabAtCompletion,cancel=false) {
    let resolveRequest;
    const pending = new Promise(resolve => { resolveRequest = resolve; });
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) elements.set(id, { disabled: false, innerHTML: '', value: '', handlers: {}, addEventListener(type, fn) { this.handlers[type] = fn; } });
        return elements.get(id);
    };
    const appContext = { extensionSettings: {}, characters: [{ avatar: 'a' }], characterId: 0, saveSettingsDebounced() {} };
    const sandbox = {
        window: {}, structuredClone, console, Map, AbortController,
        SillyTavern: { getContext: () => appContext },
        document: { getElementById: id => elements.get(id) || null, querySelectorAll: () => [] },
        toastr: { error() {}, success() {} },
        pending,
    };
    vm.createContext(sandbox);
    vm.runInContext(source, sandbox);
    let renderCount = 0;
    sandbox.onRender = () => { renderCount++; };
    vm.runInContext('chooseInitialProfileSources = async () => ({selected:[],sourceId:"original"}); generateHouse = async () => { await pending; return {}; }; renderBody = () => onRender(); state.isPanelOpen = true; state.currentTab = "house";', sandbox);
    element('csr-generate-btn'); element('csr-ref-input'); element('csr-deed-container'); element('csr-content');
    vm.runInContext('bindHouseTab()', sandbox);
    const button = element('csr-generate-btn');
    const first = button.onclick();
    await Promise.resolve();
    assert.match(element('csr-deed-container').innerHTML, /csr-moving-truck/);
    assert.match(vm.runInContext('renderHouseTab()', sandbox), /짐을 싣고 새 집으로 가는 중/);
    vm.runInContext('bindHouseTab()',sandbox);
    assert.equal(button.textContent,'수집 취소');
    if(cancel)await button.onclick();
    assert.equal(vm.runInContext('collectionJobs.size', sandbox), cancel ? 0 : 1);
    vm.runInContext(`state.currentTab = ${JSON.stringify(tabAtCompletion)}`, sandbox);
    resolveRequest();
    await first;
    assert.equal(vm.runInContext('collectionJobs.size', sandbox), 0);
    assert.equal(renderCount, tabAtCompletion === 'house' ? 1 : 0);
}

await runScenario('items');
await runScenario('house',true);
await runScenario('house');
console.log('house loading tab scenarios passed');

// A partial character list during startup must never remove stored room data.
const characters = Array.from({length: 102}, (_, i) => ({avatar: 'hero-' + i}));
const perChar = Object.fromEntries(characters.map(({avatar}) => [avatar, {
    house: {history: Array(51).fill('home')},
    secretCollection: {list: Array(101).fill('item')},
    shopRooms: {'chat:a': {items: [{name:'gift'}]}},
}]));
const snapshot = structuredClone(perChar);
const context = {
    extensionSettings: {chatssi_realestate:{perChar}},
    characters: characters.slice(0,101), saveSettingsDebounced() {},
};
const startup = vm.createContext({
    structuredClone, console, SillyTavern:{getContext:()=>context},
    window:{addEventListener() {}}, document:{getElementById:()=>({}),addEventListener() {}},
});
vm.runInContext(source, startup);
await vm.runInContext('onActivate()', startup);
assert.deepEqual(context.extensionSettings.chatssi_realestate.perChar, snapshot);

// Create a new chat for A while B is absent, then reload and reopen B's original chat.
const shop = createShop({
    ctx: () => context, charData: () => vm.runInContext('getCharData()', startup),
    settings: () => context.extensionSettings.chatssi_realestate,
    analyzeRequest: async () => '{"world":"new-a"}', parse: JSON.parse, refresh() {},
});
context.characters = [characters[0]];
context.characterId = 0;
context.chatId = 'new-a';
assert.deepEqual(shop.items(), []);
const commitProfile = await shop.analyzeInitial(()=>true,{});
commitProfile();
assert.equal(perChar['hero-0'].roomOverrides['chat:new-a'].shopRooms['chat:new-a'].profile.world, 'new-a');
context.extensionSettings = JSON.parse(JSON.stringify(context.extensionSettings));
await vm.runInContext('onActivate()', startup);
context.characters = characters;
context.characterId = 101;
context.chatId = 'a';
assert.equal(shop.items()[0].name, 'gift');
