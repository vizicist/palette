//go:build !windows

package kit

import "fmt"

// Monitor capture is only implemented on Windows, where Resolume runs.
// Elsewhere the interestingness evaluation reports the error and records
// no acceptance score.
func captureInterestFrame(monitor int, w int, h int) (*interestFrame, error) {
	return nil, fmt.Errorf("interest capture not implemented on this platform")
}

func ListCaptureMonitors() (string, error) {
	return "", fmt.Errorf("interest capture not implemented on this platform")
}
