package kit

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"os"
	"path/filepath"
	"testing"
)

func TestResolumeOutputModePreservesDisplaySettings(t *testing.T) {
	const remainder = "\r\n<!-- keep the output mapping -->\r\n<Outputs><OutputDeviceDisplay name=\"Display 1\" deviceId=\"my-display\" fullscreen=\"1\"/></Outputs>\r\n</SimpleSetup>\r\n"
	for _, test := range []struct {
		name string
		root string
		mode int
	}{
		{"enable", `<SimpleSetup advancedModeEnabled="0" custom="keep">`, 1},
		{"disable", `<SimpleSetup advancedModeEnabled="1" custom="keep">`, 0},
		{"missing attribute", `<SimpleSetup custom="keep">`, 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "SimpleOutput.xml")
			prefix := "<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n"
			if err := os.WriteFile(path, []byte(prefix+test.root+remainder), 0o644); err != nil {
				t.Fatal(err)
			}
			if err := setResolumeAdvancedOutput(path, test.mode); err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var settings struct {
				Mode   int    `xml:"advancedModeEnabled,attr"`
				Custom string `xml:"custom,attr"`
			}
			if err := xml.Unmarshal(data, &settings); err != nil {
				t.Fatal(err)
			}
			if settings.Mode != test.mode || settings.Custom != "keep" {
				t.Fatalf("updated settings = %+v", settings)
			}
			if !bytes.HasPrefix(data, []byte(prefix)) || !bytes.HasSuffix(data, []byte(remainder)) {
				t.Fatal("changed content outside the root start tag")
			}
			if err := setResolumeAdvancedOutput(path, test.mode); err != nil {
				t.Fatal(err)
			}
			again, _ := os.ReadFile(path)
			if !bytes.Equal(data, again) {
				t.Fatal("applying the same output mode changed the file again")
			}
		})
	}
}

func TestResolumeOutputModeSupportsEmptySettings(t *testing.T) {
	path := filepath.Join(t.TempDir(), "SimpleOutput.xml")
	if err := os.WriteFile(path, []byte(`<SimpleSetup/>`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := setResolumeAdvancedOutput(path, 1); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(path)
	if string(data) != `<SimpleSetup advancedModeEnabled="1"/>` {
		t.Fatalf("unexpected empty settings: %s", data)
	}
}

func TestResolumeOutputModeLeavesInvalidOrAbsentSettingsAlone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "SimpleOutput.xml")
	if err := setResolumeAdvancedOutput(path, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("created settings for an unconfigured installation")
	}
	for _, input := range []string{`<SimpleSetup>`, `<Other advancedModeEnabled="0"/>`} {
		if err := os.WriteFile(path, []byte(input), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := setResolumeAdvancedOutput(path, 1); err == nil {
			t.Fatal("accepted invalid output preferences")
		}
		data, _ := os.ReadFile(path)
		if string(data) != input {
			t.Fatal("overwrote invalid output preferences")
		}
	}
	if err := setResolumeAdvancedOutput(path, 2); err == nil {
		t.Fatal("accepted a mode other than 0 or 1")
	}
}

func TestResolumeAdvancedModeParameterDefaultsToZero(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "data_default", "config", "paramdefs.json"))
	if err != nil {
		t.Fatal(err)
	}
	var definitions map[string]json.RawMessage
	if err := json.Unmarshal(data, &definitions); err != nil {
		t.Fatal(err)
	}
	var definition map[string]string
	if err := json.Unmarshal(definitions["global.resolumeadvancedmodeenabled"], &definition); err != nil {
		t.Fatal(err)
	}
	if definition["valuetype"] != "int" || definition["init"] != "0" || definition["min"] != "0" || definition["max"] != "1" {
		t.Fatalf("unexpected parameter definition: %v", definition)
	}
}
