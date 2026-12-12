import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { UIState, patchNames } from '../kit/webui/state.js';

const source = readFileSync(new URL('../kit/webui/app.js', import.meta.url), 'utf8');

function setup(level = 1) {
    const state = { ...UIState, currentPatch: 'A', paramDefs: {}, paramEnums: {} };
    state.setGUILevel(level);
    // Model replacement of the scrollable DOM: replacing content collapses
    // its scroll range, and a newly rendered parameter list starts at zero.
    const grid = {
        scrollTop: 0,
        classList: { add() {}, remove() {} },
        set innerHTML(html) {
            this.html = html;
            this.scrollTop = 0;
            this.params = html.includes('class="param-list"') ? { scrollTop: 0 } : null;
        },
        querySelector(selector) {
            return selector === '.param-list' ? this.params : null;
        },
        querySelectorAll() { return []; }
    };
    const API = {
        getSavedList: async category => [`${category}.First`, `${category}.Second`],
        getGlobalParams: async () => 'global.test=0.5\n',
        getPatchParams: async (patch, category) => `${category}.test=0.5\n`,
        getParamRandSettings: async () => ({})
    };
    const context = vm.createContext({
        UIState: state, API, patchNames,
        createPatchSelectionController: () => ({}),
        document: { addEventListener() {}, getElementById: () => grid },
        window: { addEventListener() {} }
    });
    // Run the actual page loaders without starting the application or its
    // network feed. Control wiring is outside these navigation regressions.
    vm.runInContext(source.replace(/^import\s[\s\S]*?;\r?\n/gm, ''), context);
    vm.runInContext(`
        bindPresetButton = () => {};
        setupParamControls = () => {};
        setupParamHeaderButtons = () => {};
        updatePresetButtons = () => {};
    `, context);
    async function navigate(category, params = false) {
        state.currentCategory = category;
        state.showingParams = params;
        await (params ? context.loadParams() : context.loadPresets());
    }
    return { state, grid, API, context, navigate };
}

// The header mirrors the global settings on both global and per-pad pages.
{
    const t = setup();
    t.state.paramEnums.interestalgorithm = ['painting', 'color', 'geometry', 'motion', 'multitouch', 'discovery'];
    t.state.paramDefs['global.interestalgorithm'] = { valuetype: 'string', min: 'interestalgorithm' };
    t.API.getGlobalParams = async () => 'global.interestalgorithm=geometry\nglobal.interestlevel=0.000000\n';
    for (const category of ['visual', 'effect', 'misc', 'sound', 'global']) {
        await t.navigate(category, true);
        const html = t.grid.html.split('<div class="param-list">')[0];
        assert.match(html, /Rand Seek.*Rand One.*id="rand-algorithm".*id="rand-level".*Save As/);
        assert.match(html, /value="geometry" selected/);
        assert.equal((html.match(/<option /g) || []).length, 6);
        assert.equal(vm.runInContext('randLevel', t.context), 0, 'level zero is valid');
    }
    t.API.getPatchParams = async () => '';
    await t.navigate('patch', true);
    assert.doesNotMatch(t.grid.html, /rand-level|rand-algorithm/);
}

// Every category keeps separate preset/parameter positions in every GUI mode.
// Navigation updates UIState before replacing the old list, just as tabs do.
for (const level of [0, 1, 2]) {
    const t = setup(level);
    const categories = ['global', 'quad', 'patch', 'misc', 'sound', 'visual', 'effect'];
    for (const [index, category] of categories.entries()) {
        await t.navigate(category);
        assert.equal(t.grid.scrollTop, 0, `${category} starts at the top`);
        t.grid.scrollTop = 120 + index * 30;
        await t.navigate(category, true);
        assert.equal(t.grid.params.scrollTop, 0, `${category} parameters start independently`);
        t.grid.params.scrollTop = 500 + index * 40;
    }
    for (const [index, category] of categories.entries()) {
        await t.navigate(category);
        assert.equal(t.grid.scrollTop, 120 + index * 30, `${category} presets restored at level ${level}`);
        await t.navigate(category, true);
        assert.equal(t.grid.params.scrollTop, 500 + index * 40, `${category} parameters restored at level ${level}`);
        t.state.currentPatch = 'B';
        await t.context.reloadParamsPreservingScroll();
        assert.equal(t.grid.params.scrollTop, 500 + index * 40, 'pad changes retain the page position');
    }
}

// Quad themes have independent preset lists and positions.
{
    const t = setup();
    await t.navigate('quad');
    t.grid.scrollTop = 300;
    t.state.setTheme('quad_chill');
    await t.navigate('quad');
    assert.equal(t.grid.scrollTop, 0);
    t.grid.scrollTop = 600;
    t.state.setTheme('quad_default');
    await t.navigate('quad');
    assert.equal(t.grid.scrollTop, 300);
    t.state.setTheme('quad_chill');
    await t.navigate('quad');
    assert.equal(t.grid.scrollTop, 600);
}

// A slow response must not replace a newer page or steal its saved position.
{
    const t = setup();
    await t.navigate('patch');
    t.grid.scrollTop = 750;
    const getList = t.API.getSavedList;
    let finish;
    t.API.getSavedList = category => category === 'visual'
        ? new Promise(resolve => { finish = resolve; }) : getList(category);
    const pending = t.navigate('visual');
    await t.navigate('sound');
    t.grid.scrollTop = 250;
    finish(['visual.Old']);
    await pending;
    assert(t.grid.html.includes('First'));
    assert(!t.grid.html.includes('Old'));
    assert.equal(t.grid.scrollTop, 250);
    await t.navigate('patch');
    assert.equal(t.grid.scrollTop, 750);
    await t.navigate('sound');
    assert.equal(t.grid.scrollTop, 250);
}

// Error/empty placeholders do not erase the last usable list position.
{
    const t = setup();
    await t.navigate('patch');
    t.grid.scrollTop = 425;
    const getList = t.API.getSavedList;
    t.API.getSavedList = async () => { throw new Error('offline'); };
    await t.navigate('patch');
    assert(t.grid.html.includes('offline'));
    t.API.getSavedList = async () => [];
    await t.navigate('patch');
    t.API.getSavedList = getList;
    await t.navigate('patch');
    assert.equal(t.grid.scrollTop, 425);
}

// An older parameter request failing after navigation cannot replace the
// new page with an error or reset the new page's scroll position.
{
    const t = setup();
    let reject;
    t.API.getPatchParams = () => new Promise((resolve, fail) => { reject = fail; });
    const pending = t.navigate('visual', true);
    await t.navigate('patch');
    t.grid.scrollTop = 330;
    reject(new Error('old request failed'));
    await pending;
    assert(t.grid.html.includes('First'));
    assert.equal(t.grid.scrollTop, 330);
}

console.log('Web UI scroll navigation regressions passed');
