import { API } from './api.js';
import { initialPageDefaultRoute, Routes, routeLabel } from './routes.js';
import { patchNames, stepperNumSteps, samplePlaybackQuantValues, themes, themeForDir, defaultThemeDir, normalizeAttractVideoDestination, UIState } from './state.js';
import { applyUISnapshot, requestUISnapshot, setupUIStateFeed } from './ui_nats.js';
import { handleOBSRecordStatus, setupRecording, updateRecordButtonVisibility } from './recorder.js';
import { setupVirtualKeyboard, showVirtualKeyboard } from './virtual-keyboard.js';
import { setupActionMenu, showActionMenu } from './action-menu.js';
import { suggestRandPresetName } from './rand-preset-name.js';
import { createPatchSelectionController } from './patch-selection.js';
import {
    applyAttractVideoResize,
    applyInitialPageMode,
    fitAppTitle,
    flashSigilForPatch,
    hideAttract,
    hideAttractVideo,
    hideHelp,
    hideResetModal,
    renderStepperIndicator,
    setPalettePadActivity,
    setupAppTitleFit,
    setupDialogBounds,
    showAttract,
    showAttractVideoSource,
    showHelp,
    showResetMessage,
    showResetModal,
    showToast,
    updatePalettePadRoute,
    updatePatchButtons,
    updatePresetButtons,
    updateRitualNav,
    updateStepperIndicator
} from './render.js';

const patchSelection = createPatchSelectionController(UIState, (patch, onoff) => API.setPatchPreview(patch, onoff));
let guiLevelRequest = Promise.resolve();

async function clearPatchPreview() {
    try {
        await patchSelection.clearPreview();
        updatePatchButtons();
        return true;
    } catch (err) {
        showToast('Could not restore preview layer: ' + err.message);
        return false;
    }
}

// Best effort when refreshing/closing the GUI: do not leave its preview muted.
window.addEventListener('pagehide', () => {
    if (!UIState.previewPatch) return;
    fetch('/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api: 'patch.preview', patch: UIState.previewPatch, onoff: 'false' }),
        keepalive: true
    }).catch(err => console.error('Could not restore preview layer:', err));
});

// Initialize
document.addEventListener('DOMContentLoaded', async () => {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('touchscreen') === '1') {
        document.body.classList.add('touchscreen-embed');
    }
    // Registered before the NATS feed is awaited, so hover styling behaves even
    // if the feed is slow to come up.
    setupPointerKind();

    // Start the feed, but don't let the rest of the UI depend on it arriving.
    // LocalNATS.open retries for ever and never rejects, so awaiting it
    // outright meant that if the websocket was not up - a stale process holding
    // port 9222, or simply the engine's HTTP server answering before its NATS
    // server finished binding - this await never settled. Everything below it
    // is what wires the controls, so the touchscreen came up blank and
    // completely dead, with the catch that was meant to degrade gracefully
    // unreachable. The rest of the GUI works over HTTP regardless; only live
    // status updates need this feed.
    const feedReady = setupUIStateFeed({
        status: handleUIStatus,
        stepper: handleStepperStatus,
        cursor: handleCursorActivity,
        obsRecord: handleOBSRecordStatus
    });

    try {
        await promiseWithTimeout(feedReady, uiFeedConnectTimeoutMs, 'NATS UI feed');
        await seedUIState();
    } catch (e) {
        console.warn('NATS UI feed unavailable, continuing without it:', e);
        updateRecordButtonVisibility(false);
        // The underlying connect is still retrying, so pick things up whenever
        // it does arrive rather than making someone reload the kiosk.
        feedReady
            .then(() => {
                console.info('NATS UI feed arrived late, seeding UI state');
                return seedUIState();
            })
            .catch(err => console.warn('NATS UI feed never became usable:', err));
    }

    applyInitialPageMode();
    setupAppTitleFit();
    setupDialogBounds();
    setupRitualNav();
    setupThemeSelector();
    setupControls();
    setupVirtualKeyboard();
    setupActionMenu();
    setupHelpOverlay();
    setupAttractOverlay();
    setupCategoryTabs();
    setupPatchSelector();
    setupSigilSequencer();
    setupPalettePads();
    setupSamplePlaybackControls();
    setupTempoControl();
    await startInitialPage();

    requestAnimationFrame(updateStepperIndicator);
});

async function seedUIState() {
    try {
        applyUISnapshot(await requestUISnapshot(), {
            status: status => {
                syncStartupMode(status);
                handleUIStatus(status);
            },
            stepper: handleStepperStatus,
            cursor: handleCursorActivity,
            obsRecord: handleOBSRecordStatus
        });
    } catch (e) {
        console.warn('NATS UI snapshot seed failed:', e);
        updateRecordButtonVisibility(false);
    }
}

async function startInitialPage() {
    await startSpacePalette();
}

async function syncInitialPageFromEngine() {
    try {
        const snapshot = await requestUISnapshot();
        if (snapshot && snapshot.status) {
            syncInitialPageValue(statusMode(snapshot.status));
        }
    } catch (e) {
        // Ignore transient API errors.
    }
}

function syncInitialPageValue(page) {
    const previous = UIState.initialPage;
    UIState.setInitialPage(page);
    if (UIState.initialPage === previous) return;
    applyInitialPageMode();
    applyShowGoatsButton();
    fitAppTitle();
    if (UIState.activeAdventure === 'space') {
        setAdvancedMode(UIState.advancedMode, false);
        updateRitualNav();
        updatePresetButtons();
    }
}

function syncStartupMode(status) {
    UIState.setGUILevel(status?.guidefaultlevel ?? 2);
    UIState.attractAllowGui = !!(status && status.attractallowgui);
    UIState.attractVideos = statusAttractVideos(status);
    UIState.attractVideoDestination = normalizeAttractVideoDestination(status && status.attractvideodestination);
    UIState.attractVideoResize = !!(status && status.attractvideoresize);
    UIState.showThemes = statusShowThemes(status);
    UIState.showGoatsButton = statusShowGoatsButton(status);
    const mode = statusMode(status);
    if (mode) {
        UIState.setInitialPage(mode);
    }
}

function statusMode(status) {
    if (!status) return '';
    return status.mode || '';
}

// How long to wait for the NATS UI feed before bringing the GUI up without it.
// A working connect is effectively instant; this only has to be longer than a
// slow-but-succeeding one.
const uiFeedConnectTimeoutMs = 5000;

// promiseWithTimeout rejects after ms if promise has not settled. It does not
// cancel promise - there is no cancelling a nats.ws connect, and we do not want
// to: it keeps retrying, and the caller attaches to it so the UI can catch up
// when the feed finally arrives.
function promiseWithTimeout(promise, ms, what) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not connect within ${ms}ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// setupPointerKind records whether the last pointer down was a finger, so the
// stylesheet can leave hover styling to a pointer that is able to move off
// again. Without it, tapping a button that opens an overlay leaves that button
// highlighted after the overlay closes.
function setupPointerKind() {
    window.addEventListener('pointerdown', (e) => {
        document.body.classList.toggle('touch-input', e.pointerType === 'touch');
    }, true);
}

function setupRitualNav() {
    document.getElementById('btn-nav-space').addEventListener('click', startSpacePalette);
    document.getElementById('btn-nav-sigil').addEventListener('click', showSigilSequencer);
}

// The Theme Selector (pro2 only) switches which quad directory the Quad presets
// are loaded from and saved to. Each theme is a sibling saved/quad_* directory.
function setupThemeSelector() {
    const selector = document.getElementById('theme-selector');
    if (!selector) return;
    selector.innerHTML = themes.map(theme => {
        const cls = 'theme-btn' + (theme.advancedOnly ? ' theme-btn-advanced' : '');
        return `<button class="${cls}" type="button" data-theme="${theme.dir}">${escapeHtml(theme.name)}</button>`;
    }).join('');
    selector.querySelectorAll('.theme-btn').forEach(btn => {
        btn.addEventListener('click', () => selectTheme(btn.dataset.theme));
    });
    updateThemeButtons();
    applyShowThemes(false);
}

// statusShowThemes reads global.showthemes out of an engine status. A status
// without the field is an older engine, which had no way to turn the themes off,
// so it means "shown" rather than "hidden".
function statusShowThemes(status) {
    if (status && Object.prototype.hasOwnProperty.call(status, 'showthemes')) {
        return !!status.showthemes;
    }
    return true;
}

// applyShowThemes hides or shows the Theme Selector. With the themes hidden
// there is no way to pick one, so the current theme falls back to the default -
// the same thing leaving advanced mode does with the advanced-only All theme -
// and the Quad presets come from that theme's directory.
function applyShowThemes(shouldLoadPresets = true) {
    const selector = document.getElementById('theme-selector');
    if (selector) {
        selector.classList.toggle('hidden', !UIState.showThemes);
    }
    if (UIState.showThemes || UIState.currentTheme === defaultThemeDir) return;

    UIState.setTheme(defaultThemeDir);
    updateThemeButtons();
    if (shouldLoadPresets && UIState.currentCategory === 'quad' && !UIState.showingParams) {
        loadPresets();
    }
}

async function selectTheme(dir) {
    if (dir === UIState.currentTheme) return;
    UIState.setTheme(dir);
    updateThemeButtons();
    // Refresh the Quad preset grid so it reflects the new theme's directory.
    if (UIState.currentCategory === 'quad' && !UIState.showingParams) {
        await loadPresets();
    }
}

function updateThemeButtons() {
    document.querySelectorAll('#theme-selector .theme-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.theme === UIState.currentTheme);
    });
}

async function startSpacePalette() {
    await stopStepperQuietly();
    UIState.setActiveAdventure('space');
    updateRitualNav();
    document.getElementById('sigil-screen').classList.add('hidden');
    document.getElementById('main-container').classList.remove('hidden');
    setAdvancedMode(UIState.advancedMode, false);
    await refreshStepperStatus();
    await loadPresets();
    await syncAttractStateFromEngine();
}

async function showSigilSequencer() {
    if (!await clearPatchPreview()) return;
    UIState.setActiveAdventure('sigil');
    updateRitualNav();
    hideAttract();
    hideHelp();
    document.getElementById('main-container').classList.add('hidden');
    document.getElementById('title-bar').classList.add('hidden');
    document.getElementById('category-tabs').classList.add('hidden');
    document.getElementById('patch-selector').classList.add('hidden');
    document.getElementById('sigil-screen').classList.remove('hidden');
    await API.stepperPlay().catch(err => {
        console.error('Failed to start stepper playback:', err);
        showToast('Failed to start sequencer playback');
    });
    await setStepperDefaults();
}

// setCurrentParam sets a parameter according to the current category/patch
// selection: global params via the global API, '*' fans out to all patches,
// otherwise just the selected patch.
function setCurrentParam(paramName, valueStr) {
    if (UIState.currentCategory === 'global') return API.setGlobalParam(paramName, valueStr);
    const targets = UIState.currentPatch === '*' ? patchNames : [UIState.currentPatch];
    return trackPatchWrite(async () => {
        for (const patch of targets) await API.setPatchParam(patch, paramName, valueStr);
    });
}

const pendingPatchWrites = new Set();

async function trackPatchWrite(write) {
    const pending = write();
    pendingPatchWrites.add(pending);
    try {
        return await pending;
    } finally {
        pendingPatchWrites.delete(pending);
    }
}

