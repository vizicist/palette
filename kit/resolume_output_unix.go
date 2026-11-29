//go:build !windows

package kit

func resolumeSimpleOutputPath(executable string) (string, error) {
	// Palette's native Spout preview receivers are Windows-only.
	return "", nil
}
