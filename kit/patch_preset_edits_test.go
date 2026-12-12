package kit

import "testing"

func TestRandSeekCategorySaveCreatesOnlyNewPreset(t *testing.T) {
	InitLog("")
	t.Setenv("PALETTE_DATAROOT", t.TempDir())
	t.Setenv("PALETTE_DATA", "default")
	oldDefs := ParamDefs
	t.Cleanup(func() { ParamDefs = oldDefs })
	ParamDefs = map[string]ParamDef{
		"visual.size":   {Category: "visual", Init: "4", TypedParamDef: ParamDefInt{max: 10}},
		"effect.1-blur": {Category: "effect", Init: "true", TypedParamDef: ParamDefBool{}},
	}
	p := &Patch{name: "A", params: NewParamValues(), presetName: "Original"}
	p.SetDefaultValues()
	for category, key := range map[string]string{"visual": "visual.size", "effect": "effect.1-blur"} {
		args := map[string]string{"category": category, "filename": "Crystal Orbit", "createonly": "true"}
		if _, err := p.API("save", args); err != nil {
			t.Fatal(err)
		}
		if _, err := p.API("save", args); err == nil {
			t.Fatal("duplicate save succeeded")
		}
		saved, err := LoadParamsMapOfCategory(category, "Crystal Orbit")
		if err != nil || len(saved) != 1 || saved[key] != ParamDefs[key].Init || p.presetName != "Original" {
			t.Fatalf("unexpected %s preset %+v, %v", category, saved, err)
		}
	}
}

func TestPatchPresetEditsFollowCategoryLoadAndSave(t *testing.T) {
	InitLog("")
	t.Setenv("PALETTE_DATAROOT", t.TempDir())
	t.Setenv("PALETTE_DATA", "default")
	oldDefs := ParamDefs
	t.Cleanup(func() { ParamDefs = oldDefs })
	ParamDefs = map[string]ParamDef{
		"misc.quantstyle": {Category: "misc", Init: "none", TypedParamDef: ParamDefString{}},
		"sound.pitchmin":  {Category: "sound", Init: "33", TypedParamDef: ParamDefInt{max: 127}},
	}
	patch := &Patch{name: "A", params: NewParamValues()}
	patch.SetDefaultValues()
	load := func(category, name string, values ParamsMap) {
		t.Helper()
		if err := patch.loadNamedPreset(category, name, values, "", false); err != nil {
			t.Fatal(err)
		}
	}
	check := func(name string, dirty bool) {
		t.Helper()
		if got := patch.presetEdits(); got != (patchPresetEdits{Name: name, Dirty: dirty}) {
			t.Fatalf("edits = %+v, want name %q with dirty=%t", got, name, dirty)
		}
	}
	load("patch", "!!!E017", ParamsMap{"misc.quantstyle": "none"})
	check("!!!E017", false)
	load("sound", "Brighter", ParamsMap{"sound.pitchmin": "48"})
	check("!!!E017", true)
	if err := patch.SetParam("sound.pitchmin", "33"); err != nil {
		t.Fatal(err)
	}
	check("!!!E017", false)
	load("sound", "Brighter", ParamsMap{"sound.pitchmin": "48"})
	if err := patch.SaveAndAlert("patch", "!!!E017"); err != nil {
		t.Fatal(err)
	}
	check("!!!E017", false)
	saved, err := LoadParamsMapOfCategory("patch", "!!!E017")
	if err != nil || saved["sound.pitchmin"] != "48" {
		t.Fatalf("saved patch does not contain edited value: %v (%v)", saved, err)
	}
	load("sound", "Lower", ParamsMap{"sound.pitchmin": "40"})
	args := map[string]string{"category": "patch", "filename": "!!!E017", "createonly": "true"}
	if _, err := patch.API("save", args); err == nil {
		t.Fatal("create-only save overwrote the original preset")
	}
	check("!!!E017", true)
	args["filename"] = "!!!E017 Copy"
	if _, err := patch.API("save", args); err != nil {
		t.Fatal(err)
	}
	check("!!!E017 Copy", false)
	for name, want := range map[string]string{"!!!E017": "48", "!!!E017 Copy": "40"} {
		saved, err := LoadParamsMapOfCategory("patch", name)
		if err != nil || saved["sound.pitchmin"] != want {
			t.Fatalf("preset %q: want pitchmin %s, got %v (%v)", name, want, saved, err)
		}
	}
	load("quad", "Full Quad", ParamsMap{})
	check("", false)
}