// parseParamLines parses the "name=value\n" format returned by the
// getparams APIs into a plain name->value object.
function parseParamLines(str) {
    const map = {};
    for (const line of str.split('\n')) {
        const eqIdx = line.indexOf('=');
        if (eqIdx > 0) {
            map[line.substring(0, eqIdx)] = line.substring(eqIdx + 1);
        }
    }
    return map;
}

// clearMixedBadge removes a row's "mixed" badge after a successful set:
// in all-patches mode a set fans out to every patch, so the values agree
// again from that point on.
function clearMixedBadge(row) {
    const badge = row.querySelector('.param-mixed');
    if (badge) {
        badge.remove();
    }
}

// escapeHtml makes a server-derived string safe to interpolate into HTML
// markup or attribute values (param names/values, preset names, errors).
function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// gridLoadToken guards #preset-grid against stale async loads: rapid tab or
// view switching starts a new load, and any earlier in-flight load discovers
// its token is outdated and drops its result instead of overwriting.
let gridLoadToken = 0;
const listScrollPositions = new Map();
let renderedList = null;

// Track the rendered list's identity rather than UIState, which navigation
// changes before it requests the next list. Loading/error placeholders must
// not overwrite the position of the last real list.
function rememberListPosition() {
    if (renderedList) {
        listScrollPositions.set(renderedList.key, renderedList.element.scrollTop);
    }
    renderedList = null;
}

function restoreListPosition(key, element) {
    element.scrollTop = listScrollPositions.get(key) || 0;
    renderedList = { key, element };
}

async function loadPresets() {
    const grid = document.getElementById('preset-grid');
    rememberListPosition();
    const category = UIState.currentCategory;
    const savedCategory = UIState.savedCategory(category);
    const token = ++gridLoadToken;
    grid.classList.add('grid-mode');
    grid.innerHTML = '<div class="loading">Loading...</div>';

    try {
        const list = await API.getSavedList(savedCategory);
        if (token !== gridLoadToken) return; // a newer load owns the grid

        const presets = savedPresetNamesFromList(list);
        if (presets.length === 0) {
            grid.innerHTML = '<div class="loading">No presets found</div>';
            return;
        }

        const html = presets.map(name => {
            const display = escapeHtml(name).replace(/_/g, '<br>').replace(/^(<br>)+/, '').replace(/(<br>)+$/, '');
            return `<button class="preset-btn" data-name="${escapeHtml(name)}">${display}</button>`;
        }).join('');

        grid.innerHTML = html;

        grid.querySelectorAll('.preset-btn').forEach(bindPresetButton);
        updatePresetButtons();
        restoreListPosition(`presets:${savedCategory}`, grid);
    } catch (e) {
        if (token !== gridLoadToken) return;
        grid.innerHTML = `<div class="error">${escapeHtml(e.message)}</div>`;
    }
}

function savedPresetNamesFromList(list) {
    let presets;
    if (Array.isArray(list)) {
        presets = list.map(p => {
            const dotIdx = p.indexOf('.');
            return dotIdx >= 0 ? p.substring(dotIdx + 1) : p;
        });
    } else {
        presets = String(list || '').split('\n');
    }

    presets = presets.map(p => p.trim().replace(/\r/g, '')).filter(p => p && !p.startsWith('_') && !p.startsWith('{'));
    presets.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    return presets;
}

// Keep the second click and the action menu from replacing a Patch save prompt.
// A clean Patch can still be loaded on the first click and managed on double-click.
function bindPresetButton(btn) {
    const name = btn.dataset.name;
    const isPatchPreset = UIState.currentCategory === 'patch';
    let firstClick;
    btn.addEventListener('click', event => {
        if (isPatchPreset && event.detail > 1) return;
        firstClick = loadPreset(name);
    });
    btn.addEventListener('dblclick', async () => {
        if (isPatchPreset && (!await firstClick || !btn.isConnected)) return;
        if (presetActionsAvailable()) await handlePresetActions(name);
    });
}

// presetActionsAvailable reports whether the double-click preset action menu
// should be offered. It's an advanced-mode editing affordance of the pro,
// pro2, and goat front pages.
function presetActionsAvailable() {
    return UIState.initialPage !== 'bss' && UIState.advancedMode;
}

// presetActionItems builds the action menu for the current category. Save As,
// Rename, and Delete apply everywhere; Copy/Move (between themes) only make sense for quad.
// In the All view (the master), Move is omitted since a preset can't be removed
// from All — it always shows every master preset.
function presetActionItems() {
    const items = [{ id: 'save-as', label: 'Save As…' }];
    if (UIState.currentCategory === 'quad' && themeDestinations().length) {
        items.push({ id: 'copy', label: 'Copy to Theme…' });
        if (!currentThemeIsMasterView()) {
            items.push({ id: 'move', label: 'Move to Theme…' });
        }
    }
    items.push({ id: 'rename', label: 'Rename…' });
    items.push({ id: 'delete', label: 'Delete', danger: true });
    return items;
}

// themeDestinations are the themes a preset can be copied/moved into: curated
// themes other than the current one. The master-view All theme is excluded
// since its contents are automatic.
function themeDestinations() {
    return themes.filter(theme => theme.dir !== UIState.currentTheme && !theme.masterView);
}

function currentThemeIsMasterView() {
    const theme = themeForDir(UIState.currentTheme);
    return !!(theme && theme.masterView);
}

async function handlePresetActions(name) {
    const action = await showActionMenu({ title: name, items: presetActionItems() });
    if (action === 'save-as') {
        await handleSaveAs(name);
    } else if (action === 'copy') {
        await copyPresetToTheme(name);
    } else if (action === 'move') {
        await movePresetToTheme(name);
    } else if (action === 'rename') {
        await renamePreset(name);
    } else if (action === 'delete') {
        await deletePreset(name);
    }
}

// pickTargetTheme asks which theme to copy/move a preset into and returns the
// chosen theme directory, or null if cancelled. The current theme is excluded.
async function pickTargetTheme(verb, name) {
    const destinations = themeDestinations();
    if (!destinations.length) return null;
    return showActionMenu({
        title: `${verb} "${name}" to…`,
        items: destinations.map(theme => ({ id: theme.dir, label: theme.name }))
    });
}

async function copyPresetToTheme(name) {
    const targetDir = await pickTargetTheme('Copy', name);
    if (!targetDir) return;
    try {
        await API.copySaved(UIState.currentTheme, name, targetDir);
        showToast(`Copied "${name}" to ${themeNameForDir(targetDir)}`);
    } catch (err) {
        console.error('Copy failed:', err);
        showToast('Copy failed: ' + err.message);
    }
}

async function movePresetToTheme(name) {
    const targetDir = await pickTargetTheme('Move', name);
    if (!targetDir) return;
    try {
        await API.moveSaved(UIState.currentTheme, name, targetDir);
        forgetPresetSelection(name);
        await loadPresets();
        showToast(`Moved "${name}" to ${themeNameForDir(targetDir)}`);
    } catch (err) {
        console.error('Move failed:', err);
        showToast('Move failed: ' + err.message);
    }
}

async function renamePreset(name) {
    try {
        const newName = await showVirtualKeyboard({
            title: `Rename ${saveAsCategoryLabel()}`,
            initialValue: name,
            actionLabel: 'Rename',
            choices: [],
            validate: presetFilenameValidationError,
            normalize: normalizePresetFilename
        });
        if (!newName || newName === name) return;
        await API.renameSaved(UIState.savedCategory(UIState.currentCategory), name, newName);
        if (UIState.selectedPresets.get(UIState.presetKey()) === name) {
            UIState.selectedPresets.set(UIState.presetKey(), newName);
        }
        await loadPresets();
    } catch (err) {
        if (err && err.cancelled) return;
        console.error('Rename failed:', err);
        showToast('Rename failed: ' + err.message);
    }
}

async function deletePreset(name) {
    const confirmed = await showActionMenu({
        title: `Delete "${name}"?`,
        items: [{ id: 'delete', label: 'Delete', danger: true }]
    });
    if (confirmed !== 'delete') return;
    try {
        await API.removeSaved(UIState.savedCategory(UIState.currentCategory), name);
        forgetPresetSelection(name);
        await loadPresets();
    } catch (err) {
        console.error('Delete failed:', err);
        showToast('Delete failed: ' + err.message);
    }
}

function forgetPresetSelection(name) {
    if (UIState.selectedPresets.get(UIState.presetKey()) === name) {
        UIState.selectedPresets.delete(UIState.presetKey());
    }
}

function themeNameForDir(dir) {
    const theme = themes.find(t => t.dir === dir);
    return theme ? theme.name : dir;
}

async function stopStepperQuietly() {
    try {
        await API.stepperStop();
    } catch (e) { /* Stepper may be unavailable during startup */ }
    await Promise.all(patchNames.map(patch =>
        API.stepperSetRecord(patch, false).catch(err => console.error(`Failed to disable stepper recording for ${patch}:`, err))
    ));
}

async function setStepperDefaults() {
    await Promise.all(patchNames.flatMap(patch => [
        API.stepperSetRecord(patch, true).catch(err => console.error(`Failed to enable stepper recording for ${patch}:`, err)),
        API.stepperSetRoute(patch, Routes.samples).catch(err => console.error(`Failed to set stepper route for ${patch}:`, err))
    ]));
}

function setupSigilSequencer() {
    const sequencer = document.getElementById('sigil-sequencer');
    let html = '<div class="stepper-position" id="stepper-position">';
    for (let step = 0; step < stepperNumSteps; step++) {
        html += `<div class="stepper-position-cell" data-step="${step}"></div>`;
    }
    html += '</div>';
    for (let row = 0; row < 4; row++) {
        const label = String.fromCharCode(65 + row);
        html += `<section class="sigil-row" data-row="${row}">`;
        html += '<div class="sigil-row-controls">';
        html += `<div class="sigil-row-label">${label}</div>`;
        html += '<button class="sigil-control sigil-clear" data-action="clear">Clear</button>';
        html += '<select class="sigil-route" aria-label="MIDI route">';
        for (const route of [Routes.samples, Routes.off, Routes.bidule, Routes.both]) {
            html += `<option value="${route}">${routeLabel(route)}</option>`;
        }
        html += '</select>';
        html += '</div>';
        html += '<div class="sigil-steps">';
        for (let step = 0; step < stepperNumSteps; step++) {
            html += `<button class="sigil-step" data-step="${step}" aria-label="Row ${label} step ${step + 1}">${step + 1}</button>`;
        }
        html += '</div>';
        html += '</section>';
    }
    sequencer.innerHTML = html;

    sequencer.addEventListener('click', async (e) => {
        const step = e.target.closest('.sigil-step');
        if (step) {
            const row = step.closest('.sigil-row');
            const patch = row.dataset.patch;
            try {
                await API.stepperToggle(patch, Number(step.dataset.step));
                await refreshStepperStatus();
            } catch (err) {
                console.error('Failed to toggle step:', err);
                showToast('Failed to toggle step');
            }
            return;
        }

        const control = e.target.closest('.sigil-control');
        if (!control) return;

        const row = control.closest('.sigil-row');
        const patch = row.dataset.patch;
        if (control.dataset.action === 'clear') {
            try {
                await API.stepperClear(patch);
                await refreshStepperStatus();
            } catch (err) {
                console.error('Failed to clear stepper track:', err);
                showToast('Failed to clear track');
            }
        }
    });

    sequencer.querySelectorAll('.sigil-row').forEach(row => {
        const label = String.fromCharCode(65 + Number(row.dataset.row));
        row.dataset.patch = label;
    });

    sequencer.querySelectorAll('.sigil-route').forEach(select => {
        select.addEventListener('change', async () => {
            const row = select.closest('.sigil-row');
            try {
                await API.stepperSetRoute(row.dataset.patch, select.value);
                await refreshStepperStatus();
            } catch (err) {
                console.error('Failed to set stepper route:', err);
                showToast('Failed to set route');
            }
        });
    });

}

