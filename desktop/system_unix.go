//go:build !windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// In its own session, so that Ctrl+C in the terminal doesn't reach it directly
func detach(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}

// Asks a program to close, so that it can save its state
func closeProcess(p *os.Process) { p.Signal(syscall.SIGTERM) }

var stopSignals = []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP}

// Chrome's lock is a link to "hostname-pid", which is left behind after a crash
func profileInUse(profile string) bool {
	target, err := os.Readlink(filepath.Join(profile, "SingletonLock"))
	if err != nil {
		return false
	}
	pid, err := strconv.Atoi(target[strings.LastIndex(target, "-")+1:])
	return err == nil && pid > 0 && syscall.Kill(pid, 0) == nil
}

// Only needed on Windows
func openConsole() {}
