import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { UIState, patchNames } from '../kit/webui/state.js';

const source = readFileSync(new URL('../kit/webui/app.js', import.meta.url), 'utf8');

function setup() {
    const calls = [];
    const state = { ...UIState, currentCategory: 'patch', currentPatch: 'A', selectedPresets: new Map() };
    const API = {
        getPatchPresetEdits: async () => ({ name: '!!!E017', dirty: true }),
        savePatch: async (...args) => { calls.push(['save', ...args]); },
        loadPatch: async (...args) => { calls.push(['load', ...args]); }
    };
    const context = vm.createContext({
        UIState: state, API, patchNames,
        createPatchSelectionController: () => ({}),
        document: { addEventListener() {} }, window: { addEventListener() {} },
        showActionMenu: async menu => { calls.push(['prompt', menu.title]); return 'save'; },
        showToast: () => {}, updatePresetButtons: () => {},
        console: { error() {} }
    });
    vm.runInContext(source.replace(/^import\s[\s\S]*?;\r?\n/gm, ''), context);
    return { calls, state, API, context };
}

{
    const t = setup();
    const handlers = {};
    t.context.bindPresetButton({
        dataset: { name: '!!!E017' }, isConnected: true,
        addEventListener(type, handler) { handlers[type] = handler; }
    });
    handlers.click({ detail: 1 });
    handlers.click({ detail: 2 });
    await handlers.dblclick();
    assert.deepEqual(t.calls, [
        ['prompt', 'Unsaved changes to !!!E017'], ['save', 'A', 'patch', '!!!E017']
    ], 'Double-click must save edits without reloading or opening a second menu');
}

{
    const t = setup();
    await t.context.loadPreset('!!!E016');
    assert.deepEqual(t.calls, [
        ['prompt', 'Unsaved changes to !!!E017'],
        ['save', 'A', 'patch', '!!!E017'], ['load', 'A', 'patch', '!!!E016']
    ]);
}

for (const target of ['!!!E017', '!!!E016']) {
    const t = setup();
    const flags = [];
    t.API.savePatch = async (patch, category, filename, options) => {
        flags.push(options.createOnly);
        t.calls.push(['save', patch, category, filename]);
    };
    t.API.getSavedList = async () => ['patch.!!!E017', 'patch.!!!E016'];
    t.context.showActionMenu = async menu => {
        assert.ok(menu.items.some(item => item.id === 'save-new'));
        return 'save-new';
    };
    t.context.showVirtualKeyboard = async ({ validate, normalize }) => {
        assert.match(validate('!!!e017.JSON'), /already in use/);
        assert.equal(validate('!!!E017 Variant.json'), '');
        return normalize('!!!E017 Variant.json');
    };
    t.context.loadPresets = async () => { t.calls.push(['refresh']); };
    await t.context.loadPreset(target);
    const expected = [['save', 'A', 'patch', '!!!E017 Variant'], ['refresh']];
    if (target === '!!!E016') expected.push(['load', 'A', 'patch', '!!!E016']);
    assert.deepEqual(t.calls, expected);
    assert.deepEqual(flags, [true]);
    assert.equal(t.state.selectedPresets.get('patch:A'), target === '!!!E017' ? '!!!E017 Variant' : target);
}

{
    const t = setup();
    t.API.getSavedList = async () => [];
    t.state.currentPatch = '*';
    t.API.getPatchPresetEdits = async patch => ({ name: '!!!E017', dirty: patch === 'A' || patch === 'B' });
    t.context.showActionMenu = async () => 'save-new';
    let prompts = 0;
    t.context.showVirtualKeyboard = async ({ validate }) => {
        if (prompts++ === 0) return 'Variant';
        assert.match(validate('variant'), /already in use/);
        throw { cancelled: true };
    };
    await t.context.loadPreset('!!!E016');
    assert.equal(prompts, 2);
    assert.deepEqual(t.calls, [], 'Cancelling a name prompt keeps every pending edit in place');
}

{
    const t = setup();
    t.API.getPatchPresetEdits = async () => ({ name: '!!!E017', dirty: false });
    t.context.showActionMenu = async () => { throw new Error('Clean patches should load directly'); };
    assert.equal(await t.context.loadPreset('!!!E016'), true);
    assert.deepEqual(t.calls, [['load', 'A', 'patch', '!!!E016']]);
}

for (const decision of [null, 'discard']) {
    const t = setup();
    t.context.showActionMenu = async () => decision;
    await t.context.loadPreset('!!!E016');
    assert.deepEqual(t.calls, decision ? [['load', 'A', 'patch', '!!!E016']] : []);
}

{
    const t = setup();
    t.API.savePatch = async () => { throw new Error('Save failed'); };
    await t.context.loadPreset('!!!E016');
    assert.deepEqual(t.calls, [['prompt', 'Unsaved changes to !!!E017']]);
}

{
    const t = setup();
    let finishEdit;
    let dirty = false;
    t.API.setPatchParam = async () => new Promise(resolve => {
        finishEdit = () => { dirty = true; resolve(); };
    });
    t.API.getPatchPresetEdits = async () => ({ name: '!!!E017', dirty });
    t.state.currentCategory = 'visual';
    const edit = t.context.setCurrentParam('visual.sizeinitial', '1');
    t.state.currentCategory = 'patch';
    const click = t.context.loadPreset('!!!E016');
    await Promise.resolve();
    assert.deepEqual(t.calls, []);
    finishEdit();
    await Promise.all([edit, click]);
    assert.deepEqual(t.calls, [
        ['prompt', 'Unsaved changes to !!!E017'],
        ['save', 'A', 'patch', '!!!E017'], ['load', 'A', 'patch', '!!!E016']
    ], 'The Patch click must wait for an edit made on another page');
}

{
    const t = setup();
    t.state.currentPatch = '*';
    t.API.getPatchPresetEdits = async patch => ({ name: '!!!E017', dirty: patch === 'B' || patch === 'D' });
    t.context.showActionMenu = async menu => menu.items[0].id === 'save' ? 'save' : 'D';
    await t.context.loadPreset('!!!E016');
    assert.deepEqual(t.calls, [
        ['save', 'D', 'patch', '!!!E017'], ...patchNames.map(patch => ['load', patch, 'patch', '!!!E016'])
    ]);
}

console.log('Patch preset edit protection passed');
