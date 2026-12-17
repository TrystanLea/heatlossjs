package main

import (
	"os"
	"os/exec"
	"path/filepath"
)

func detach(cmd *exec.Cmd) {}

func closeProcess(p *os.Process) { p.Kill() }

var stopSignals = []os.Signal{os.Interrupt}

// Chrome keeps this file open, and Windows deletes it when Chrome ends
func profileInUse(profile string) bool {
	_, err := os.Stat(filepath.Join(profile, "lockfile"))
	return err == nil
}
