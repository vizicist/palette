package kit

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"os"
	"strconv"
)

// Resolume stores its choice between simple and advanced output separately
// from the advanced output preset. Prepare it before every actual launch,
// including automatic restarts: Palette may have stopped Resolume before it
// could save a choice made in the Output menu.
func prepareResolumeOutput(executable string) error {
	path, err := resolumeSimpleOutputPath(executable)
	if err != nil || path == "" {
		return err
	}
	enabled := 0
	if GlobalParams != nil {
		// Older installations may not have the new definition yet. Use its
		// default until their paramdefs.json has been updated.
		if value, err := GetParamInt("global.resolumeadvancedmodeenabled"); err == nil {
			enabled = value
		}
	}
	return setResolumeAdvancedOutput(path, enabled)
}

func setResolumeAdvancedOutput(path string, enabled int) error {
	if enabled != 0 && enabled != 1 {
		return fmt.Errorf("global.resolumeadvancedmodeenabled must be 0 or 1")
	}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil // No initialized Resolume settings to change yet.
	}
	if err != nil {
		return fmt.Errorf("read Resolume output preferences: %w", err)
	}
	var state struct {
		XMLName xml.Name `xml:"SimpleSetup"`
		Enabled string   `xml:"advancedModeEnabled,attr"`
	}
	if err := xml.Unmarshal(data, &state); err != nil {
		return fmt.Errorf("parse Resolume output preferences %s: %w", path, err)
	}
	value := strconv.Itoa(enabled)
	if state.Enabled == value {
		return nil
	}
	// Replace only the root start tag. Keep display assignments, preset data,
	// XML declaration, comments, and line endings in the rest of the file.
	decoder := xml.NewDecoder(bytes.NewReader(data))
	for {
		start := decoder.InputOffset()
		token, err := decoder.Token()
		if err != nil {
			return fmt.Errorf("read Resolume output root: %w", err)
		}
		root, ok := token.(xml.StartElement)
		if !ok {
			continue
		}
		end := decoder.InputOffset()
		found := false
		for i := range root.Attr {
			if root.Attr[i].Name.Local == "advancedModeEnabled" {
				root.Attr[i].Value = value
				found = true
				break
			}
		}
		if !found {
			root.Attr = append(root.Attr, xml.Attr{Name: xml.Name{Local: "advancedModeEnabled"}, Value: value})
		}
		var tag bytes.Buffer
		encoder := xml.NewEncoder(&tag)
		if err := encoder.EncodeToken(root); err != nil {
			return err
		}
		if err := encoder.Flush(); err != nil {
			return err
		}
		opening := tag.Bytes()
		if bytes.HasSuffix(data[start:end], []byte("/>")) {
			opening = append(opening[:len(opening)-1], '/', '>')
		}
		updated := append([]byte(nil), data[:start]...)
		updated = append(updated, opening...)
		updated = append(updated, data[end:]...)
		info, err := os.Stat(path)
		if err != nil {
			return err
		}
		return WriteFileAtomic(path, updated, info.Mode().Perm())
	}
}
