package kit

import (
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func resolumeSimpleOutputPath(executable string) (string, error) {
	var edition string
	switch strings.ToLower(filepath.Base(executable)) {
	case "avenue.exe":
		edition = "Resolume Avenue"
	case "arena.exe":
		edition = "Resolume Arena"
	default:
		return "", nil
	}
	// Use the Windows Documents location, including OneDrive/redirection.
	documents, err := windows.KnownFolderPath(windows.FOLDERID_Documents, 0)
	if err != nil {
		return "", err
	}
	return filepath.Join(documents, edition, "Preferences", "SimpleOutput.xml"), nil
}