function setupPalettePads() {
    const stage = document.getElementById('palette-pad-stage');
    if (!stage) return;
    stage.addEventListener('click', (e) => {
        const pad = e.target.closest('.palette-pad');
        if (!pad) return;
        const patch = pad.dataset.pad;
        const route = pad.dataset.route === Routes.samples ? Routes.bidule : Routes.samples;
        updatePalettePadRoute(patch, route);
        API.stepperSetRoute(patch, route)
            .then(() => refreshStepperStatus())
            .catch(err => {
                console.error('Failed to set palette pad route:', err);
                showToast('Failed to change pad mode');
                refreshStepperStatus().catch(() => updatePalettePadRoute(patch, pad.dataset.route || Routes.samples));
            });
    });
}

function setupSamplePlaybackControls() {
    const quant = document.getElementById('sample-playback-quant');
    const words = document.getElementById('sample-playback-words');
    const newSet = document.getElementById('sample-playback-newset');
    if (!quant) return;

    const indexForQuant = (value) => {
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return 2;
        let bestIndex = 0;
        let bestDistance = Infinity;
        samplePlaybackQuantValues.forEach((candidate, index) => {
            const distance = Math.abs(candidate - numeric);
            if (distance < bestDistance) {
                bestIndex = index;
                bestDistance = distance;
            }
        });
        return bestIndex;
    };
    const setFromValue = (value) => {
        quant.value = String(samplePlaybackQuantValues[indexForQuant(value)]);
    };

    API.call('global.get', { name: 'global.sampleplaybackquant' })
        .then(setFromValue)
        .catch(() => setFromValue(0.5));

    const sendQuant = () => {
        const index = indexForQuant(quant.value);
        quant.value = String(samplePlaybackQuantValues[index]);
        API.setGlobalParam('global.sampleplaybackquant', String(samplePlaybackQuantValues[index]))
            .catch(err => {
                console.error('Failed to set sample playback quantize:', err);
                showToast('Failed to set quantize');
            });
    };

    quant.addEventListener('change', sendQuant);

    if (words) {
        const clampWords = (value) => {
            const numeric = Math.round(Number(value));
            if (!Number.isFinite(numeric)) return 2;
            return Math.max(1, Math.min(16, numeric));
        };
        API.call('global.get', { name: 'global.sampleplaybackwords' })
            .then(value => {
                words.value = String(clampWords(value));
            })
            .catch(() => {
                words.value = '2';
            });
        words.addEventListener('change', async () => {
            const selected = clampWords(words.value);
            words.value = String(selected);
            words.disabled = true;
            if (newSet) {
                newSet.disabled = true;
                newSet.textContent = 'Busy';
            }
            try {
                await API.setGlobalParam('global.sampleplaybackwords', String(selected));
                await refreshStepperStatus();
                if (newSet) {
                    newSet.textContent = 'Ready';
                    setTimeout(() => {
                        if (newSet.textContent === 'Ready') newSet.textContent = 'Receive New Words';
                    }, 1200);
                }
            } catch (err) {
                console.error('Failed to set sample playback word count:', err);
                if (newSet) newSet.textContent = 'Error';
            } finally {
                words.disabled = false;
                if (newSet) newSet.disabled = false;
            }
        });
    }

    if (newSet) {
        const newSetLabel = 'Receive New Words';
        newSet.addEventListener('click', async () => {
            newSet.disabled = true;
            newSet.textContent = 'Busy';
            const busyStartedAt = performance.now();
            try {
                await API.reloadSamplePlaybackSet();
                await refreshStepperStatus();
                const remainingBusyMs = Math.max(0, 1000 - (performance.now() - busyStartedAt));
                if (remainingBusyMs > 0) {
                    await new Promise(resolve => setTimeout(resolve, remainingBusyMs));
                }
            } catch (err) {
                console.error('Failed to load new sample playback set:', err);
                newSet.textContent = 'Error';
                setTimeout(() => {
                    if (newSet.textContent === 'Error') newSet.textContent = newSetLabel;
                }, 2200);
                return;
            } finally {
                newSet.disabled = false;
            }
            newSet.textContent = 'Ready';
            setTimeout(() => {
                if (newSet.textContent === 'Ready') newSet.textContent = newSetLabel;
            }, 1200);
        });
    }
}

function setupTempoControl() {
    const slider = document.getElementById('tempo-slider');
    const value = document.getElementById('tempo-value');
    if (!slider || !value) return;

    let tempoTimer = null;
    const updateDisplay = () => {
        const bpm = Number(slider.value) || 120;
        value.textContent = `${bpm} BPM`;
    };
    const sendTempo = () => {
        updateDisplay();
        clearTimeout(tempoTimer);
        tempoTimer = setTimeout(async () => {
            const bpm = Number(slider.value) || 120;
            const factor = bpm / 120;
            try {
                await API.setTempoFactor(factor.toFixed(4));
                await refreshStepperStatus();
            } catch (err) {
                console.error('Failed to set tempo:', err);
                showToast('Failed to set tempo');
            }
        }, 80);
    };

    updateDisplay();
    slider.addEventListener('input', sendTempo);
    slider.addEventListener('change', sendTempo);
}

function handleStepperStatus(status) {
    if (!UIState.wantsStepperStatus()) return;
    if (!status || !status.tracks) return;

    syncStepperTiming(status);
    renderStepperIndicator();

    for (const patch of patchNames) {
        const track = status.tracks[patch];
        if (!track) continue;
        updatePalettePadRoute(patch, track.route || initialPageDefaultRoute(UIState.initialPage));
        const row = document.querySelector(`.sigil-row[data-patch="${patch}"]`);
        if (!row) continue;
        const route = row.querySelector('.sigil-route');
        if (route && route.value !== track.route) {
            route.value = track.route || initialPageDefaultRoute(UIState.initialPage);
        }
        row.querySelectorAll('.sigil-step').forEach(btn => {
            const step = Number(btn.dataset.step);
            const events = track.steps && track.steps[step] ? track.steps[step] : [];
            btn.classList.toggle('active', events.length > 0);
            btn.dataset.count = String(events.length);
        });
    }
}

async function refreshStepperStatus() {
    if (!UIState.wantsStepperStatus()) return;
    try {
        const snapshot = await requestUISnapshot();
        if (snapshot && snapshot.stepper) handleStepperStatus(snapshot.stepper);
    } catch (err) {
        // User-triggered refreshes may race engine startup; UI push events will catch up.
    }
}

function syncStepperTiming(status) {
    UIState.syncStepperTiming(status);
}

