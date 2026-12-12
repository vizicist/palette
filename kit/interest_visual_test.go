package kit

import (
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func interestPattern(gray bool) *interestFrame {
	f := newInterestFrame(64, 64)
	for i := range f.rgb {
		x, y := i%64, i/64
		if x > 31 {
			x = 63 - x
		}
		if y > 31 {
			y = 63 - y
		}
		p := []interestPixel{{255, 0, 0}, {0, 255, 0}, {0, 0, 255}}[(x/8+y/8)%3]
		if gray {
			p = interestPixel{byte(60 + 140*((x/8+y/8)%2)), 0, 0}
			p.g, p.b = p.r, p.r
		}
		f.set(i, p.r, p.g, p.b)
	}
	return f
}

func TestInterestVisualPreferences(t *testing.T) {
	blank := newInterestFrame(64, 64)
	color, mono := interestPattern(false), interestPattern(true)
	m := measureVisual(blank, blank, color)
	g := measureVisual(blank, blank, mono)
	h := discoveryHistory{}
	weights := h.weights(0.5)
	if m.Richness < 0.95 || m.Harmony < 0.99 || m.score("color", 0, weights) < 0.8 || g.score("color", 0, weights) > 0.3 {
		t.Fatalf("color preference %+v / %+v", m, g)
	}
	var scattered [24]float64
	for i := range scattered {
		scattered[i] = 1
	}
	if _, harmony := colorScores(scattered, 24); harmony >= m.Harmony {
		t.Fatal("expected triadic harmony to beat scattered hues")
	}
	if g.Symmetry < 0.99 || g.score("geometry", 0, weights) < 0.8 {
		t.Fatalf("structured reflection %+v", g)
	}
	asymmetric := newInterestFrame(64, 64)
	for y := 3; y < 24; y++ {
		for x := 8; x < 28; x++ {
			asymmetric.set(y*64+x, 255, 255, 255)
		}
	}
	if a := measureVisual(blank, blank, asymmetric); a.score("geometry", 0, weights) >= g.score("geometry", 0, weights) {
		t.Fatal("geometry did not favor symmetry")
	}
	flat := newInterestFrame(64, 64)
	for i := range flat.rgb {
		flat.set(i, 255, 0, 0)
	}
	for _, unresponsive := range []visualMetrics{measureVisual(color, color, color), measureVisual(blank, blank, flat), measureVisual(blank, blank, blank), measureVisual(color, blank, color)} {
		for _, mode := range interestAlgorithms {
			if got := unresponsive.score(mode, 0, weights); got != 0 {
				t.Errorf("%s rewarded a blank, idle or flat output: %v", mode, got)
			}
		}
	}
	if m.score("painting", 0.67, weights) != 0.67 {
		t.Fatal("legacy score changed")
	}
}

func TestInterestTrails(t *testing.T) {
	base := newInterestFrame(64, 64)
	end, early := interestPattern(true), interestPattern(false)
	persist, evolve := measureTrail(base, end, end, end)
	if persist != 1 || evolve != 0 {
		t.Fatalf("static: %v %v", persist, evolve)
	}
	if p, e := measureTrail(base, end, base, base); p != 0 || e != 0 {
		t.Fatalf("flash: %v %v", p, e)
	}
	m := measureVisual(base, base, end)
	m.Persistence, m.Evolution = measureTrail(base, end, early, end)
	if m.score("motion", 0, discoveryFeatures{}) < 0.80 {
		t.Fatalf("evolving trail: %+v", m)
	}
}

func TestInterestDiscovery(t *testing.T) {
	old := ParamDefs
	t.Cleanup(func() { ParamDefs = old })
	ParamDefs = map[string]ParamDef{
		"visual.size":          {Category: "visual", TypedParamDef: ParamDefFloat{max: 1}},
		"effect.1-blur":        {Category: "effect", Init: "false", TypedParamDef: ParamDefBool{}},
		"effect.1-blur:amount": {Category: "effect", TypedParamDef: ParamDefFloat{max: 1}},
	}
	current := map[string]string{"visual.size": "0.500000", "effect.1-blur": "false", "effect.1-blur:amount": "1", "sound.volume": "0.3"}
	saved := map[string]string{"visual.size": "0.5", "effect.1-blur": "false", "effect.1-blur:amount": "0", "sound.volume": "1"}
	if d := visualDistance(current, saved); d != 0 {
		t.Fatalf("unheard and bypassed settings affected distance %v", d)
	}
	current["effect.1-blur"] = "true"
	if visualDistance(current, saved) != 1 {
		t.Fatal("ignored newly enabled effect")
	}
	novelty := 0.0
	m := measureVisual(newInterestFrame(64, 64), newInterestFrame(64, 64), interestPattern(false))
	m.Novelty = &novelty
	h := discoveryHistory{}
	initial := h.weights(0.5)
	if m.score("discovery", 0, initial) != 0 {
		t.Fatal("duplicate passed")
	}
	novelty = 1
	if m.score("discovery", 0, initial) < 0.8 {
		t.Fatal("novel, colorful geometry scored too low")
	}
	for i := 0; i < 2; i++ {
		h.record(&interestResult{Level: 0.5, Visual: m, Accepted: true})
		h.record(&interestResult{Level: 0.5, Visual: visualMetrics{Persistence: 1}})
	}
	if adjusted := h.weights(0.5); adjusted[0] <= initial[0] || adjusted[6] >= initial[6] || h.weights(0.8) != initial {
		t.Fatal("adaptive weights or threshold reset")
	}
}

func TestInterestProbe(t *testing.T) {
	for _, mode := range interestAlgorithms {
		t.Run(mode, func(t *testing.T) {
			active := map[int]bool{}
			var clears string
			var elapsed, screenedAt time.Duration
			id, captures, maxTouches := 0, 0, 0
			f := newInterestFrame(64, 64)
			probe := interestProbe{
				quickReject: true,
				transform:   interestCursorTransform{scaleX: 1, scaleY: 1},
				novelty: func(pads string, cancelled func() bool) (float64, error) {
					if pads != "*" {
						return 0, errors.New("wrong pads for novelty scan")
					}
					return 1, nil
				},
				level: func() float64 {
					if len(active) != 0 {
						t.Fatal("level read before release")
					}
					if len(clears) == 1 {
						screenedAt = elapsed
						return 0.5
					}
					if len(clears) != 4 {
						t.Fatal("unexpected additional screening step")
					}
					return 0.8
				},
				clear:     func(name string) { clears += name; f = newInterestFrame(64, 64) },
				cancelled: func() bool { return false }, sleep: func(d time.Duration) { elapsed += d },
				nextID:  func() int { id++; return id },
				capture: func() (*interestFrame, error) { captures++; return f, nil },
				send: func(id int, tag, event string, pos CursorPos) {
					if event == "up" {
						delete(active, id)
						return
					}
					active[id] = true
					if len(active) > maxTouches {
						maxTouches = len(active)
					}
					next := newInterestFrame(64, 64)
					copy(next.rgb, f.rgb)
					copy(next.luma, f.luma)
					f = next
					x, y := int(pos.X*64), int((1-pos.Y)*64)
					for dy := -2; dy <= 2; dy++ {
						for dx := -2; dx <= 2; dx++ {
							f.set((y+dy)*64+x+dx, 255, 255, 255)
						}
					}
				},
			}
			r := interestResult{Algorithm: mode, Patch: "*", Level: 0.1}
			if err := probe.evaluate(&r); err != nil {
				t.Fatal(err)
			}
			touches, frames, duration := 1, 36, 5400*time.Millisecond
			switch mode {
			case "multitouch":
				touches, frames, duration = 2, 52, 5100*time.Millisecond
			case "motion":
				frames, duration = 36, 5700*time.Millisecond
			case "discovery":
				touches, frames, duration = 2, 60, 8100*time.Millisecond
				if r.Visual.Novelty == nil || *r.Visual.Novelty != 1 {
					t.Fatal("missing Discovery comparison")
				}
			}
			t.Logf("screen %v, full %v, %d captures", screenedAt, elapsed, captures)
			if screenedAt <= 0 || screenedAt > 1500*time.Millisecond || elapsed != duration || r.EarlyRejection != "" {
				t.Fatalf("timing %v / %v, rejection %q", screenedAt, elapsed, r.EarlyRejection)
			}
			if maxTouches != touches || len(active) != 0 || clears != "ABCD" || r.Samples != 12*touches || captures != frames || math.IsNaN(r.Score) || r.Score < 0 || r.Score > 1 {
				t.Fatalf("probe events: touches=%d active=%v clears=%s captures=%d result=%+v", maxTouches, active, clears, captures, r)
			}
			if r.Level != 0.8 || r.Accepted != (mode == "painting" || mode == "multitouch") {
				t.Fatalf("unexpected response to white dots: %+v", r)
			}
		})
	}
}

func TestInterestQuickRejection(t *testing.T) {
	for _, mode := range interestAlgorithms {
		t.Run(mode, func(t *testing.T) {
			active, clears, captures := 0, 0, 0
			var elapsed time.Duration
			frame := newInterestFrame(32, 32)
			probe := interestProbe{
				level:     func() float64 { return 0.5 },
				clear:     func(string) { clears++ },
				sleep:     func(d time.Duration) { elapsed += d },
				cancelled: func() bool { return false },
				nextID:    func() int { return active + 1 },
				send: func(_ int, _, event string, _ CursorPos) {
					if event == "down" {
						active++
					} else if event == "up" {
						active--
					}
				},
				capture: func() (*interestFrame, error) { captures++; return frame, nil },
				novelty: func(string, func() bool) (float64, error) { return 1, nil },
			}
			r := interestResult{Algorithm: mode, Patch: "A"}
			if err := probe.evaluate(&r); err != nil {
				t.Fatal(err)
			}
			if active != 0 || clears != 4 || r.EarlyRejection != "" || r.Accepted || (mode == "discovery" && r.Visual.Novelty == nil) {
				t.Fatalf("default should evaluate all four strokes, got %d clears and %+v", clears, r)
			}
			clears, captures, elapsed = 0, 0, 0
			probe.quickReject = true
			probe.novelty = func(string, func() bool) (float64, error) { return 0, errors.New("early reject scanned presets") }
			r = interestResult{Algorithm: mode, Patch: "A"}
			if err := probe.evaluate(&r); err != nil {
				t.Fatal(err)
			}
			if active != 0 || clears != 1 || elapsed > 1500*time.Millisecond || captures > 13 || r.Score != 0 || r.EarlyRejection != "no response" || r.Accepted || r.Visual.Novelty != nil {
				t.Fatalf("early rejection: elapsed=%v active=%d clears=%d frames=%d result=%+v", elapsed, active, clears, captures, r)
			}
		})
	}
}

// Measure actual monitor capture and scheduling without driving live pads.
// Substitute a responsive pattern after capture so a blank desktop cannot
// short-circuit the benchmark. Run explicitly with -benchtime=1x.
func BenchmarkInterestFullProbe(b *testing.B) {
	for _, mode := range []string{"motion", "multitouch", "discovery"} {
		b.Run(mode, func(b *testing.B) {
			capture := interestMonitorCapture(-1)
			if _, err := capture(); err != nil {
				b.Skip(err)
			}
			frames := [2]*interestFrame{newInterestFrame(128, 128), newInterestFrame(128, 128)}
			for i := range frames[1].rgb {
				if (i/8+i/1024)%2 == 0 {
					frames[1].set(i, 255, 120, 50)
				}
			}
			index := 0
			probe := interestProbe{
				transform: interestCursorTransform{scaleX: 1, scaleY: 1},
				level:     func() float64 { return 0.5 },
				clear:     func(string) { index = 0 }, sleep: time.Sleep,
				cancelled: func() bool { return false }, nextID: func() int { return 1 },
				send: func(_ int, _, event string, _ CursorPos) {
					if event != "up" {
						index = 1 - index
					}
				},
				capture: func() (*interestFrame, error) {
					f, err := capture()
					if err != nil {
						return nil, err
					}
					f.rgb, f.luma = frames[index].rgb, frames[index].luma
					return f, nil
				},
				novelty: func(string, func() bool) (float64, error) { return 1, nil },
			}
			for b.Loop() {
				r := interestResult{Algorithm: mode, Patch: "A"}
				if err := probe.evaluate(&r); err != nil || r.EarlyRejection != "" {
					b.Fatalf("probe failed: %v, %s", err, r.EarlyRejection)
				}
			}
		})
	}
}

func TestInterestScreenAllowsRecovery(t *testing.T) {
	for _, mode := range interestAlgorithms {
		// A faint response with perfect remaining probes can just reach
		// 0.775 for painting and the response gate of the other modes.
		r := interestResult{Algorithm: mode, Samples: 3, Level: 0.8, Score: 0.3,
			Painting: PaintingMetrics{Response: 0.3},
			Visual:   visualMetrics{Response: 0.3, Multitouch: 0.1, Structure: 3, Composition: 3, Richness: 3, Harmony: 3, Symmetry: 3},
		}
		if r.screenFirstStroke() != "below threshold" {
			t.Errorf("%s: impossible score survived", mode)
		}
		r.Level = 0.775
		if r.screenFirstStroke() != "" {
			t.Errorf("%s: rejected a recoverable candidate", mode)
		}
	}
}

func TestInterestProbeReleasesBothTouches(t *testing.T) {
	for _, cancel := range []bool{true, false} {
		active, ids := 0, 0
		probe := interestProbe{
			clear: func(string) {}, sleep: func(time.Duration) {},
			cancelled: func() bool { return cancel && ids == 2 },
			nextID:    func() int { ids++; return ids },
			send: func(_ int, _, event string, _ CursorPos) {
				if event == "down" {
					active++
				} else if event == "up" {
					active--
				}
			},
			capture: func() (*interestFrame, error) {
				if active == 2 {
					return nil, errors.New("capture failure")
				}
				return newInterestFrame(8, 8), nil
			},
		}
		err := probe.evaluate(&interestResult{Algorithm: "multitouch", Patch: "A"})
		if (err == nil) != cancel || active != 0 || ids != 2 {
			t.Fatalf("cancel=%t err=%v active=%d ids=%d", cancel, err, active, ids)
		}
	}
}

func TestDiscoveryUsesNearestSavedPatch(t *testing.T) {
	oldDefs, oldPatches := ParamDefs, Patchs
	t.Cleanup(func() { ParamDefs, Patchs = oldDefs, oldPatches })
	t.Setenv("PALETTE_DATAROOT", t.TempDir())
	t.Setenv("PALETTE_DATA", "discovery")
	ParamDefs = map[string]ParamDef{"visual.size": {Category: "visual", TypedParamDef: ParamDefFloat{max: 1}}}
	p := NewParamValues()
	Patchs = map[string]*Patch{"A": {params: p}}
	if err := p.SetParamWithString("visual.size", "0.5"); err != nil {
		t.Fatal(err)
	}
	check := func(want float64) {
		t.Helper()
		d, err := savedPatchNovelty("A", func() bool { return false })
		if err != nil || d != want {
			t.Fatalf("novelty %v, want %v: %v", d, want, err)
		}
	}
	check(1)
	dir := filepath.Join(PaletteDataPath(), SavedDir(), "patch")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "a.json"), []byte(`{"params":{"visual.size":"1"}}`), 0644); err != nil {
		t.Fatal(err)
	}
	check(1)
	if err := os.WriteFile(filepath.Join(dir, "b.json"), []byte(`{"params":{"visual.size":{"value":"0.5"}}}`), 0644); err != nil {
		t.Fatal(err)
	}
	check(0)
}

