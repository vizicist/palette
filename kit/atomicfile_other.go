//go:build !windows

package kit

import "os"

func replaceFile(oldpath, newpath string) error {
	return os.Rename(oldpath, newpath)
}

// Link publishes the completed file and fails if the destination exists.
func publishNewFile(oldpath, newpath string) error {
	if err := os.Link(oldpath, newpath); err != nil {
		return err
	}
	LogIfError(os.Remove(oldpath))
	return nil
}