async function loadParams({ keepVisible = false } = {}) {
    const grid = document.getElementById('preset-grid');
    const category = UIState.currentCategory;
    const token = ++gridLoadToken;
    const algorithmVersion = randAlgorithmVersion;
    const levelVersion = randLevelVersion;
    if (!keepVisible) {
        rememberListPosition();
        grid.classList.remove('grid-mode');
        grid.innerHTML = '<div class="loading">Loading parameters...</div>';
    }

    try {
        // Load paramdefs and paramenums if not cached (for string param dropdowns)
        if (!UIState.paramDefs) {
            UIState.paramDefs = await API.getParamDefsJson();
        }
        if (!UIState.paramEnums) {
            UIState.paramEnums = await API.getParamEnums();
        }

        // Get parameter values - use different API for global vs patch categories
        let paramsStr;
        // In all-patches mode, maps param name -> "A: v  B: v ..." for params
        // where the four patches disagree; null otherwise. Rendered as a
        // "mixed" badge so the displayed value (patch A's) can't silently
        // hide a different value on another patch.
        let mixedValues = null;
        if (UIState.currentCategory === 'global') {
            paramsStr = await API.getGlobalParams('global.');
        } else if (UIState.currentPatch === '*') {
            const all = await Promise.all(
                patchNames.map(p => API.getPatchParams(p, UIState.currentCategory)));
            paramsStr = all[0];
            const perPatch = all.map(parseParamLines);
            mixedValues = {};
            for (const name of Object.keys(perPatch[0])) {
                if (perPatch.some(m => m[name] !== perPatch[0][name])) {
                    mixedValues[name] = patchNames
                        .map((p, i) => `${p}: ${perPatch[i][name]}`).join('   ');
                }
            }
        } else {
            paramsStr = await API.getPatchParams(UIState.currentPatch, UIState.currentCategory);
        }

        if (token !== gridLoadToken) return; // a newer load owns the grid

        // Parse "name=value\n" format
        const lines = paramsStr.split('\n').filter(l => l.trim());
        if (lines.length === 0) {
            rememberListPosition();
            grid.innerHTML = paramHeaderHtml({ includeSaveAs: true }) +
                '<div class="param-list"><div class="loading">No parameters found</div></div>';
            setupParamHeaderButtons();
            restoreListPosition(`params:${category}`, grid.querySelector('.param-list'));
            return;
        }

        await Promise.allSettled([...pendingRandSettings.values()]);
        if (token !== gridLoadToken) return;
        const [randSettings, interestParams] = await Promise.all([
            API.getParamRandSettings(category).catch(err => {
                console.error('Could not load Rand settings:', err);
                return {};
            }),
            category === 'global' ? paramsStr : API.getGlobalParams('global.interest').catch(err => {
                console.error('Could not load Rand Seek settings:', err);
                return '';
            })
        ]);
        if (token !== gridLoadToken) return;
        const interest = parseParamLines(interestParams);
        const algorithm = interest[algorithmParam];
        if (algorithm && algorithmVersion === randAlgorithmVersion && !algorithmWrite) randAlgorithm = algorithm;
        const level = Number(interest[levelParam]);
        if (Number.isFinite(level) && levelVersion === randLevelVersion && !levelWrite) {
            randLevel = savedRandLevel = level;
        }

        // Parse into array of {name, value}
        let params = lines.map(line => {
            const eqIdx = line.indexOf('=');
            if (eqIdx < 0) return null;
            return {
                name: line.substring(0, eqIdx),
                value: line.substring(eqIdx + 1)
            };
        }).filter(p => p);

        // Sort by name
        params.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

        // For effect category, filter out sub-params of disabled effects
        if (UIState.currentCategory === 'effect') {
            // Find which effects are enabled (boolean params without ":" that are "true")
            const enabledEffects = new Set();
            for (const p of params) {
                if (!p.name.includes(':') && p.value === 'true') {
                    enabledEffects.add(p.name);
                }
            }
            // Filter: show all main params (no ":"), only show sub-params if parent is enabled
            params = params.filter(p => {
                if (!p.name.includes(':')) return true; // Always show main effect toggle
                const parentName = p.name.split(':')[0];
                return enabledEffects.has(parentName);
            });
        }

        // Build parameter list HTML
        let html = paramHeaderHtml({ includeInitRand: true, includeSaveAs: true });
        html += '<div class="param-list">';

        for (const p of params) {
            const isNumeric = !isNaN(parseFloat(p.value));
            const isBool = p.value === 'true' || p.value === 'false';
            const isMainEffectBool = UIState.currentCategory === 'effect' && isBool && !p.name.includes(':');
            const isEffectSubParam = UIState.currentCategory === 'effect' && p.name.includes(':');

            let rowClass = 'param-row';
            if (isEffectSubParam) rowClass += ' effect-sub-param';
            html += `<div class="${rowClass}" data-param="${escapeHtml(p.name)}">`;

            // In all-patches mode, flag params whose values differ between
            // patches; the tooltip shows each patch's value.
            let mixedBadge = '';
            if (mixedValues && mixedValues[p.name] !== undefined) {
                mixedBadge = `<span class="param-mixed" title="${escapeHtml(mixedValues[p.name])}">mixed</span>`;
            }

            if (isMainEffectBool) {
                // Main effect toggle: single wide button with +/- and name
                const isEnabled = p.value === 'true';
                const btnClass = isEnabled ? 'effect-toggle-enabled' : 'effect-toggle-disabled';
                const symbol = isEnabled ? '-' : '+';
                html += paramRandButton(p.name, randSettings[p.name]);
                html += `<button class="param-ctrl effect-toggle ${btnClass}" data-action="toggle">`;
                html += `<span class="effect-symbol">${symbol}</span>`;
                html += `<span class="effect-label">${escapeHtml(p.name)}${mixedBadge}</span>`;
                html += `</button>`;
                html += `<span class="param-value" style="display:none">${escapeHtml(p.value)}</span>`;
                html += `<span class="param-controls"></span>`;
            } else {
                html += `<span class="param-name">${escapeHtml(p.name)}${mixedBadge}</span>`;
                html += paramRandButton(p.name, randSettings[p.name]);
                // Use slider for numeric params in effect sub-params, visual, sound, misc
                const isFloat = isNumeric && p.value.includes('.');
                const isInt = isNumeric && !p.value.includes('.');
                const sliderCategory = isEffectSubParam || UIState.currentCategory === 'visual' || UIState.currentCategory === 'sound' || UIState.currentCategory === 'misc' || UIState.currentCategory === 'global';

                // For bool params in slider categories, use Enabled/Disabled button
                if (sliderCategory && isBool) {
                    const isEnabled = p.value === 'true';
                    const btnClass = isEnabled ? 'bool-toggle-enabled' : 'bool-toggle-disabled';
                    const btnLabel = isEnabled ? 'Enabled' : 'Disabled';
                    html += `<span class="param-value" style="display:none">${escapeHtml(p.value)}</span>`;
                    html += `<span class="param-controls">`;
                    html += `<button class="param-ctrl bool-toggle ${btnClass}" data-action="toggle">${btnLabel}</button>`;
                    html += `</span>`;
                } else {
                    // Check if this is a string param with enum values
                    const isString = !isNumeric && !isBool;
                    let enumValues = null;
                    let enumName = null;
                    if (isString && UIState.paramDefs && UIState.paramEnums) {
                        // Look up the param definition to get the enum name from "min" field
                        const paramDef = UIState.paramDefs[p.name];
                        if (paramDef && paramDef.valuetype === 'string' && paramDef.min) {
                            enumName = paramDef.min;
                            if (UIState.paramEnums[enumName]) {
                                enumValues = UIState.paramEnums[enumName];
                            }
                        }
                    }

                    if (enumValues && enumValues.length > 0) {
                        // String param with enum - show dropdown. A current
                        // value that isn't in the list (a preset naming a
                        // directory that's since been removed, say) is added
                        // so the dropdown can't display a different value
                        // than the one actually set.
                        if (!enumValues.includes(p.value)) {
                            enumValues = [p.value, ...enumValues];
                        }
                        html += `<span class="param-value" style="display:none">${escapeHtml(p.value)}</span>`;
                        html += '<span class="param-controls">';
                        html += `<select class="param-select">`;
                        for (const opt of enumValues) {
                            const selected = opt === p.value ? ' selected' : '';
                            html += `<option value="${escapeHtml(opt)}"${selected}>${escapeHtml(opt) || '(empty)'}</option>`;
                        }
                        html += `</select>`;
                        html += '</span>';
                    } else if (isString) {
                        // String param without enum - show text input
                        const escaped = escapeHtml(p.value);
                        html += `<span class="param-value" style="display:none">${escapeHtml(p.value)}</span>`;
                        html += '<span class="param-controls">';
                        html += `<input type="text" class="param-text" value="${escaped}" data-original="${escaped}">`;
                        html += '</span>';
                    } else {
                        html += `<span class="param-value">${escapeHtml(p.value)}</span>`;
                        html += '<span class="param-controls">';
                        const paramDef = UIState.paramDefs ? UIState.paramDefs[p.name] : null;
                        if (sliderCategory && isFloat) {
                            const val = parseFloat(p.value);
                            const sMin = paramDef && paramDef.min !== undefined ? parseFloat(paramDef.min) : 0;
                            const sMax = paramDef && paramDef.max !== undefined ? parseFloat(paramDef.max) : 1;
                            const range = sMax - sMin;
                            const step = range > 0 ? Math.max(range / 1000, 0.001) : 0.01;
                            html += `<input type="range" class="param-slider" min="${sMin}" max="${sMax}" step="${step}" value="${val}">`;
                        } else if (sliderCategory && isInt) {
                            const val = parseInt(p.value);
                            const sMin = paramDef && paramDef.min !== undefined ? parseInt(paramDef.min) : 0;
                            const sMax = paramDef && paramDef.max !== undefined ? parseInt(paramDef.max) : 127;
                            html += `<input type="range" class="param-slider param-slider-int" min="${sMin}" max="${sMax}" step="1" value="${val}">`;
                        } else if (isNumeric) {
                            html += `<button class="param-ctrl" data-action="dec2">--</button>`;
                            html += `<button class="param-ctrl" data-action="dec">-</button>`;
                            html += `<button class="param-ctrl" data-action="inc">+</button>`;
                            html += `<button class="param-ctrl" data-action="inc2">++</button>`;
                        } else if (isBool) {
                            html += `<button class="param-ctrl param-toggle" data-action="toggle">toggle</button>`;
                        }
                        html += '</span>';
                    }
                }
            }
            html += '</div>';
        }
        html += '</div>';

        rememberListPosition();
        grid.innerHTML = html;

        // Setup event handlers for controls
        setupParamControls();
        setupParamHeaderButtons();
        restoreListPosition(`params:${category}`, grid.querySelector('.param-list'));
    } catch (e) {
        if (token !== gridLoadToken) return;
        if (keepVisible) showToast('Could not refresh parameters: ' + e.message);
        else grid.innerHTML = `<div class="error">${escapeHtml(e.message)}</div>`;
    }
}

// Parameter categories with space for Rand's evaluation readout.
const interestCategories = ['misc', 'sound', 'visual', 'effect'];
const algorithmParam = 'global.interestalgorithm';
let randAlgorithm = '';
let randAlgorithmVersion = 0;
let algorithmWrite = null;
const levelParam = 'global.interestlevel';
let randLevel = null;
let savedRandLevel = null;
let randLevelVersion = 0;
let levelWrite = null;

function syncRandLevel() {
    const output = document.getElementById('rand-level-value');
    if (output) output.textContent = randLevel == null ? '—' : randLevel.toFixed(3);
    for (const slider of document.querySelectorAll(`#rand-level, .param-row[data-param="${levelParam}"] .param-slider`)) {
        slider.disabled = randLevel == null;
        if (slider.disabled) continue;
        slider.value = String(randLevel);
        const label = slider.closest('.param-row')?.querySelector('.param-value');
        if (label) label.textContent = randLevel.toFixed(3);
    }
}

// Keep dragging responsive while serializing writes. Intermediate values
// are superseded by the latest position if the engine is still saving.
async function saveRandLevel() {
    try {
        while (randLevel !== savedRandLevel) {
            const value = randLevel;
            await API.setGlobalParam(levelParam, value.toFixed(3));
            savedRandLevel = value;
        }
    } catch (err) {
        randLevel = savedRandLevel;
        syncRandLevel();
        showToast('Could not set interest level: ' + err.message);
    } finally {
        randLevelVersion++;
        levelWrite = null;
    }
}

function changeRandLevel(value) {
    const next = Number(value);
    if (!Number.isFinite(next) || next === randLevel) return;
    randLevel = next;
    randLevelVersion++;
    syncRandLevel();
    if (!levelWrite) levelWrite = saveRandLevel();
    return levelWrite;
}

// The header and the Global parameter row edit the same engine setting.
function syncRandAlgorithm(value) {
    const controls = document.querySelectorAll(`#rand-algorithm, .param-row[data-param="${algorithmParam}"] .param-select`);
    for (const select of controls) {
        select.disabled = !!algorithmWrite;
        if (value) select.value = value;
        const hidden = select.closest('.param-row')?.querySelector('.param-value');
        if (hidden) hidden.textContent = select.value;
    }
}

async function changeRandAlgorithm(value) {
    if (algorithmWrite || value === randAlgorithm) return;
    // Invalidate the old score, including an evaluation still waiting for its ID.
    randAlgorithmVersion++;
    if (randRun?.evaluation) {
        cancelRandEvaluation(randRun.evaluation);
        randRun.evaluation = null;
    }
    setInterestReadout('', '', UIState.currentCategory);
    algorithmWrite = API.setGlobalParam(algorithmParam, value);
    syncRandAlgorithm(value);
    try {
        await algorithmWrite;
        randAlgorithm = value;
    } catch (err) {
        showToast('Could not change Rand algorithm: ' + err.message);
    } finally {
        algorithmWrite = null;
        randAlgorithmVersion++;
        syncRandAlgorithm(randAlgorithm);
    }
}

// Init/Rand only make sense where there are params to act on; Save As is
// offered even on the categories with none (Quad, Patch), since it saves
// the current state rather than anything shown in the list.
function paramHeaderHtml({ includeInitRand = false, includeSaveAs = false } = {}) {
    let html = '<div class="param-header">';
    if (includeInitRand) {
        html += '<button class="param-header-btn" id="btn-param-init">Init</button>';
        html += `<button class="param-header-btn" id="btn-param-rand-seek" aria-pressed="${isRandSeeking()}">Rand Seek</button>`;
        html += '<button class="param-header-btn" id="btn-param-rand-one">Rand One</button>';
        html += '<div class="rand-settings">';
        const choices = UIState.paramEnums?.interestalgorithm;
        if (choices?.length) {
            html += '<select id="rand-algorithm" class="param-select" aria-label="Rand Seek algorithm" title="Rand Seek algorithm for Visual and Effect">';
            if (!choices.includes(randAlgorithm)) html += '<option disabled selected>Algorithm</option>';
            for (const choice of choices) {
                html += `<option value="${escapeHtml(choice)}"${choice === randAlgorithm ? ' selected' : ''}>${escapeHtml(choice)}</option>`;
            }
            html += '</select>';
        }
        html += '<div class="rand-level"><label for="rand-level">Level</label>' +
            '<input id="rand-level" type="range" min="0" max="1" step="0.001" aria-label="Rand Seek interest level" title="Minimum score for Rand Seek">' +
            '<output id="rand-level-value" for="rand-level"></output></div></div>';
    }
    if (includeSaveAs) {
        html += '<button class="param-header-btn" id="btn-param-saveas">Save As</button>';
    }
    if (includeInitRand && interestCategories.includes(UIState.currentCategory)) {
        // Filled in by doRand as automatic evaluations complete;
        // re-rendered from module state so params-view reloads don't
        // lose the number.
        const showReadout = interestReadout.category === UIState.currentCategory;
        const readoutCls = showReadout && interestReadout.cls ? ' ' + interestReadout.cls : '';
        const readoutText = showReadout ? escapeHtml(interestReadout.text) : '';
        html += `<span class="interest-readout${readoutCls}" id="interest-readout" aria-live="polite">${readoutText}</span>`;
    }
    html += '</div>';
    return html;
}

