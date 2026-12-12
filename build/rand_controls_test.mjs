import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { UIState, patchNames } from '../kit/webui/state.js';
import { suggestRandPresetName } from '../kit/webui/rand-preset-name.js';

const source = readFileSync(new URL('../kit/webui/app.js', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(category = 'visual') {
    const calls = [];
    const prompts = [];
    const saves = [];
    const messages = [];
    const timers = [];
    const scores = [];
    const settings = [];
    const makeControl = () => ({
        addEventListener(event, fn) { this[event] = fn; },
        closest() { return null; }
    });
    const algorithm = makeControl();
    const level = makeControl();
    const output = {};
    const buttons = new Map(['seek', 'one'].map(mode => [`btn-param-rand-${mode}`, {
        setAttribute(name, value) { this[name] = value; },
        addEventListener(event, fn) { this[event] = fn; }
    }]));
    buttons.set('rand-algorithm', algorithm);
    buttons.set('rand-level', level);
    buttons.set('rand-level-value', output);
    let draws = 0;
    let nextEvaluation = 0;
    const API = {
        getSavedList: async () => [],
        getPatchParams: async () => 'visual.shape=circle\nvisual.hue1initial=210\n',
        savePatch: async (pad, category, name, options) => {
            saves.push([pad, category, name, options.createOnly]);
        },
        setGlobalParam: async (name, value) => { calls.push(['global', name, value]); },
        getParamRands: async () => ({ [`${category}.value`]: ++draws }),
        setPatchParams: async (patch, values) => { calls.push(['apply', patch, values[`${category}.value`]]); },
        call: async (name, params) => {
            if (name === 'global.interest_eval') {
                calls.push(['evaluate', params.patch, params.category]);
                return String(++nextEvaluation);
            }
            if (name === 'global.interest_cancel') calls.push(['cancel', params.evaluation]);
            if (name === 'global.interest_score') return scores.shift() || {};
        }
    };
    const context = vm.createContext({
        UIState: { ...UIState, selectedPresets: new Map(), currentCategory: category, currentPatch: 'A', showingParams: true },
        suggestRandPresetName,
        showActionMenu: async menu => { prompts.push(menu); return null; },
        patchNames, API, createPatchSelectionController: () => ({}),
        window: { addEventListener() {} },
        document: { addEventListener() {}, getElementById: id => buttons.get(id),
            querySelectorAll: selector => selector.startsWith('#rand-algorithm') ? [algorithm] :
                selector.startsWith('#rand-level') ? [level] : settings },
        setTimeout: fn => timers.push(fn),
        showToast: message => messages.push(message), console
    });
    vm.runInContext(source.replace(/^import\s[\s\S]*?;\r?\n/gm, ''), context);
    vm.runInContext('randLevel = savedRandLevel = 0.5', context);
    context.loadParams = async () => {};
    context.setupParamHeaderButtons();
    return {
        calls, prompts, saves, messages, API, settings, context, algorithm, level, output,
        seek: buttons.get('btn-param-rand-seek'), one: buttons.get('btn-param-rand-one'),
        async score(result) {
            if (result) scores.push(result);
            assert.ok(timers.length, 'the search should be polling');
            timers.shift()();
            await flush();
        }
    };
}

{
    const t = setup();
    const seeking = t.seek.click();
    await flush();
    await t.score({ evaluation: 1, score: 0, accepted: false, earlyRejection: 'no response' });
    assert.equal(t.prompts.length, 0);
    assert.equal(t.calls.filter(([action]) => action === 'apply').length, 2, 'an early rejection should retry immediately');
    await t.score({ evaluation: 2, score: 0.92, accepted: true });
    await seeking;
    assert.equal(t.prompts.length, 1);
    assert.match(t.prompts[0].title, /Azure (Orbit|Halo|Eclipse)/);
    assert.equal(t.prompts[0].cancelLabel, 'Don’t Save');
    assert.equal(t.saves.length, 0);
    assert.equal(t.messages.length, 0);
}

for (const category of ['visual', 'effect']) {
    const t = setup(category);
    t.context.UIState.currentPatch = 'C';
    t.API.getSavedList = async cat => [cat + '.Azure Orbit', cat + '.Azure Halo', cat + '.Azure Eclipse'];
    if (category === 'effect') t.API.getPatchParams = async () => 'effect.2-mirror=true\neffect.1-blur=false\n';
    let name;
    t.context.showActionMenu = async menu => {
        name = menu.title.match(/“(.+)”/)[1];
        return category;
    };
    const seeking = t.seek.click();
    await flush();
    await t.score({ evaluation: 1, score: 0.9, accepted: true, visual: { symmetry: 0.9 } });
    await seeking;
    if (category === 'effect') assert.match(name, /^Mirrored (Prism|Facets|Kaleidoscope)$/);
    else assert.doesNotMatch(name, /^Azure /);
    assert.deepEqual(t.saves, [['C', category, name, true]]);
    assert.equal(t.context.UIState.selectedPresets.get(category + ':C'), name);
}

{
    const t = setup();
    t.context.UIState.currentPatch = '*';
    t.API.getSavedList = async cat => [cat + '.Existing'];
    let edited = false;
    t.context.showActionMenu = async menu => {
        if (!edited) return 'edit';
        t.prompts.push(menu);
        return 'patch';
    };
    t.context.showVirtualKeyboard = async options => {
        edited = true;
        assert.match(options.validate('existing.JSON'), /already in use/);
        assert.equal(options.validate('Tidal Moon'), '');
        return 'Tidal Moon';
    };
    const seeking = t.seek.click();
    await flush();
    await t.score({ evaluation: 1, score: 0.91, accepted: true });
    await seeking;
    assert.match(t.prompts[0].title, /Tidal Moon.*pad A/);
    assert.deepEqual(t.saves, [['A', 'patch', 'Tidal Moon', true]]);
}

{
    const t = setup();
    const seeking = t.seek.click();
    await flush();
    for (let evaluation = 1; evaluation <= 10; evaluation++) {
        await t.score({ evaluation, score: 0, accepted: false });
    }
    await seeking;
    assert.equal(t.prompts.length, 0);
}

{
    const t = setup();
    const seeking = t.seek.click();
    await flush();
    t.algorithm.value = 'motion';
    await t.algorithm.change();
    await t.score();
    assert.deepEqual(t.calls, [
        ['apply', 'A', 1], ['evaluate', 'A', 'visual'], ['cancel', '1'],
        ['global', 'global.interestalgorithm', 'motion'], ['evaluate', 'A', 'visual']
    ], 'changing algorithms must score the current candidate again without a second draw');
    await t.score({ evaluation: 1, score: 1, accepted: true });
    assert.equal(t.seek['aria-pressed'], 'true', 'ignore late results from the old algorithm');
    await t.score({ evaluation: 2, score: 0.79, accepted: true });
    await seeking;
    assert.match(vm.runInContext('interestReadout.text', t.context), /^motion: 0.79/);
    t.API.setGlobalParam = async () => { throw Error('offline'); };
    t.algorithm.value = 'color';
    await t.algorithm.change();
    assert.equal(t.algorithm.value, 'motion', 'restore the last saved algorithm after a failure');
}

{
    const t = setup('effect');
    let finish;
    t.API.setGlobalParam = (name, value) => {
        t.calls.push(['global', name, value]);
        if (t.calls.length === 1) return new Promise(resolve => { finish = resolve; });
        return Promise.resolve();
    };
    assert.equal(t.output.textContent, '0.500');
    t.level.value = '0.6';
    const saving = t.level.input();
    t.level.value = '0.73';
    t.level.input();
    t.level.value = '0.812';
    t.level.input();
    assert.equal(t.output.textContent, '0.812');
    assert.equal(t.calls.length, 1, 'slider saves should not race');
    finish();
    await saving;
    assert.deepEqual(t.calls, [
        ['global', 'global.interestlevel', '0.600'],
        ['global', 'global.interestlevel', '0.812']
    ]);
    t.API.setGlobalParam = async () => { throw Error('offline'); };
    t.level.value = '0';
    await t.level.input();
    assert.equal(t.level.value, '0.812', 'restore the most recent successful level on failure');
}

{
    const t = setup();
    await t.one.click();
    assert.equal(t.prompts.length, 0);
    assert.deepEqual(t.calls, [['apply', 'A', 1]], 'Rand One should neither score nor retry');
}

{
    const t = setup();
    const button = {
        pressed: 'true',
        closest: () => ({ dataset: { param: 'visual.value' } }),
        getAttribute() { return this.pressed; },
        setAttribute(name, value) { this.pressed = value; }
    };
    t.settings.push(button);
    let finishSetting;
    t.API.setParamRand = (name, enabled) => {
        t.calls.push(['set participation', name, enabled]);
        return new Promise(resolve => { finishSetting = resolve; });
    };
    const changing = t.context.toggleParamRand(button);
    const drawing = t.one.click();
    await flush();
    assert.deepEqual(t.calls, [['set participation', 'visual.value', false]], 'Rand must wait for the R change');
    finishSetting();
    await Promise.all([changing, drawing]);
    assert.equal(button.pressed, 'false');
    assert.equal(button.title, 'Kept unchanged by Rand');
    assert.deepEqual(t.calls.at(-1), ['apply', 'A', 1]);
}

{
    const t = setup('sound');
    await t.seek.click();
    assert.deepEqual(t.calls, [['apply', 'A', 1]], 'Seek uses one draw on categories without a score');
}

{
    const t = setup('effect');
    const seeking = t.seek.click();
    await flush();
    assert.equal(t.seek['aria-pressed'], 'true');
    await t.score({ evaluation: 9, score: 1, accepted: true });
    assert.equal(t.seek['aria-pressed'], 'true', 'A score from another evaluation cannot finish the search');
    await t.score({ evaluation: 1, score: 0.3, accepted: false });
    await t.score({ evaluation: 2, score: 0.9, accepted: true });
    await seeking;
    assert.equal(t.seek['aria-pressed'], 'false');
    assert.deepEqual(t.calls, [['apply', 'A', 1], ['evaluate', 'A', 'effect'],
        ['apply', 'A', 2], ['evaluate', 'A', 'effect']]);
}

{
    const t = setup();
    const call = t.API.call;
    t.API.call = (name, params) => name === 'global.get' && params.name === 'global.interestalgorithm'
        ? Promise.resolve('discovery') : call(name, params);
    const seeking = t.seek.click();
    await flush();
    const readout = () => vm.runInContext('interestReadout.text', t.context);
    assert.match(readout(), /^discovery: evaluating/);
    for (let i = 0; i < 35; i++) await t.score();
    await t.score({ evaluation: 1, algorithm: 'discovery', score: 0.86, accepted: true });
    await seeking;
    assert.match(readout(), /^discovery: 0.86 \(accepted\)/);
    assert.equal(t.calls.length, 2, 'a long Discovery probe must finish without cancellation or another draw');
}

{
    const t = setup();
    const seeking = t.seek.click();
    await flush();
    await t.seek.click();
    assert.equal(t.seek['aria-pressed'], 'false');
    await t.score({ evaluation: 1, score: 0.3, accepted: false });
    await seeking;
    assert.deepEqual(t.calls, [['apply', 'A', 1], ['evaluate', 'A', 'visual'], ['cancel', '1']],
        'A second press stops the evaluation and keeps the current draw');
    assert.equal(t.prompts.length, 1);
    assert.match(t.prompts[0].title, /Azure (Orbit|Halo|Eclipse)/);
    assert.equal(t.saves.length, 0, 'declining leaves the stopped draw active without saving');
    await t.one.click();
    assert.deepEqual(t.calls.at(-1), ['apply', 'A', 2]);
}

{
    const t = setup();
    let finishWrite;
    t.API.setPatchParams = async () => {
        t.calls.push(['apply started']);
        await new Promise(resolve => { finishWrite = resolve; });
        t.calls.push(['apply finished']);
    };
    const seeking = t.seek.click();
    await flush();
    await t.seek.click();
    assert.equal(t.prompts.length, 0, 'wait until the current draw is applied');
    finishWrite();
    await seeking;
    assert.equal(t.prompts.length, 1, 'offer to save after the pending write finishes');
    assert.deepEqual(t.calls, [['apply started'], ['apply finished']],
        'Cancelling a draw in flight should leave the applied settings and skip evaluation');
}

{
    const t = setup();
    const call = t.API.call;
    let finishEvaluation;
    t.API.call = (name, params) => name === 'global.interest_eval'
        ? new Promise(resolve => { finishEvaluation = resolve; }) : call(name, params);
    const seeking = t.seek.click();
    await flush();
    await t.seek.click();
    finishEvaluation('1');
    await seeking;
    assert.equal(t.prompts.length, 1, 'stopping before the evaluation ID arrives still prompts once');
    assert.deepEqual(t.calls, [['apply', 'A', 1], ['cancel', '1']],
        'An evaluation that starts just after cancellation must also be stopped');
}

{
    const t = setup('effect');
    t.API.getPatchParams = async () => 'effect.1-tunnel=true\n';
    t.context.showActionMenu = async menu => { t.prompts.push(menu); return 'effect'; };
    const seeking = t.seek.click();
    await flush();
    await t.seek.click();
    await t.score({ evaluation: 1, score: 0.99, accepted: true });
    await seeking;
    assert.equal(t.prompts.length, 1);
    assert.equal(t.saves.length, 1);
    const [pad, category, name, createOnly] = t.saves[0];
    assert.match(name, / (Orbit|Halo|Eclipse)$/);
    assert.ok(t.prompts[0].title.includes(name));
    assert.deepEqual([pad, category, createOnly], ['A', 'effect', true]);
}

for (const manualFirst of [false, true]) {
    const t = setup();
    const seeking = t.seek.click();
    await flush();
    if (manualFirst) await t.seek.click();
    t.context.stopRand(); // page or pad navigation
    await t.score();
    await seeking;
    assert.equal(t.prompts.length, 0, 'navigation cancels pending prompts');
}

console.log('Rand controls regressions passed');
