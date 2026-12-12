// Per-call API logging is noisy; enable it with ?apidebug=1 in the URL.
const API_DEBUG = new URLSearchParams(window.location.search).has('apidebug');
function apiLog(...args) {
    if (API_DEBUG) console.debug(...args);
}

export const API = {
    async call(api, params = {}) {
        const body = JSON.stringify({ api, ...params });
        apiLog('API call:', api, body);
        try {
            const resp = await fetch('/api', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body
            });
            apiLog('API response status:', resp.status);
            const data = await resp.json();
            apiLog('API response data:', data);
            if (data.error) throw new Error(data.error);
            // Result may be a JSON string that needs parsing
            let result = data.result;
            if (typeof result === 'string' && (result.startsWith('{') || result.startsWith('['))) {
                try {
                    result = JSON.parse(result);
                } catch (e) {
                    // Not JSON, return as-is
                }
            }
            return result;
        } catch (e) {
            console.error('API fetch error:', e);
            throw e;
        }
    },

    getSavedList(category) { return this.call('saved.list', { category }); },
    getParamDefs(category) { return this.call('saved.paramdefs', { category }); },
    getParamDefsJson() { return this.call('saved.paramdefsjson'); },
    getParamInits(category) { return this.call('saved.paraminits', { category }); },
    getParamRands(category, patch) { return this.call('saved.paramrands', { category, patch }); },
    getParamRandSettings(category) { return this.call('saved.paramrandsettings', { category }); },
    setParamRand(name, enabled) { return this.call('saved.setparamrand', { name, value: String(enabled) }); },
    getParamEnums() { return this.call('saved.paramenums'); },
    removeSaved(category, filename) { return this.call('saved.remove', { category, filename }); },
    renameSaved(category, filename, newname) { return this.call('saved.rename', { category, filename, newname }); },
    moveSaved(category, filename, targetcategory) { return this.call('saved.move', { category, filename, targetcategory }); },
    copySaved(category, filename, targetcategory) { return this.call('saved.copy', { category, filename, targetcategory }); },
    loadGlobal(filename) { return this.call('global.load', { category: 'global', filename }); },
    saveGlobal(filename) { return this.call('global.save', { filename }); },
    loadQuad(category, filename) { return this.call('quad.load', { category, filename }); },
    saveQuad(category, filename) { return this.call('quad.save', { category, filename }); },
    loadPatch(patch, category, filename) {
        return this.call('patch.load', { patch, category, filename });
    },
    savePatch(patch, category, filename, { createOnly = false } = {}) {
        const params = { patch, category, filename };
        if (createOnly) params.createonly = 'true';
        return this.call('patch.save', params);
    },
    getPatchPresetEdits(patch) {
        return this.call('patch.presetedits', { patch });
    },
    audioReset() { return this.call('global.audio_reset'); },
    completeReset() { return this.audioReset(); },
    softReset() { return this.audioReset(); },

    // Parameter APIs
    getPatchParams(patch, category) {
        return this.call('patch.getparams', { patch, category });
    },
    setPatchParam(patch, name, value) {
        return this.call('patch.set', { patch, name, value });
    },
    setPatchPreview(patch, onoff) {
        return this.call('patch.preview', { patch, onoff: String(onoff) });
    },
    setGUILevel(level, bounds = {}) {
        return this.call('global.guilevel', { level: String(level), ...bounds });
    },
    // Set multiple params at once (params is an object of name: value pairs)
    setPatchParams(patch, params) {
        return this.call('patch.setparams', { patch, ...params });
    },
    getGlobalParams(prefix) {
        return this.call('global.getwithprefix', { name: prefix });
    },
    setGlobalParam(name, value) {
        return this.call('global.set', { name, value });
    },

    // OBS recording
    obsRecord() { return this.call('global.obsrecord'); },
    obsRecordStop() { return this.call('global.obsrecordstop'); },
    obsRecordList() { return this.call('global.obsrecordlist'); },

    // Attract videos: where they are meant to play, and the file names to ask
    // for under /attractvideos/ when that is this screen.
    attractVideoList() { return this.call('global.attractvideolist'); },

    obsRecordDelete(name) { return this.call('global.obsrecorddelete', { name }); },
    youtubeUpload(name) { return this.call('global.youtubeupload', { name }); },

    // Stepper APIs
    stepperPlay() { return this.call('stepper.play'); },
    stepperStop() { return this.call('stepper.stop'); },
    stepperSetRecord(patch, onoff) { return this.call('stepper.setrecord', { patch, onoff: String(onoff) }); },
    stepperClear(patch) { return this.call('stepper.clear', { patch }); },
    stepperToggle(patch, step) { return this.call('stepper.toggle', { patch, step: String(step) }); },
    stepperSetRoute(patch, route) { return this.call('stepper.setroute', { patch, route }); },
    setTempoFactor(value) { return this.call('global.set_tempo_factor', { value: String(value) }); },
    reloadSamplePlaybackSet() { return this.call('global.sampleplaybackreload'); }
};

window.API = API;