const pendingRandSettings = new Map();

function randButtonTitle(enabled) {
    return enabled ? 'Included in Rand' : 'Kept unchanged by Rand';
}

function paramRandButton(name, setting = {}) {
    const enabled = !!setting.enabled;
    const title = setting.available ? randButtonTitle(enabled) : 'No random values available';
    return `<button type="button" class="param-rand-toggle" aria-label="Include ${escapeHtml(name)} in Rand" ` +
        `title="${title}" aria-pressed="${enabled}"${setting.available ? '' : ' disabled'}>R</button>`;
}

async function toggleParamRand(button) {
    const name = button.closest('.param-row').dataset.param;
    if (pendingRandSettings.has(name)) return;
    const enabled = button.getAttribute('aria-pressed') !== 'true';
    stopRand({ showStatus: isRandSeeking() });
    button.disabled = true;
    const pending = API.setParamRand(name, enabled);
    pendingRandSettings.set(name, pending);
    try {
        await pending;
        for (const current of document.querySelectorAll('.param-rand-toggle')) {
            if (current.closest('.param-row').dataset.param !== name) continue;
            current.setAttribute('aria-pressed', String(enabled));
            current.title = randButtonTitle(enabled);
        }
    } catch (err) {
        showToast('Could not change Rand setting: ' + err.message);
    } finally {
        pendingRandSettings.delete(name);
        button.disabled = false;
    }
}

function setupParamControls() {
    document.querySelectorAll('.param-rand-toggle').forEach(button => {
        button.addEventListener('click', () => toggleParamRand(button));
    });
    // Increment/decrement buttons
    document.querySelectorAll('.param-ctrl').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const row = btn.closest('.param-row');
            const paramName = row.dataset.param;
            const valueEl = row.querySelector('.param-value');
            const currentValue = valueEl.textContent;
            const action = btn.dataset.action;

            let newValue;
            if (action === 'toggle') {
                newValue = currentValue === 'true' ? 'false' : 'true';
            } else {
                const num = parseFloat(currentValue);
                const isInt = Number.isInteger(num) && !currentValue.includes('.');
                let delta;
                if (action === 'dec2') delta = isInt ? -10 : -0.1;
                else if (action === 'dec') delta = isInt ? -1 : -0.01;
                else if (action === 'inc') delta = isInt ? 1 : 0.01;
                else if (action === 'inc2') delta = isInt ? 10 : 0.1;
                newValue = (num + delta).toFixed(isInt ? 0 : 3);
            }

            // Ensure value is a string
            const valueStr = String(newValue);


            try {
                await setCurrentParam(paramName, valueStr);
                valueEl.textContent = valueStr;
                clearMixedBadge(row);

                // Update bool toggle button label and class
                if (action === 'toggle' && btn.classList.contains('bool-toggle')) {
                    const isEnabled = valueStr === 'true';
                    btn.textContent = isEnabled ? 'Enabled' : 'Disabled';
                    btn.classList.remove('bool-toggle-enabled', 'bool-toggle-disabled');
                    btn.classList.add(isEnabled ? 'bool-toggle-enabled' : 'bool-toggle-disabled');
                }

                // Refresh list if toggling an effect boolean (affects sub-param visibility)
                if (UIState.currentCategory === 'effect' && action === 'toggle' && !paramName.includes(':')) {
                    await reloadParamsPreservingScroll();
                }
            } catch (err) {
                console.error('Failed to set param:', err);
                showToast(`Failed to set ${paramName}`);
            }
        });
    });

    // Slider inputs for numeric params
    document.querySelectorAll('.param-slider').forEach(slider => {
        slider.addEventListener('input', async (e) => {
            const row = slider.closest('.param-row');
            const paramName = row.dataset.param;
            const valueEl = row.querySelector('.param-value');
            const isInt = slider.classList.contains('param-slider-int');
            const valueStr = isInt ? String(parseInt(slider.value)) : parseFloat(slider.value).toFixed(3);
            if (paramName === levelParam) return changeRandLevel(valueStr);

            // Update display immediately
            valueEl.textContent = valueStr;

            try {
                await setCurrentParam(paramName, valueStr);
                clearMixedBadge(row);
            } catch (err) {
                console.error('Failed to set param:', err);
                showToast(`Failed to set ${paramName}`);
            }
        });
    });

    // Select dropdowns for string params with enums
    document.querySelectorAll('.param-row .param-select').forEach(select => {
        select.addEventListener('change', async (e) => {
            const row = select.closest('.param-row');
            const paramName = row.dataset.param;
            const valueEl = row.querySelector('.param-value');
            const valueStr = select.value;
            if (paramName === algorithmParam) return changeRandAlgorithm(valueStr);

            // Update hidden value element
            valueEl.textContent = valueStr;

            try {
                await setCurrentParam(paramName, valueStr);
                clearMixedBadge(row);
            } catch (err) {
                console.error('Failed to set param:', err);
                showToast(`Failed to set ${paramName}`);
            }
        });
    });

    // Text inputs for string params without enums - submit on Enter or on
    // leaving the field, cancel on Escape. Committing on blur matters
    // because every other control here saves as soon as it's touched, so a
    // typed value that only saved on Enter looked saved but wasn't.
    document.querySelectorAll('.param-text').forEach(input => {
        const commit = async (force) => {
            const valueStr = input.value;
            // Escape restores data-original before blurring, so an unchanged
            // value means there is nothing to save.
            if (!force && valueStr === input.dataset.original) return;

            const row = input.closest('.param-row');
            const valueEl = row.querySelector('.param-value');
            const paramName = row.dataset.param;

            try {
                await setCurrentParam(paramName, valueStr);
                // Update the displayed value and data-original only on
                // success, so a failed set doesn't show an unsaved value.
                valueEl.textContent = valueStr;
                input.dataset.original = valueStr;
                clearMixedBadge(row);
                // Brief visual feedback - flash the input
                input.style.backgroundColor = '#4a4';
                setTimeout(() => { input.style.backgroundColor = ''; }, 200);
            } catch (err) {
                console.error('Failed to set param:', err);
                input.style.backgroundColor = '#a44';
                setTimeout(() => { input.style.backgroundColor = ''; }, 200);
            }
        };

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                // Restore original value from data attribute
                e.preventDefault();
                input.value = input.dataset.original || '';
                input.blur();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                commit(true);
            }
        });

        input.addEventListener('blur', () => commit(false));
    });
}

// Parameter reloads use the same per-page scroll memory as navigation.
async function reloadParamsPreservingScroll() {
    await loadParams();
}

let randRun = null;
let randWrite = null;

function isRandSeeking() {
    return !!randRun?.seek && !randRun.cancelled;
}

function updateRandSeekButton() {
    document.getElementById('btn-param-rand-seek')?.setAttribute('aria-pressed', String(isRandSeeking()));
}

function cancelRandEvaluation(evaluation) {
    if (evaluation) {
        API.call('global.interest_cancel', { evaluation: String(evaluation) })
            .catch(err => console.error('Could not cancel Rand evaluation:', err));
    }
}

function stopRand({ showStatus = false, offerOnStop = false } = {}) {
    if (!randRun) return;
    // Navigation or another action can supersede a manual stop while
    // the current draw or the preset list is still arriving.
    randRun.offerOnStop = offerOnStop;
    if (randRun.cancelled) return;
    randRun.cancelled = true;
    cancelRandEvaluation(randRun.evaluation);
    randRun.evaluation = null;
    setInterestReadout(showStatus ? 'Seek stopped' : '', '', randRun.category);
    updateRandSeekButton();
}

// The readout's current content, kept in module state and re-rendered by
// paramHeaderHtml, so a params-view reload doesn't wipe the number.
let interestReadout = { text: '', cls: '', category: '' };

function setInterestReadout(text, cls, category) {
    interestReadout = { text, cls, category };
    const el = document.getElementById('interest-readout');
    if (el && UIState.currentCategory === category) {
        el.textContent = text;
        el.className = 'interest-readout' + (cls ? ' ' + cls : '');
    }
}

// fetchInterestScore returns the latest evaluation result as an object.
// API.call already parses JSON-shaped results; tolerate strings anyway.
async function fetchInterestScore() {
    const raw = await API.call('global.interest_score');
    return (typeof raw === 'string') ? JSON.parse(raw) : (raw || {});
}

async function waitForInterestResult(run) {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    // Notice quick rejections promptly. Keep the 30-second timeout for
    // slow displays and large Discovery libraries.
    for (let i = 0; i < 120; i++) {
        await sleep(250);
        if (run.cancelled || !run.evaluation) return null;
        let result;
        try {
            result = await fetchInterestScore();
        } catch (err) {
            continue;
        }
        if (String(result.evaluation) === String(run.evaluation)) return result;
    }
    return null;
}

// Changing the algorithm during a seek repeats the evaluation of the same
// settings. It does not consume another attempt or randomize the patch.
async function evaluateRandCandidate(run, patch, attempt) {
    const category = run.category;
    while (!run.cancelled) {
        await Promise.allSettled([algorithmWrite, levelWrite]);
        if (run.cancelled) return null;
        const version = randAlgorithmVersion;
        const algorithm = randAlgorithm || 'painting';
        setInterestReadout(`${algorithm}: evaluating (try ${attempt})`, '', category);
        const evaluation = await API.call('global.interest_eval', { patch, category });
        if (run.cancelled || version !== randAlgorithmVersion) {
            cancelRandEvaluation(evaluation);
            continue;
        }
        run.evaluation = evaluation;
        const result = evaluation ? await waitForInterestResult(run) : null;
        if (run.cancelled || version !== randAlgorithmVersion) continue;
        run.evaluation = null;
        if (result === null) {
            cancelRandEvaluation(evaluation);
            setInterestReadout(evaluation ? `${algorithm}: timed out` : 'Evaluation disabled', '', category);
            return null;
        }
        return result;
    }
    return null;
}

// How many Rands to try before giving up on reaching Interesting level.
const RAND_MAX_ATTEMPTS = 10;

