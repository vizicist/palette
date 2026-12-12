package kit

import (
	"encoding/json"
	"os"
	"strconv"
	"testing"
)

func TestRandomValuePreservesConfiguredRangesAndChoices(t *testing.T) {
	for iteration := 0; iteration < 100; iteration++ {
		f := RandomValueForParam(ParamDef{TypedParamDef: ParamDefFloat{min: 0, max: 10, randmin: 2.5, randmax: 3.5, hasRand: true}})
		if value, err := strconv.ParseFloat(f, 64); err != nil || value < 2.5 || value > 3.5 {
			t.Fatalf("float outside configured Rand range: %q", f)
		}
		i := RandomValueForParam(ParamDef{TypedParamDef: ParamDefInt{min: 0, max: 20, randmin: 3, randmax: 7, hasRand: true}})
		if value, err := strconv.Atoi(i); err != nil || value < 3 || value > 7 {
			t.Fatalf("integer outside configured Rand range: %q", i)
		}
		choice := RandomValueForParam(ParamDef{TypedParamDef: ParamDefString{values: []string{"circle", "square"}, hasRand: true}})
		if choice != "circle" && choice != "square" {
			t.Fatalf("invalid enum choice: %q", choice)
		}
	}
}

func TestRandomValuesPreservePinnedAndOptedOutSettings(t *testing.T) {
	for _, tc := range []struct {
		name string
		def  any
		want string
	}{
		{"disabled float", ParamDefFloat{min: 0, max: 1}, ""},
		{"disabled integer", ParamDefInt{min: 0, max: 10}, ""},
		{"disabled boolean", ParamDefBool{}, ""},
		{"disabled string", ParamDefString{values: []string{"left", "right"}}, ""},
		{"pinned string", ParamDefString{values: []string{"cursor", "random"}, randmax: "cursor", hasRand: true}, "cursor"},
		{"empty enum", ParamDefString{hasRand: true}, ""},
		{"always false", ParamDefBool{randmax: 0, hasRand: true}, "false"},
		{"always true", ParamDefBool{randmax: 1, hasRand: true}, "true"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := RandomValueForParam(ParamDef{TypedParamDef: tc.def}); got != tc.want {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestCategoryRandPreservesOptInAndCategoryBoundaries(t *testing.T) {
	old := ParamDefs
	t.Cleanup(func() { ParamDefs = old })
	ParamDefs = map[string]ParamDef{
		"visual.alpha":     {Category: "visual", TypedParamDef: ParamDefFloat{min: 0, max: 1, randmin: 0.5, randmax: 0.5, hasRand: true}},
		"visual.shape":     {Category: "visual", TypedParamDef: ParamDefString{values: []string{"circle"}, hasRand: true}},
		"visual.placement": {Category: "visual", TypedParamDef: ParamDefString{values: []string{"cursor", "random"}, randmax: "cursor", hasRand: true}},
		"visual.unchanged": {Category: "visual", TypedParamDef: ParamDefInt{min: 0, max: 10}},
		"sound.level":      {Category: "sound", TypedParamDef: ParamDefFloat{min: 0, max: 1, randmin: 1, randmax: 1, hasRand: true}},
	}
	raw, err := ParamRandomValuesForCategory("visual")
	if err != nil {
		t.Fatal(err)
	}
	var values map[string]string
	if err := json.Unmarshal([]byte(raw), &values); err != nil {
		t.Fatal(err)
	}
	if len(values) != 3 || values["visual.alpha"] != "0.500000" || values["visual.shape"] != "circle" || values["visual.placement"] != "cursor" {
		t.Errorf("unexpected category randomization: %v", values)
	}
}

func TestRandOverridesPersistAndProtectLockedValues(t *testing.T) {
	oldDefs, oldGlobal, oldOverrides := ParamDefs, GlobalParams, randOverrides.values
	t.Cleanup(func() { ParamDefs, GlobalParams, randOverrides.values = oldDefs, oldGlobal, oldOverrides })
	t.Setenv("PALETTE_DATAROOT", t.TempDir())
	t.Setenv("PALETTE_DATA", "default")
	if err := os.MkdirAll(ConfigDir(), 0755); err != nil {
		t.Fatal(err)
	}
	randOverrides.values = nil
	GlobalParams = nil
	ParamDefs = map[string]ParamDef{
		"visual.speed":    {Category: "visual", TypedParamDef: ParamDefFloat{min: 0, max: 1, randmin: 0.2, randmax: 0.2, hasRand: true}},
		"visual.quality":  {Category: "visual", TypedParamDef: ParamDefInt{min: 2, max: 5}},
		"visual.text":     {Category: "visual", TypedParamDef: ParamDefString{}},
		"sound.direction": {Category: "sound", TypedParamDef: ParamDefString{values: []string{"", "left"}}},
		"effect.1-tiles":  {Category: "effect", TypedParamDef: ParamDefBool{randmax: .5, hasRand: true}},
		"effect.2-tiles":  {Category: "effect", TypedParamDef: ParamDefBool{randmax: .5, hasRand: true}},
		"effect.1-bloom":  {Category: "effect", TypedParamDef: ParamDefBool{randmax: .5, hasRand: true}},
	}
	change := func(name string, enabled bool) {
		t.Helper()
		if err := setRandEnabled(name, enabled); err != nil {
			t.Fatal(err)
		}
	}
	change("visual.speed", false)
	change("visual.quality", true)
	change("effect.1-tiles", false)
	change("sound.direction", true)
	if err := setRandEnabled("visual.text", true); err == nil {
		t.Fatal("free text should not be eligible for Rand")
	}
	randOverrides.values = nil
	if err := loadRandOverrides(); err != nil {
		t.Fatal(err)
	}
	raw, err := randSettingsForCategory("visual")
	if err != nil {
		t.Fatal(err)
	}
	var settings map[string]randParamSetting
	if err := json.Unmarshal([]byte(raw), &settings); err != nil {
		t.Fatal(err)
	}
	if settings["visual.speed"] != (randParamSetting{Available: true}) ||
		settings["visual.quality"] != (randParamSetting{Available: true, Enabled: true}) ||
		settings["visual.text"] != (randParamSetting{}) {
		t.Fatalf("Rand buttons should report the same participation used by the generator: %v", settings)
	}
	visual := randomParamsOnce("visual")
	if _, present := visual["visual.speed"]; present {
		t.Fatal("Rand modified a protected value")
	}
	if n, err := strconv.Atoi(visual["visual.quality"]); err != nil || n < 2 || n > 5 {
		t.Fatalf("opted-in value must use the parameter range, got %v", visual)
	}
	if got := randomParamsOnce("sound")["sound.direction"]; got != "left" {
		t.Fatalf("expected an eligible enum choice, got %q", got)
	}
	change("visual.speed", true)
	if got := randomParamsOnce("visual")["visual.speed"]; got != "0.200000" {
		t.Fatalf("re-enabled setting should restore its configured Rand range, got %q", got)
	}
	patch := &Patch{name: "A", params: NewParamValues()}
	if err := patch.SetParam("effect.1-tiles", "true"); err != nil {
		t.Fatal(err)
	}
	effects := randomParamsOnce("effect", patch)
	if _, present := effects["effect.1-tiles"]; present || effects["effect.2-tiles"] != "false" || effects["effect.1-bloom"] != "true" {
		t.Fatalf("Rand should preserve the locked effect and avoid activating its other bank: %v", effects)
	}
}
