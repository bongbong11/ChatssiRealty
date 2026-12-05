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

const settings = { chatssi_realestate: { points: 100, lifetimePoints: 100, lastRefillAt: Date.now() },
    chatl_royal: { points: 5000 } };
const context = { extensionSettings: settings, saveSettingsDebounced() {} };
const icon = { handlers: {}, addEventListener(type, handler) { this.handlers[type] = handler; } };
const headerPoints = { textContent: '' };
const notices = [];
let mounted = null;
let input;
let submit;
let cancel;
const document = {
    getElementById(id) {
        if (id === 'csr-house-icon') return icon;
        if (id === 'csr-house-easter-egg') return mounted;
        if (id === 'csr-header-pts') return headerPoints;
        return null;
    },
    createElement() {
        return {
            style: {},
            set innerHTML(value) {
                this.html = value;
                input = { value: '', focus() {}, addEventListener() {} };
                submit = { addEventListener(_type, handler) { this.click = handler; } };
                cancel = { addEventListener(_type, handler) { this.click = handler; } };
            },
            querySelector(selector) {
                return selector === '#csr-easter-input' ? input :
                    selector === '#csr-easter-submit' ? submit : cancel;
            },
            remove() { mounted = null; },
        };
    },
    body: { appendChild(node) { mounted = node; } },
};
const sandbox = { window: { innerWidth: 400, innerHeight: 800 }, document,
    SillyTavern: { getContext: () => context }, structuredClone, console, Date, Math, Map, Set,
    toastr: { warning(message) { notices.push(message); }, success(message) { notices.push(message); } } };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
const run = (code) => vm.runInContext(code, sandbox);

assert.equal(run('getTotalPoints()'), 100, 'The header must exclude Chatleroyal points');
assert.doesNotMatch(run('renderSettingsTabInner()'), /csr-sync-btn|챗틀로얄/);
run('bindHouseEasterEgg()');
for (let i = 0; i < 4; i++) icon.handlers.click();
assert.equal(mounted, null);
icon.handlers.click();
assert.ok(mounted);
assert.match(mounted.html, /type="password"/);
input.value = '0000';
submit.click();
assert.equal(settings.chatssi_realestate.points, 100);
input.value = '1111';
submit.click();
assert.match(mounted.html, /추가할 포인트/);
input.value = '0';
submit.click();
assert.equal(settings.chatssi_realestate.points, 100);
input.value = '250';
submit.click();
assert.equal(mounted, null);
assert.equal(settings.chatssi_realestate.points, 350);
assert.equal(settings.chatssi_realestate.lifetimePoints, 350);
assert.equal(settings.chatssi_realestate.pointHistory.at(-1).delta, 250);
assert.equal(headerPoints.textContent, '350 P');
assert.equal(settings.chatl_royal.points, 5000, 'The removed sync must not touch Chatleroyal');
assert.ok(notices.includes('포인트 +250P'));
assert.equal(run("addEasterEggPoints('9007199254740991')"), 0);
assert.equal(settings.chatssi_realestate.points, 350);
console.log('house icon Easter egg passed');
