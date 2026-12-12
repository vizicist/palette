// Group related shapes and effects so the suggested name describes a
// recognizable feature of the result, even when some R switches are off.
const motifs = [
    [/^(circle|ring|concentric|arc|fisheye|tunnel|infinitezoom)$/, ['Orbit', 'Halo', 'Eclipse']],
    [/^(kaleidoscope|polarkaleido|mirror|mirrorquad|bendoscope|diamond|triangulate|triangle)$/, ['Prism', 'Facets', 'Kaleidoscope']],
    [/^(square|polygon|gear|cubetiles|pointgrid|lorezeffect|cross)$/, ['Mosaic', 'Lattice', 'Tiles']],
    [/^(star|burst|particlesystem|radialcloner)$/, ['Constellation', 'Sparks', 'Meteor Shower']],
    [/^(wave|blob|ripples|wavewarp|goo|displace)$/, ['Tide', 'Ripple', 'Undertow']],
    [/^(spiral|logspiral|spirograph|lissajous|twisted|huerotate)$/, ['Vortex', 'Whirlpool', 'Spiral']],
    [/^(rose|heart|bloom|dilate)$/, ['Bloom', 'Petals', 'Blossom']],
    [/^(line|arrow|chevron|zigzag|stripper|edgedetection)$/, ['Ribbon', 'Threads', 'Filament']],
    [/^(trails|delayrgb|linearcloner|blur|radialblur|fragment)$/, ['Echo', 'Afterglow', 'Wake']],
    [/^(shiftglitch|shiftrgb|invertrgb|posterize|threshold)$/, ['Static', 'Fracture', 'Flicker']]
];

const hues = ['Scarlet', 'Amber', 'Golden', 'Lime', 'Jade', 'Mint',
    'Cyan', 'Azure', 'Indigo', 'Violet', 'Magenta', 'Rose'];

function descriptors(category, values, metrics) {
    if (category === 'visual') {
        if (Number(values['visual.saturation']) < 0.15) return ['Silver', 'Pearl', 'Graphite'];
        const hue = Number(values['visual.hue1initial']);
        if (Number.isFinite(hue)) {
            const index = Math.round(hue / 30);
            return [0, 1, -1].map(offset => hues[(index + offset + 12) % 12]);
        }
    }
    if (metrics.symmetry > 0.7) return ['Mirrored', 'Crystal', 'Twin'];
    if (metrics.evolution > 0.6) return ['Shifting', 'Dancing', 'Rolling'];
    if (metrics.persistence > 0.6) return ['Lingering', 'Velvet', 'Drifting'];
    if (metrics.richness > 0.6) return ['Neon', 'Iridescent', 'Electric'];
    return ['Midnight', 'Lunar', 'Silk', 'Liquid', 'Frosted', 'Solar'];
}

export function suggestRandPresetName(category, values, result, reserved) {
    const subjects = category === 'visual' ? [values['visual.shape']] :
        Object.keys(values).filter(key => /^effect\.\d+-[^:]+$/.test(key) && String(values[key]) === 'true')
            .map(key => key.replace(/^effect\.\d+-/, ''));
    const nouns = motifs.filter(([pattern]) => subjects.some(subject => pattern.test(subject)))
        .flatMap(([, words]) => words);
    if (!nouns.length) nouns.push('Drift', 'Cascade', 'Veil', 'Pulse', 'Mist');
    const adjectives = descriptors(category, values, result.visual || {});
    const start = Math.floor(Math.random() * nouns.length);
    let first;
    for (const adjective of adjectives) {
        for (let i = 0; i < nouns.length; i++) {
            const name = adjective + ' ' + nouns[(start + i) % nouns.length];
            first ||= name;
            if (!reserved.has(name.toLowerCase())) return name;
        }
    }
    let suffix = 2;
    while (reserved.has((first + ' ' + suffix).toLowerCase())) suffix++;
    return first + ' ' + suffix;
}