async function doRand(seek) {
    if (seek && isRandSeeking()) {
        stopRand({ showStatus: true, offerOnStop: true });
        return;
    }
    stopRand();
    const category = UIState.currentCategory;
    const selectedPatch = UIState.currentPatch;
    const targets = selectedPatch === '*' ? patchNames : [selectedPatch];
    const evaluate = seek && (category === 'visual' || category === 'effect');
    const run = { seek, category, cancelled: false, evaluation: null };
    let appliedValues = {};
    randRun = run;
    updateRandSeekButton();
    setInterestReadout(evaluate ? 'Seeking…' : '', '', category);

    try {
        // A write already sent to the engine finishes before the next draw.
        if (randWrite) await Promise.allSettled([randWrite]);
        await Promise.all([...pendingRandSettings.values()]);
        await Promise.allSettled([algorithmWrite, levelWrite]);
        if (evaluate && !randAlgorithm) {
            const version = randAlgorithmVersion;
            const current = await API.call('global.get', { name: algorithmParam });
            if (version === randAlgorithmVersion) randAlgorithm = current || 'painting';
        }
        let algorithm = randAlgorithm;
        for (let attempt = 1; attempt <= (evaluate ? RAND_MAX_ATTEMPTS : 1); attempt++) {
            if (run.cancelled) return;
            const randValues = await API.getParamRands(category, selectedPatch);
            if (run.cancelled) return;
            const write = trackPatchWrite(async () => {
                if (category === 'global') {
                    for (const [name, value] of Object.entries(randValues)) await API.setGlobalParam(name, value);
                } else {
                    await setParamsOnPatches(targets, randValues);
                }
            });
            randWrite = write;
            try {
                await write;
                appliedValues = randValues;
            } finally {
                if (randWrite === write) randWrite = null;
            }

            if (randRun === run && UIState.showingParams && UIState.currentCategory === category &&
                UIState.currentPatch === selectedPatch) await loadParams({ keepVisible: true });
            if (run.cancelled || !evaluate) return;

            const result = await evaluateRandCandidate(run, selectedPatch, attempt);
            if (run.cancelled || !result) return;
            algorithm = result.algorithm || randAlgorithm;
            if (result.error) {
                setInterestReadout(`${algorithm}: unavailable`, '', category);
                return;
            }
            if (result.earlyRejection) {
                setInterestReadout(`${algorithm}: ${result.earlyRejection} — seeking`, 'interest-rejected', category);
                continue;
            }

            const score = Number(result.score).toFixed(2);
            const accepted = result.accepted === true;
            if (accepted) {
                const tries = attempt > 1 ? `, try ${attempt}` : '';
                setInterestReadout(`${algorithm}: ${score} (accepted${tries})`, 'interest-accepted', category);
                run.seek = false;
                updateRandSeekButton();
                await offerRandPreset(run, selectedPatch, randValues, result);
                return;
            }
            setInterestReadout(`${algorithm}: ${score} — seeking`,
                'interest-rejected', category);
        }
        setInterestReadout(`${algorithm}: none accepted in ${RAND_MAX_ATTEMPTS} tries`, '', category);
    } catch (err) {
        if (!run.cancelled) {
            setInterestReadout('', '', category);
            console.error('Failed to randomize params:', err);
            showToast('Rand failed: ' + err.message);
        }
    } finally {
        // Wait for any in-flight write and its UI refresh before naming
        // the live settings. A manual stop does not need a passing score.
        if (randRun === run && evaluate && run.offerOnStop) {
            await offerRandPreset(run, selectedPatch, appliedValues, {});
        }
        if (randRun === run) {
            randRun = null;
            updateRandSeekButton();
        }
    }
}

async function offerRandPreset(run, selectedPatch, randValues, result) {
    const category = run.category;
    const label = category === 'visual' ? 'Visual' : 'Effect';
    const pad = selectedPatch === '*' ? 'A' : selectedPatch;
    const stillCurrent = () => randRun === run && (!run.cancelled || run.offerOnStop) && UIState.showingParams &&
        UIState.currentCategory === category && UIState.currentPatch === selectedPatch;
    if (!stillCurrent()) return;
    try {
        const [names, patches, values] = await Promise.all([
            savedPresetNamesForCategory(category),
            savedPresetNamesForCategory('patch'),
            API.getPatchParams(pad, category).then(parseParamLines).catch(() => randValues)
        ]);
        const reserved = new Set([...names, ...patches].map(name => name.toLowerCase()));
        let filename = suggestRandPresetName(category, values, result, reserved);
        while (stillCurrent()) {
            const choice = await showActionMenu({
                title: `Save “${filename}”${selectedPatch === '*' ? ' from pad A' : ''}?`,
                items: [
                    { id: category, label: `Save ${label} Preset` },
                    { id: 'patch', label: 'Save Full Patch' },
                    { id: 'edit', label: 'Edit Name…' }
                ],
                cancelLabel: 'Don’t Save'
            });
            if (!stillCurrent() || !choice) return;
            if (choice === 'edit') {
                try {
                    filename = await showVirtualKeyboard({
                        title: 'Name the new preset',
                        initialValue: filename,
                        actionLabel: 'Use Name',
                        normalize: normalizePresetFilename,
                        validate: value => presetFilenameValidationError(value) ||
                            (reserved.has(normalizePresetFilename(value).toLowerCase()) ? 'Choose a name that is not already in use.' : '')
                    });
                } catch (err) {
                    if (!err?.cancelled) throw err;
                }
                continue;
            }
            if (choice !== category && choice !== 'patch') return;
            await API.savePatch(pad, choice, filename, { createOnly: true });
            UIState.selectedPresets.set(`${choice}:${pad}`, filename);
            if (selectedPatch === '*') UIState.selectedPresets.delete(`${choice}:*`);
            showToast(`Saved ${choice === 'patch' ? 'Patch' : label} preset “${filename}”`);
            return;
        }
    } catch (err) {
        showToast('Could not save Rand Seek preset: ' + err.message);
    }
}

async function setParamsOnPatches(targets, values) {
    // Wait for every pad, including when one request fails before the others.
    const results = await Promise.allSettled(targets.map(patch => API.setPatchParams(patch, values)));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
}

function setupParamHeaderButtons() {
    // Init button - set all params to default values
    const initBtn = document.getElementById('btn-param-init');
    if (initBtn) {
        initBtn.addEventListener('click', async () => {
            const category = UIState.currentCategory;
            const targets = UIState.currentPatch === '*' ? patchNames : [UIState.currentPatch];
            stopRand();
            try {
                if (randWrite) await Promise.allSettled([randWrite]);
                await trackPatchWrite(async () => {
                    const initValues = await API.getParamInits(category);
                    await setParamsOnPatches(targets, initValues);
                });
                if (UIState.currentCategory === category && UIState.showingParams) {
                    await reloadParamsPreservingScroll();
                }
            } catch (err) {
                console.error('Failed to init params:', err);
                showToast('Init failed: ' + err.message);
            }
        });
    }

    document.getElementById('btn-param-rand-seek')?.addEventListener('click', () => doRand(true));
    document.getElementById('btn-param-rand-one')?.addEventListener('click', () => doRand(false));
    const algorithmSelect = document.getElementById('rand-algorithm');
    if (algorithmSelect) {
        syncRandAlgorithm(randAlgorithm);
        algorithmSelect.addEventListener('change', () => changeRandAlgorithm(algorithmSelect.value));
    }
    const levelSlider = document.getElementById('rand-level');
    if (levelSlider) {
        syncRandLevel();
        levelSlider.addEventListener('input', () => changeRandLevel(levelSlider.value));
    }

    // Save As button - save the current params as a new preset, the same
    // action the double-click preset menu offers.
    const saveAsBtn = document.getElementById('btn-param-saveas');
    if (saveAsBtn) {
        saveAsBtn.addEventListener('click', () => handleSaveAs());
    }
}

async function handleSaveAs(sourceName = '') {
    try {
        const offerPresetNames = UIState.guiLevel >= 1
            || ['patch', 'quad'].includes(UIState.currentCategory);
        const presetChoices = offerPresetNames
            ? await savedPresetNamesForCategory(UIState.currentCategory)
            : [];
        const cleanName = await showVirtualKeyboard({
            title: saveAsTitle(),
            initialValue: sourceName,
            actionLabel: 'Save',
            choices: presetChoices,
            choiceLabel: `Current ${saveAsCategoryLabel()} names`,
            validate: presetFilenameValidationError,
            normalize: normalizePresetFilename
        });
        if (!cleanName) return;

        await saveCurrentParamsAs(cleanName);
        UIState.selectedPresets.set(UIState.presetKey(), cleanName);
        await loadPresets();
        showToast(`Saved "${cleanName}"`);
    } catch (err) {
        if (err && err.cancelled) return;
        console.error('Save As failed:', err);
        showToast('Save As failed: ' + err.message);
    }
}

async function savedPresetNamesForCategory(category) {
    try {
        return savedPresetNamesFromList(await API.getSavedList(UIState.savedCategory(category)));
    } catch (err) {
        console.error('Failed to load preset names:', err);
        return [];
    }
}

function saveAsTitle() {
    if (UIState.currentCategory === 'global') return 'Save Global As';
    if (UIState.currentCategory === 'quad') return 'Save Quad As';
    return `Save ${UIState.currentCategory} As`;
}

function saveAsCategoryLabel() {
    if (UIState.currentCategory === 'quad') return 'Quad';
    if (UIState.currentCategory === 'patch') return 'Patch';
    return UIState.currentCategory;
}

function normalizePresetFilename(value) {
    let name = String(value || '');
    if (name.toLowerCase().endsWith('.json')) {
        name = name.slice(0, -5);
    }
    return name;
}

