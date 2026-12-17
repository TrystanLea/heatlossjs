package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

func detach(cmd *exec.Cmd) {}

func closeProcess(p *os.Process) { p.Kill() }

var stopSignals = []os.Signal{os.Interrupt}

// Chrome keeps this file open, and Windows deletes it when Chrome ends
func profileInUse(profile string) bool {
	_, err := os.Stat(filepath.Join(profile, "lockfile"))
	return err == nil
}

// It is built without a console so that none appears when it is double clicked. Started from a
// command prompt it has no output either, so use the prompt's. A pipe or file is left as it is.
func openConsole() {
	if _, err := os.Stdout.Stat(); err == nil {
		return
	}
	const parent = ^uintptr(0) // ATTACH_PARENT_PROCESS
	if ok, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("AttachConsole").Call(parent); ok == 0 {
		return
	}
	if out, err := os.OpenFile("CONOUT$", os.O_RDWR, 0); err == nil {
		os.Stdout, os.Stderr = out, out
	}
}
