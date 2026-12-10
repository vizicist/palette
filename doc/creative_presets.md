# Behavior-based visual presets

The Visual and Effect tabs include the presets below. Select a patch (A-D),
load a Visual preset, then load an Effect preset on the same patch. The categories
are independent, so you can mix any visual with any effect combination.

Start with Effect **None** to explore a visual's own movement and envelopes.
The descriptions below are design intentions; audition them in Resolume with
taps, slow strokes, fast sweeps, and light and firm pressure.

## Visual recipes

Each visual sets all current visual parameters, including shape detail and side
count. Its colors, size envelope, fade, lifetime, and movement work together to
create a particular behavior. Sound and Misc settings remain independently
selectable.

| Visual preset | Behavior | Suggested Effect preset |
| --- | --- | --- |
| Ink_Evaporating | Soft blue blobs spread slightly, drift upward, and fade over about three seconds. | Ink_SoftDiffusion |
| Ripples_Expanding | Thin cyan circles expand in place while fading; taps make isolated ripples. | Ripples_LiquidGlass |
| Gears_Clockwork | Twelve-tooth amber gear outlines turn steadily, shrinking slightly as they disappear. | Gears_EngravedGlow |
| Rose_Lanterns | Warm five-frequency rose shapes bloom, turn slowly, and float upward. | Kaleid_LuminousPetals |
| Spirograph_Filigree | Seven-lobed turquoise outlines grow gently with a slow rotation. | Kaleid_SlowEcho |
| Lissajous_Neon | A 3:4 curve draws violet and cyan loops with a short fade. | Prism_ChromaticEcho |
| Crescent_MoonDrift | Pale blue crescents drift upward and rotate over a five-second fade. | Mirror_SilkTrails |
| Spiral_Galaxies | Three-armed violet spirals grow outward while turning. | Kaleid_LuminousPetals |
| Logspiral_Seashells | Two logarithmic arms open into coral and turquoise shell-like outlines. | Kaleid_SlowEcho |
| Stars_CoolingEmbers | Small stars rise, spin, shrink, and cool from yellow-orange to red. | Embers_WarmGlow |
| Teardrops_Rain | Narrow blue droplets fall and shrink with a short lifetime. | Prism_ChromaticEcho |
| Wave_SilkRibbons | Thin pink-violet waves make gently turning ribbons along a stroke. | Mirror_SilkTrails |

## Small effect combinations

These presets enable only two or three distinct plugins. They explicitly bypass
every other current plugin in both banks, so a previously loaded effect does not
remain enabled. Controls for enabled plugins are saved in full. Each combination
gives the plugins distinct jobs; stronger settings are not necessarily better.

| Effect preset | Enabled plugins | Purpose |
| --- | --- | --- |
| Ink_SoftDiffusion | Blur + Trails | Soften the marks and leave a restrained fading echo. |
| Kaleid_LuminousPetals | Kaleidoscope + Bloom | Repeat the geometry and add a modest halo. |
| Kaleid_SlowEcho | Kaleidoscope + Trails | Repeat the geometry and retain its recent movement. |
| Mirror_SilkTrails | Mirror + Trails | Reflect the gesture and connect it with a short echo. |
| Prism_ChromaticEcho | Shift RGB + Trails + Bloom | Split the color edges slightly, retain movement, and soften highlights. |
| Gears_EngravedGlow | Edge Detection + Bloom | Emphasize contours and give them a small halo. |
| Embers_WarmGlow | Colorize + Bloom | Unify the warm colors and illuminate the brightest marks. |
| Ripples_LiquidGlass | Wave Warp + Trails | Add a small watery distortion and restrained persistence. |

## Random exploration

Visual **Rand** now includes all 29 built-in shapes. Custom SVG shapes remain
available through manual selection. `visual.shapesides` and `visual.shapedetail`
are also randomized, changing petals, lobes, arms, and other shape features.

Effect **Rand** defaults to three distinct plugins, with one bank per plugin.
Set `global.randeffectcount` to `2` for a simpler starting point, or raise it when
you want a denser combination. Existing saved Global presets and local settings
can override the new default.

To develop a variation, preserve the defining behavior and change one family of
controls at a time: colors first, then shape detail, then movement, then effects.
For ripples, for example, keep growth and fade coordinated while trying warmer
colors, slower expansion, or polygon outlines. Save promising versions under new
names before exploring further.

## Installing the preset files

The shipped files live in `data_default/saved/visual` and
`data_default/saved/effect`. For an existing Windows installation, copy the new
JSON files into the corresponding folders under
`%LOCALAPPDATA%\Palette\data_default\saved`, or under your configured data root.
Copy the updated `data_default/config/paramdefs.json` into that installation's
`config` folder to expand Rand's shape choices and change the default effect
count. Preserve any local parameter-definition customizations when updating.
Restart the engine to reload parameter definitions.
