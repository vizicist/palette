package kit

import (
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Compare the settings that can contribute to the image. A new sound or a
// change to a bypassed plugin must not make a duplicate look novel.
func visualDistance(current, saved map[string]string) float64 {
	var visual, effects float64
	var nv, ne int
	for name, a := range current {
		def := ParamDefs[name]
		b, ok := saved[name]
		if !ok {
			b = def.Init
		}
		if def.Category == "effect" {
			parent, _, control := strings.Cut(name, ":")
			if control {
				if !IsTrueValue(current[parent]) || saved[parent] == "" || !IsTrueValue(saved[parent]) {
					continue
				}
			} else if !IsTrueValue(a) && !IsTrueValue(b) {
				continue
			}
		} else if def.Category != "visual" {
			continue
		}
		d := parameterDistance(def, a, b)
		if def.Category == "visual" {
			visual += d * d
			nv++
		} else {
			effects += d * d
			ne++
		}
	}
	// Normalize the two groups separately so the number of controls on a
	// plugin doesn't drown out a change to the brush. Either may be held fixed.
	if nv > 0 {
		visual /= float64(nv)
	}
	if ne > 0 {
		effects /= float64(ne)
	}
	return unitScore(math.Sqrt(visual+effects) / 0.35)
}

// Discovery adjusts the relative importance of its visual features using
// completed evaluations in this session. A feature with a larger mean among
// passes gains weight. Limit each change to 25% and keep the novelty gate.
type discoveryFeatures [8]float64

func (m visualMetrics) features() discoveryFeatures {
	return discoveryFeatures{m.Composition, m.Structure, m.Richness, m.Harmony, m.Symmetry, m.Evolution, m.Persistence, m.Multitouch}
}

type discoveryHistory struct {
	level            float64
	passes, failures float64
	passSum, failSum discoveryFeatures
}

func (h *discoveryHistory) weights(level float64) discoveryFeatures {
	weights := discoveryFeatures{0.25, 0.15, 0.15, 0.10, 0.10, 0.10, 0.05, 0.10}
	if level != h.level || h.passes < 2 || h.failures < 2 {
		return weights
	}
	for i := range weights {
		weights[i] *= 1 + 0.25*(h.passSum[i]/h.passes-h.failSum[i]/h.failures)
	}
	return weights
}

func (h *discoveryHistory) record(r *interestResult) {
	if h.level != r.Level {
		*h = discoveryHistory{level: r.Level}
	}
	sum := &h.failSum
	if r.Accepted {
		h.passes++
		sum = &h.passSum
	} else {
		h.failures++
	}
	for i, v := range r.Visual.features() {
		sum[i] += v
	}
}

func parameterDistance(def ParamDef, a, b string) float64 {
	if a == b {
		return 0
	}
	var span float64
	bits := 64
	switch d := def.TypedParamDef.(type) {
	case ParamDefFloat:
		span = d.max - d.min
		bits = 32 // Match the precision used by SetParamWithString.
	case ParamDefInt:
		span = float64(d.max - d.min)
	case ParamDefBool:
		if IsTrueValue(a) == IsTrueValue(b) {
			return 0
		}
	}
	if span > 0 {
		x, e1 := strconv.ParseFloat(a, bits)
		y, e2 := strconv.ParseFloat(b, bits)
		if e1 == nil && e2 == nil && !math.IsNaN(x-y) {
			// In-memory floats are formatted to six decimal places.
			if math.Abs(x-y) < 0.000001 {
				return 0
			}
			return unitScore(math.Abs(x-y) / span)
		}
	}
	return 1
}

// Patch JSON has no rendered preview. Compare the nearest saved settings
// without loading any preset onto the live pads or modifying the library.
func savedPatchNovelty(patch string, cancelled func() bool) (float64, error) {
	if patch == "*" {
		patch = "ABCD"
	}
	var candidates []map[string]string
	for _, pad := range patch {
		if p := Patchs[string(pad)]; p != nil {
			candidates = append(candidates, p.params.paramsForCategory("patch"))
		}
	}
	dir := filepath.Join(PaletteDataPath(), SavedDir(), "patch")
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return 1, nil
	}
	if err != nil {
		return 0, err
	}
	nearest := make([]float64, len(candidates))
	for i := range nearest {
		nearest[i] = 1
	}
	for _, entry := range entries {
		if cancelled() {
			return 0, nil
		}
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		params, err := LoadParamsMapFromPath(filepath.Join(dir, entry.Name()))
		if err != nil {
			LogWarn("Skipping unreadable patch during discovery", "err", err)
			continue
		}
		saved := map[string]string{}
		for name, v := range params {
			if nested, ok := v.(map[string]any); ok {
				v = nested["value"]
			}
			if s, ok := v.(string); ok {
				saved[name] = s
			}
		}
		for i, current := range candidates {
			nearest[i] = math.Min(nearest[i], visualDistance(current, saved))
		}
	}
	sum := 0.0
	for _, d := range nearest {
		sum += d
	}
	if len(nearest) == 0 {
		return 0, nil
	}
	return sum / float64(len(nearest)), nil
}