func TestInterestSelector(t *testing.T) {
	defs, enums := ParamDefs, ParamEnums
	t.Cleanup(func() { ParamDefs, ParamEnums = defs, enums })
	t.Setenv("PALETTE_DATAROOT", "..")
	t.Setenv("PALETTE_DATA", "default")
	check := func() {
		t.Helper()
		if err := LoadParamEnums(); err != nil {
			t.Fatal(err)
		}
		if err := LoadParamDefs(); err != nil {
			t.Fatal(err)
		}
		def := ParamDefs["global.interestalgorithm"]
		if def.Init != "painting" || !slices.Equal(def.TypedParamDef.(ParamDefString).values, interestAlgorithms[:]) {
			t.Fatalf("selector %+v", def)
		}
		quick := ParamDefs["global.interestquickreject"]
		if _, ok := quick.TypedParamDef.(ParamDefBool); !ok || quick.Init != "false" {
			t.Fatalf("expected quick rejection to default to disabled, got %+v", quick)
		}
		raw, err := ParamDefsAsJSON()
		var ui map[string]any
		if err != nil || json.Unmarshal([]byte(raw), &ui) != nil || ui["global.interestalgorithm"] == nil || ui["global.interestquickreject"] == nil {
			t.Fatalf("missing selector for UI: %v", err)
		}
	}
	check()
	t.Setenv("PALETTE_DATAROOT", t.TempDir())
	if err := os.MkdirAll(ConfigDir(), 0755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"paramdefs.json", "paramenums.json"} {
		if err := os.WriteFile(filepath.Join(ConfigDir(), name), []byte("{}"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	check()
	if b, _ := os.ReadFile(ConfigFilePath("paramdefs.json")); string(b) != "{}" {
		t.Fatal("modified local definitions")
	}
}

func TestDiscoveryRecognizesLoadedPatch(t *testing.T) {
	defs, enums, patches := ParamDefs, ParamEnums, Patchs
	t.Cleanup(func() { ParamDefs, ParamEnums, Patchs = defs, enums, patches })
	t.Setenv("PALETTE_DATAROOT", "..")
	t.Setenv("PALETTE_DATA", "default")
	if err := LoadParamEnums(); err != nil {
		t.Fatal(err)
	}
	if err := LoadParamDefs(); err != nil {
		t.Fatal(err)
	}
	params, err := LoadParamsMapFromPath(filepath.Join(PaletteDataPath(), SavedDir(), "patch", "!!!E017.json"))
	if err != nil {
		t.Fatal(err)
	}
	p := NewParamValues()
	for name, d := range ParamDefs {
		if d.Category != "visual" && d.Category != "effect" {
			continue
		}
		v, ok := params[name].(string)
		if !ok {
			v = d.Init
		}
		if err := p.SetParamWithString(name, v); err != nil {
			t.Fatal(err)
		}
	}
	Patchs = map[string]*Patch{"A": {params: p}}
	if d, err := savedPatchNovelty("A", func() bool { return false }); err != nil || d != 0 {
		t.Fatalf("unchanged !!!E017 must have zero novelty, got %v, %v", d, err)
	}
}
