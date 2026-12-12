package kit

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math/rand"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"
)

var randOverrides = struct {
	sync.RWMutex
	values map[string]bool
}{values: make(map[string]bool)}

func loadRandOverrides() error {
	path := ConfigFilePath("paramrand.json")
	values := make(map[string]bool)
	data, err := os.ReadFile(path)
	switch {
	case err == nil:
		if err := json.Unmarshal(data, &values); err != nil {
			return fmt.Errorf("read Rand preferences: %w", err)
		}
	case !errors.Is(err, os.ErrNotExist):
		return err
	}
	randOverrides.Lock()
	defer randOverrides.Unlock()
	randOverrides.values = values
	return nil
}

// randDefinition returns the definition to use when enabled, and whether Rand
// is enabled by default. A zero definition means no values can be generated.
func randDefinition(def ParamDef) (ParamDef, bool) {
	configured := false
	switch typed := def.TypedParamDef.(type) {
	case ParamDefFloat:
		configured = typed.hasRand
		if !configured {
			typed.randmin, typed.randmax = typed.min, typed.max
		}
		typed.hasRand = true
		def.TypedParamDef = typed
	case ParamDefInt:
		configured = typed.hasRand
		if !configured {
			typed.randmin, typed.randmax = typed.min, typed.max
		}
		typed.hasRand = true
		def.TypedParamDef = typed
	case ParamDefBool:
		configured = typed.hasRand
		if !configured {
			typed.randmax = 0.5
		}
		typed.hasRand = true
		def.TypedParamDef = typed
	case ParamDefString:
		choices := typed.values
		if typed.randchoices != nil {
			choices = typed.randchoices
		}
		if typed.randmax == "" && !slices.ContainsFunc(choices, func(choice string) bool { return choice != "" }) {
			return ParamDef{}, false
		}
		configured = typed.hasRand
		if !configured {
			typed.randchoices = slices.DeleteFunc(slices.Clone(choices), func(choice string) bool { return choice == "" })
		}
		typed.hasRand = true
		def.TypedParamDef = typed
	default:
		return ParamDef{}, false
	}
	return def, configured
}

type randParamSetting struct {
	Enabled   bool `json:"enabled"`
	Available bool `json:"available"`
}

func randEnabled(overrides map[string]bool, name string, configured bool) bool {
	if enabled, ok := overrides[name]; ok {
		return enabled
	}
	return configured
}

func randSettingsForCategory(category string) (string, error) {
	randOverrides.RLock()
	defer randOverrides.RUnlock()
	settings := make(map[string]randParamSetting)
	for name, def := range ParamDefs {
		if def.Category != category && category != "*" {
			continue
		}
		usable, configured := randDefinition(def)
		available := usable.TypedParamDef != nil
		settings[name] = randParamSetting{Enabled: available && randEnabled(randOverrides.values, name, configured), Available: available}
	}
	data, err := json.Marshal(settings)
	return string(data), err
}

func setRandEnabled(name string, enabled bool) error {
	def, ok := ParamDefs[name]
	if !ok {
		return fmt.Errorf("unknown parameter %q", name)
	}
	usable, configured := randDefinition(def)
	if usable.TypedParamDef == nil {
		return fmt.Errorf("no random values are defined for %q", name)
	}
	randOverrides.Lock()
	defer randOverrides.Unlock()
	if enabled == randEnabled(randOverrides.values, name, configured) {
		return nil
	}
	updated := make(map[string]bool, len(randOverrides.values)+1)
	maps.Copy(updated, randOverrides.values)
	if enabled == configured {
		delete(updated, name)
	} else {
		updated[name] = enabled
	}
	data, err := json.MarshalIndent(updated, "", "    ")
	if err != nil {
		return err
	}
	if err := WriteFileAtomic(ConfigFilePath("paramrand.json"), append(data, '\n'), 0644); err != nil {
		return err
	}
	randOverrides.values = updated
	return nil
}

// Ordinary parameter generation and effect-count selection.
func randomParamsOnce(category string, targets ...*Patch) map[string]string {
	randOverrides.RLock()
	defer randOverrides.RUnlock()
	m := map[string]string{}
	lockedEffects := map[string]bool{}
	for name, def := range ParamDefs {
		if def.Category != category && category != "*" {
			continue
		}
		usable, configured := randDefinition(def)
		if !randEnabled(randOverrides.values, name, configured) {
			if plugin, ok := effectSwitchPlugin(name, def); ok && !lockedEffects[plugin] {
				for _, patch := range targets {
					if patch.GetBool(name) {
						lockedEffects[plugin] = true
						break
					}
				}
			}
			continue
		}
		if value := RandomValueForParam(usable); value != "" {
			m[name] = value
		}
	}
	if category == "effect" || category == "*" {
		count := 3
		if GlobalParams != nil {
			if configured, err := GetParamInt("global.randeffectcount"); err == nil {
				count = configured
			}
		}
		setRandomEffectCount(m, count, lockedEffects)
	}
	return m
}

func effectSwitchPlugin(name string, def ParamDef) (string, bool) {
	if def.Category != "effect" || strings.Contains(name, ":") {
		return "", false
	}
	if _, ok := def.TypedParamDef.(ParamDefBool); !ok {
		return "", false
	}
	_, plugin, found := strings.Cut(strings.TrimPrefix(name, "effect."), "-")
	return plugin, found
}

// Randomize only participating switches. A plugin already active on any
// targeted pad with R off keeps its slot and its other bank stays bypassed
// if that bank participates in this draw.
func setRandomEffectCount(values map[string]string, count int, lockedEffects map[string]bool) {
	groups := map[string][]string{}
	for name := range values {
		plugin, ok := effectSwitchPlugin(name, ParamDefs[name])
		if !ok {
			continue
		}
		if !lockedEffects[plugin] {
			groups[plugin] = append(groups[plugin], name)
		}
		values[name] = "false"
	}
	names := make([]string, 0, len(groups))
	for name := range groups {
		names = append(names, name)
	}
	sort.Strings(names)
	rand.Shuffle(len(names), func(i, j int) { names[i], names[j] = names[j], names[i] })
	count -= len(lockedEffects)
	if count < 0 {
		count = 0
	}
	if count > len(names) {
		count = len(names)
	}
	for _, plugin := range names[:count] {
		banks := groups[plugin]
		values[banks[rand.Intn(len(banks))]] = "true"
	}
}