function presetFilenameValidationError(value) {
    const raw = String(value || '');
    if (!raw) return 'Enter a preset name.';
    if (raw.trim() !== raw) return 'Preset names cannot start or end with spaces.';

    const name = normalizePresetFilename(raw);
    if (!name) return 'Enter a preset name.';
    if (name.length > 120) return 'Preset names must be 120 characters or fewer.';
    if (name === '.' || name === '..') return 'Preset names cannot be "." or "..".';
    if (/[\\/:*?"<>|\x00-\x1F\x7F]/.test(name)) {
        return 'Preset names cannot contain path separators, reserved characters, or control characters.';
    }
    if (name.endsWith('.') || name.endsWith(' ')) {
        return 'Preset names cannot end with a dot or space.';
    }

    const base = name.split('.')[0].toUpperCase();
    if (['CON', 'PRN', 'AUX', 'NUL'].includes(base) || /^(COM[1-9]|LPT[1-9])$/.test(base)) {
        return 'That preset name is reserved by Windows.';
    }
    return '';
}

async function saveCurrentParamsAs(filename) {
    if (UIState.currentCategory === 'global') {
        await API.saveGlobal(filename);
    } else if (UIState.currentCategory === 'quad') {
        await API.saveQuad(UIState.currentTheme, filename);
    } else {
        const patchToSave = UIState.currentPatch === '*' ? 'A' : UIState.currentPatch;
        await API.savePatch(patchToSave, UIState.currentCategory, filename);
    }
}

let patchPresetInteraction = false;

async function confirmPatchPresetChange(name, targets, stillOnPage) {
    // A slider, Init, or category preset load may still be reaching the engine.
    await Promise.allSettled([...pendingPatchWrites]);
    const edits = await Promise.all(targets.map(async patch => ({
        patch, ...await API.getPatchPresetEdits(patch)
    })));
    if (!stillOnPage()) return 'keep';
    const changed = edits.filter(edit => edit.dirty);
    if (!changed.length) return 'clean';

    const byName = new Map();
    for (const edit of changed) {
        if (!byName.has(edit.name)) byName.set(edit.name, []);
        byName.get(edit.name).push(edit);
    }
    const names = [...byName.keys()];
    const items = [
        { id: 'save', label: names.length === 1 ? `Save Changes to ${names[0]}` : 'Save Changes to Original Presets' },
        { id: 'save-new', label: changed.length === 1 ? 'Save As New Preset…' : 'Save As New Presets…' },
        { id: 'discard', label: `Discard Changes and Load ${name}`, danger: true }
    ];
    const action = await showActionMenu({ title: `Unsaved changes to ${names.join(', ')}`, items });
    if (!stillOnPage() || !action) return 'keep';
    if (action === 'discard') return 'load';

    if (action === 'save-new') {
        const saves = await nameNewPatchPresets(changed, stillOnPage);
        if (!saves) return 'keep';
        for (const { patch, filename } of saves) {
            await API.savePatch(patch, 'patch', filename, { createOnly: true });
            UIState.selectedPresets.set(`patch:${patch}`, filename);
        }
        if (targets.length > 1) UIState.selectedPresets.delete('patch:*');
        if (stillOnPage()) await loadPresets();
        showToast(`Saved ${saves.map(save => save.filename).join(', ')}`);
    } else {
        const saves = [];
        for (const [originalName, sources] of byName) {
            let patch = sources[0].patch;
            if (sources.length > 1) {
                patch = await showActionMenu({
                    title: `Choose which pad to save as ${originalName}`,
                    items: sources.map(source => ({ id: source.patch, label: `Save Pad ${source.patch}` }))
                });
                if (!patch || !stillOnPage()) return 'keep';
            }
            saves.push({ patch, originalName });
        }
        for (const save of saves) await API.savePatch(save.patch, 'patch', save.originalName);
        showToast(`Saved ${names.join(', ')}`);
    }
    // Clicking the currently loaded preset to save keeps the live patch intact.
    return edits.every(edit => edit.name === name) ? 'keep' : 'load';
}

async function nameNewPatchPresets(changed, stillOnPage) {
    const existing = await savedPresetNamesForCategory('patch');
    const reserved = new Set(existing.map(filename => filename.toLowerCase()));
    const saves = [];
    for (const { patch, name } of changed) {
        if (!stillOnPage()) return null;
        const multiple = changed.length > 1;
        const filename = await showVirtualKeyboard({
            title: multiple ? `Save Pad ${patch} as New Patch Preset` : 'Save as New Patch Preset',
            initialValue: `${name.slice(0, 112)} Copy${multiple ? ` ${patch}` : ''}`,
            actionLabel: 'Save',
            validate: value => presetFilenameValidationError(value) ||
                (reserved.has(normalizePresetFilename(value).toLowerCase()) ? 'Choose a name that is not already in use.' : ''),
            normalize: normalizePresetFilename
        });
        if (!filename || !stillOnPage()) return null;
        reserved.add(filename.toLowerCase());
        saves.push({ patch, filename });
    }
    return saves;
}

async function loadPreset(name) {
    const { currentCategory: category, currentPatch: selectedPatch } = UIState;
    const savedCategory = UIState.savedCategory(category);
    const selectionKey = UIState.presetKey();
    const targets = selectedPatch === '*' ? patchNames : [selectedPatch];
    const isPatchPreset = category === 'patch';
    if (isPatchPreset && patchPresetInteraction) return false;
    if (isPatchPreset) patchPresetInteraction = true;
    const stillOnPage = () => UIState.currentCategory === category &&
        UIState.currentPatch === selectedPatch && !UIState.showingParams;
    try {
        let decision = 'clean';
        if (isPatchPreset) {
            decision = await confirmPatchPresetChange(name, targets, stillOnPage);
            if (decision === 'keep' || !stillOnPage()) return false;
        }
        if (category === 'global') {
            await API.loadGlobal(name);
        } else {
            await trackPatchWrite(async () => {
                if (category === 'quad' && selectedPatch === '*') {
                    await API.loadQuad(savedCategory, name);
                } else {
                    for (const patch of targets) await API.loadPatch(patch, savedCategory, name);
                }
            });
        }
        UIState.selectedPresets.set(selectionKey, name);
        updatePresetButtons();
        return decision === 'clean';
    } catch (e) {
        if (e && e.cancelled) return false;
        console.error('Preset action failed:', e);
        showToast('Preset action failed: ' + e.message);
        return false;
    } finally {
        if (isPatchPreset) patchPresetInteraction = false;
    }
}

function handleCursorActivity(activity) {
    if (!UIState.wantsCursorActivity()) return;
    for (const patch of patchNames) {
        const count = Number(activity && activity[patch]) || 0;
        if (UIState.activeAdventure === 'sigil' && count > UIState.cursorActivityCounts[patch]) {
            flashSigilForPatch(patch);
        }
        setPalettePadActivity(patch, count > 0);
        UIState.cursorActivityCounts[patch] = count;
    }
}

function setupControls() {
    document.getElementById('btn-complete-reset').addEventListener('click', async () => {
        // In advanced mode, COMPLETE RESET returns to normal mode
        if (UIState.advancedMode) {
            await syncInitialPageFromEngine();
            setAdvancedMode(false);
            return;
        }
        // Show the choices first so the press registers immediately, then stop
        // the sound. Whoever reached for RESET wants it quiet now, not once
        // they have picked something off the modal.
        showResetModal();
        await stopNotesAndLoops();
    });

    document.getElementById('btn-help').addEventListener('click', () => {
        showHelp();
    });

    document.getElementById('btn-show-goats').addEventListener('click', showGoats);

    applyShowGoatsButton();
    setupRecording();
}

// showGoats drops straight into attract mode, which is what puts the videos in
// config/attractmode_videos on the Resolume output. Attract mode normally
// arrives on its own after global.attractidlesecs of quiet; this is the way to
// ask for it now.
async function showGoats() {
    try {
        await API.call('global.attract', { onoff: 'true' });
    } catch (e) {
        console.error('Failed to start attract mode:', e);
        showToast('Failed to start attract mode');
    }
}

// statusAttractVideos reads global.attractvideos out of an engine status. A
// status without the field is an older engine, from before attract videos could
// play anywhere but the Resolume output - where the destination normalizes to
// "main" and this value has no effect on the GUI either way.
function statusAttractVideos(status) {
    if (status && Object.prototype.hasOwnProperty.call(status, 'attractvideos')) {
        return !!status.attractvideos;
    }
    return true;
}

// statusShowGoatsButton reads global.showgoatsbutton out of an engine status. A
// status without the field is an older engine, which always had the button, so
// that means shown rather than hidden.
function statusShowGoatsButton(status) {
    if (status && Object.prototype.hasOwnProperty.call(status, 'showgoatsbutton')) {
        return !!status.showgoatsbutton;
    }
    return true;
}

function applyShowGoatsButton() {
    const btn = document.getElementById('btn-show-goats');
    if (btn) {
        btn.classList.toggle('hidden', !UIState.showGoatsButton || UIState.initialPage !== 'goat');
    }
}

// Help overlay functionality
function setupHelpOverlay() {
    // Listen for messages from the help iframe
    window.addEventListener('message', async (e) => {
        if (e.data === 'closeHelp') {
            hideHelp();
            await silenceAll();
        } else if (e.data === 'advancedMode') {
            hideHelp();
            await silenceAll();
            setAdvancedMode(true);
        }
    });
}

function setAdvancedMode(enabled, shouldLoadPresets = true) {
    UIState.setAdvancedMode(enabled);
    document.body.classList.toggle('advanced-mode', enabled);
    document.body.classList.toggle('performance-mode', UIState.guiLevel === 2);
    const level = UIState.guiLevel;
    guiLevelRequest = guiLevelRequest.then(() => API.setGUILevel(level, spoutWindowBounds()))
        .catch(err => console.error('Could not update Spout display mode:', err));
    if (UIState.guiLevel !== 2) clearPatchPreview();
    const categoryTabs = document.getElementById('category-tabs');
    const patchSelector = document.getElementById('patch-selector');
    const titleBar = document.getElementById('title-bar');
    titleBar.querySelector('h1').textContent = UIState.guiLevel === 2
        ? 'Space Palette Pro - Performance'
        : 'Space Palette Pro';
    // pro2 starts as a clone of pro, so it shares pro's chrome (only bss differs).
    const proInitialPage = UIState.initialPage !== 'bss';

    if (enabled) {
        categoryTabs.classList.remove('hidden');
        patchSelector.classList.remove('hidden');
        titleBar.classList.toggle('hidden', !proInitialPage);
        updatePatchButtons();
    } else {
        categoryTabs.classList.add('hidden');
        patchSelector.classList.add('hidden');
        titleBar.classList.toggle('hidden', !proInitialPage);
        // The All theme is advanced-only; leaving advanced mode falls back to
        // the Default theme so a now-hidden theme isn't left selected.
        const theme = themeForDir(UIState.currentTheme);
        if (theme && theme.advancedOnly) {
            UIState.setTheme(defaultThemeDir);
            updateThemeButtons();
        }
        // Reset to quad category in normal mode
        UIState.resetNormalPresetView();
        if (shouldLoadPresets) {
            loadPresets();
        }
    }
}

function spoutWindowBounds() {
    const surfaces = document.querySelectorAll('.spout-preview-surface');
    if (surfaces.length !== 2) return {};
    const scale = window.devicePixelRatio;
    const top = window.screenY + window.outerHeight - window.innerHeight;
    const bounds = surface => {
        const rect = surface.getBoundingClientRect();
        return [window.screenX + rect.left, top + rect.top, rect.width, rect.height]
            .map(value => Math.round(value * scale)).join(',');
    };
    return { composition: bounds(surfaces[0]), preview: bounds(surfaces[1]) };
}

let spoutResizeTimer;
window.addEventListener('resize', () => {
    if (UIState.guiLevel !== 2) return;
    clearTimeout(spoutResizeTimer);
    spoutResizeTimer = setTimeout(() => {
        guiLevelRequest = guiLevelRequest.then(() => API.setGUILevel(2, spoutWindowBounds()))
            .catch(err => console.error('Could not resize Spout windows:', err));
    }, 150);
});

function setupCategoryTabs() {
    document.querySelectorAll('#category-tabs .tab').forEach(tab => {
        tab.addEventListener('click', async () => {
            const clickedCategory = tab.dataset.category;
            stopRand();

            if (clickedCategory !== UIState.currentCategory) {
                // Different category - switch to it, show presets
                document.querySelectorAll('#category-tabs .tab').forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                // Switching categories is navigation, not performance, so drop
                // anything still sounding. A cursor whose "up" never arrived
                // leaves a note hanging otherwise.
                await allNotesOff();
            }
            UIState.toggleCategory(clickedCategory);

            if (UIState.showingParams) {
                await loadParams();
            } else {
                await loadPresets();
            }
        });
    });
}

function setupPatchSelector() {
    document.querySelectorAll('#patch-selector .patch-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
            const patch = btn.dataset.patch;
            stopRand();

            try {
                await patchSelection.select(patch);
                updatePatchButtons();
                updatePresetButtons();

                // The params view shows the selected patch's values (and, in
                // * mode, the mixed badges), so a patch change must reload it.
                if (UIState.showingParams) {
                    await reloadParamsPreservingScroll();
                }
            } catch (err) {
                showToast('Could not change pad preview: ' + err.message);
            } finally {
                updatePatchButtons();
            }
        });
    });
}

// Attract mode overlay
function setupAttractOverlay() {
    const overlay = document.getElementById('attract-overlay');
    overlay.addEventListener('click', exitAttractMode);
    overlay.addEventListener('touchstart', (e) => {
        e.preventDefault();
        exitAttractMode();
    }, { passive: false });

    const video = document.getElementById('attract-video');
    if (video) {
        video.addEventListener('ended', attractVideoEnded);
        video.addEventListener('error', attractVideoFailed);
    }

    // Read the directory once now, rather than waiting for attract mode to
    // arrive: on a screen that comes up with attract mode already running there
    // is no transition to trigger it, and the videos would never start.
    refreshAttractPlaylist();
}

// ---------------------------------------------------------------------------
// Attract videos on the GUI screen
//
// When global.attractvideodestination is "gui" the attract videos play here
// instead of on the Resolume output, out of the same directory - the engine
// serves it under /attractvideos/ and names the files in
// global.attractvideolist. Everything below is the playlist half of that; the
// video element itself is handled in render.js.

// Index into UIState.attractVideoFiles of the file now playing.
let attractVideoIndex = 0;
// Consecutive files the browser could not play, so a directory of files it
// doesn't decode falls back to the attract screen instead of spinning through
// them for ever.
let attractVideoFailures = 0;
// Identifies the most recent playlist request, so a slow answer that has been
// overtaken by a newer one is discarded rather than applied on top of it.
let attractPlaylistRequest = 0;

// attractVideoWantedHere is whether the videos are supposed to play on this
// screen at all. It says nothing about whether there is anything to play.
function attractVideoWantedHere() {
    return UIState.attractVideos && UIState.attractVideoDestination === 'gui';
}

// refreshAttractPlaylist asks the engine what to play. It is called when
// attract mode turns on and when either of the two parameters changes, rather
// than once at startup, so videos added to or removed from the directory are
// picked up without reloading the page.
async function refreshAttractPlaylist() {
    const request = ++attractPlaylistRequest;
    let files = [];
    try {
        const list = await API.attractVideoList();
        if (list && typeof list.destination === 'string') {
            // This answer is fresher than whatever status carried us here.
            UIState.attractVideoDestination = normalizeAttractVideoDestination(list.destination);
        }
        if (list && Array.isArray(list.files)) {
            files = list.files;
        }
    } catch (e) {
        console.error('Failed to list attract videos:', e);
    }
    if (request !== attractPlaylistRequest) return;
    UIState.attractVideoFiles = files;
    applyAttractPresentation();
}

// applyAttractPresentation decides what this screen shows for the attract mode
// the engine has reported: nothing, the attract screen image, or the videos.
// It is called from every status update, so it has to be safe to run when
// nothing has changed - which is why starting playback checks whether it is
// already going.
function applyAttractPresentation() {

    const wanted = UIState.attractModeOn
        && UIState.activeAdventure === 'space'
        && !UIState.helpVisible;

    if (!wanted) {
        hideAttract(); // which stops the video too
        return;
    }

    // The videos take the screen whenever they are meant to play here and there
    // is something to play. That deliberately does not check
    // global.attractallowgui: that parameter governs showing the attract
    // *screen*, and someone who has pointed the videos at the GUI has already
    // said they want something on it - having to set a second, differently
    // named parameter before anything appeared would just look broken.
    //
    // An empty playlist falls through to the attract screen, so pointing the
    // videos at a directory with nothing in it shows what it always showed
    // rather than a black rectangle.
    if (attractVideoWantedHere() && UIState.attractVideoFiles.length > 0) {
        showAttract();
        startAttractVideo();
        return;
    }

    hideAttractVideo();
    if (UIState.attractAllowGui) {
        showAttract();
    } else {
        hideAttract();
    }
}

function startAttractVideo() {
    if (UIState.attractVideoPlaying) return;
    UIState.attractVideoPlaying = true;
    attractVideoIndex = 0;
    attractVideoFailures = 0;
    playAttractVideo(0);
}

function playAttractVideo(index) {
    const files = UIState.attractVideoFiles;
    if (!files.length) return;
    attractVideoIndex = ((index % files.length) + files.length) % files.length;
    showAttractVideoSource(`/attractvideos/${encodeURIComponent(files[attractVideoIndex])}`);
}

function attractVideoEnded() {
    if (!UIState.attractVideoPlaying) return;
    attractVideoFailures = 0;
    playAttractVideo(attractVideoIndex + 1);
}

function attractVideoFailed() {
    if (!UIState.attractVideoPlaying) return;
    const files = UIState.attractVideoFiles;
    console.error('Attract video would not play:', files[attractVideoIndex]);
    attractVideoFailures++;
    if (attractVideoFailures < files.length) {
        // One file the browser can't decode shouldn't stall the rotation.
        playAttractVideo(attractVideoIndex + 1);
        return;
    }
    // Nothing in the directory plays. Drop the playlist so the screen falls
    // back to the attract image rather than sitting on a black rectangle; the
    // next entry into attract mode fetches it again and tries afresh.
    UIState.attractVideoFiles = [];
    hideAttractVideo();
    applyAttractPresentation();
}

// allNotesOff silences every patch without the heavier resets silenceAll does,
// so it is cheap enough to fire on ordinary navigation.
async function allNotesOff() {
    try {
        await API.call('quad.ANO');
    } catch (e) {
        console.error('Failed to clear notes:', e);
    }
}

// stopNotesAndLoops silences whatever is sounding right now: looping switched
// off and the loops cleared first, so nothing re-triggers, then all notes off
// across the four patches.
//
// It deliberately stops short of the audio reset silenceAll does. That restarts
// Bidule, which is one of the choices on the reset modal rather than something
// to do on the way to offering them.
async function stopNotesAndLoops() {
    try {
        // The three steps are sequential because the order is the point: a patch
        // whose loop is cleared while it is still looping records and replays
        // what comes next. Within a step the four patches can go at once.
        await Promise.all(patchNames.map(p => API.setPatchParam(p, 'misc.looping_on', 'false')));
        await Promise.all(patchNames.map(p => API.call('patch.clear', { patch: p })));
        await API.call('quad.ANO');
    } catch (e) {
        console.error('Failed to stop notes and loops:', e);
        showToast('Failed to stop notes and loops');
    }
}

async function silenceAll() {
    try {
        // Sequential, for the same reason stopNotesAndLoops is: a patch whose
        // loop is cleared while it is still looping records and replays what
        // comes next. These eight calls used to be launched and never awaited,
        // so clear could beat looping_on=false, ANO could land before either,
        // and any rejection escaped this catch as an unhandled promise. Within
        // a step the four patches can still go at once.
        await Promise.all(patchNames.map(p => API.setPatchParam(p, 'misc.looping_on', 'false')));
        await Promise.all(patchNames.map(p => API.call('patch.clear', { patch: p })));
        await API.call('quad.ANO');
        await API.audioReset();
    } catch (e) {
        console.error('Failed to silence all:', e);
    }
}

async function exitAttractMode() {
    // Locally first, before the round trip: someone has just put a hand on the
    // screen, and a video that keeps playing (and keeps making noise) while two
    // API calls go out reads as the touch not having registered. The status
    // that follows agrees.
    UIState.attractModeOn = false;
    hideAttract();
    await API.call('global.attract', { onoff: 'false' }).catch(() => {});
    await silenceAll();
}

async function syncAttractStateFromEngine() {
    try {
        const snapshot = await requestUISnapshot();
        if (snapshot && snapshot.status) {
            handleUIStatus(snapshot.status);
        }
    } catch (e) {
        // Ignore transient API errors.
    }
}

function handleUIStatus(status) {
    // The attract settings are taken out of the status before anything is
    // decided from them. Reading them afterwards - which is how this used to
    // run - meant every decision used the previous status's values and only
    // caught up on the next one.
    if (status && Object.prototype.hasOwnProperty.call(status, 'attractallowgui')) {
        UIState.attractAllowGui = !!status.attractallowgui;
    }
    // A change to either video parameter, or attract mode arriving, re-reads the
    // directory: videos are dropped in and taken out between sets, and the
    // engine lists whatever is there at the time.
    let playlistStale = false;
    if (status && Object.prototype.hasOwnProperty.call(status, 'attractvideos')) {
        const attractVideos = !!status.attractvideos;
        playlistStale = playlistStale || attractVideos !== UIState.attractVideos;
        UIState.attractVideos = attractVideos;
    }
    if (status && Object.prototype.hasOwnProperty.call(status, 'attractvideodestination')) {
        const destination = normalizeAttractVideoDestination(status.attractvideodestination);
        playlistStale = playlistStale || destination !== UIState.attractVideoDestination;
        UIState.attractVideoDestination = destination;
    }
    // Reframing takes effect on whatever is playing right now: it is only a
    // style on the element, so it needs no new file and doesn't make the
    // playlist stale.
    if (status && Object.prototype.hasOwnProperty.call(status, 'attractvideoresize')) {
        UIState.attractVideoResize = !!status.attractvideoresize;
        applyAttractVideoResize();
    }
    const attractModeOn = !!(status && isTrueStatusValue(status.attractmode));
    playlistStale = playlistStale || (attractModeOn && !UIState.attractModeOn);
    UIState.attractModeOn = attractModeOn;

    applyAttractPresentation();
    if (playlistStale) {
        // Not awaited: it applies the presentation again when it lands, and
        // until then the screen shows what the playlist we already have says.
        refreshAttractPlaylist();
    }

    updateRecordButtonVisibility(!!(status && status.obsrunning));
    // Take global.showthemes changes live, so turning it off puts the Theme
    // Selector away and drops back to the default theme without a reload.
    if (status && Object.prototype.hasOwnProperty.call(status, 'showthemes')) {
        const showThemes = !!status.showthemes;
        if (showThemes !== UIState.showThemes) {
            UIState.showThemes = showThemes;
            applyShowThemes();
        }
    }
    // Same for the Show Goats button, so turning it off takes the button away
    // without a reload.
    if (status && Object.prototype.hasOwnProperty.call(status, 'showgoatsbutton')) {
        const showGoatsButton = !!status.showgoatsbutton;
        if (showGoatsButton !== UIState.showGoatsButton) {
            UIState.showGoatsButton = showGoatsButton;
            applyShowGoatsButton();
        }
    }
    const mode = statusMode(status);
    if (mode) {
        syncInitialPageValue(mode);
    }
    if (status && status.presets && typeof status.presets === 'object') {
        Object.entries(status.presets).forEach(([key, value]) => {
            UIState.selectedPresets.set(key, value);
        });
        updatePresetButtons();
    }
}

function isTrueStatusValue(value) {
    return value === true || value === 'true';
}

document.addEventListener('click', async (e) => {
    const btn = e.target.closest('.restart-btn');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'cancel') {
        hideResetModal();
        return;
    }

    if (action === 'complete') {
        await silenceAll();
        showResetMessage();
        try {
            await API.call('global.done');
        } catch (e) {
            // Expected - engine exits so connection drops
        }
        return;
    }

    if (action === 'audio') {
        await silenceAll();
        // Stop and restart Bidule
        try {
            await API.setGlobalParam('global.process.bidule', 'false');
            await new Promise(r => setTimeout(r, 1000));
            await API.setGlobalParam('global.process.bidule', 'true');
        } catch (e) {
            console.error('Failed to restart audio:', e);
            showToast('Audio reset failed');
        }
        hideResetModal();
        return;
    }

    if (action === 'visuals') {
        // Stop and restart Resolume
        try {
            await API.setGlobalParam('global.process.resolume', 'false');
            await new Promise(r => setTimeout(r, 1000));
            await API.setGlobalParam('global.process.resolume', 'true');
        } catch (e) {
            console.error('Failed to restart visuals:', e);
            showToast('Visuals reset failed');
        }
        hideResetModal();
        return;
    }
});
