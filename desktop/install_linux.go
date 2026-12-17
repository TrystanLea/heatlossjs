package main

import (
	_ "embed"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

//go:embed icon.png
var icon []byte

// Adds heatlossjs to the applications menu, for this user
func install() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	data := os.Getenv("XDG_DATA_HOME")
	if data == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		data = filepath.Join(home, ".local", "share")
	}
	iconPath := filepath.Join(data, "icons", "hicolor", "512x512", "apps", "heatlossjs.png")
	entryPath := filepath.Join(data, "applications", "heatlossjs.desktop")
	// Quoting of the desktop entry specification: for the command, then for the file
	quoted := strings.NewReplacer(`\`, `\\\\`, `"`, `\\"`, "`", "\\\\`", `$`, `\\$`, `%`, `%%`).Replace(exe)
	entry := "[Desktop Entry]\nType=Application\nName=heatlossjs\nComment=Room by room heat loss calculator\n" +
		"Exec=\"" + quoted + "\"\nIcon=heatlossjs\nTerminal=false\nCategories=Science;Engineering;\nStartupWMClass=heatlossjs\n"
	for path, content := range map[string][]byte{iconPath: icon, entryPath: []byte(entry)} {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(path, content, 0o644); err != nil {
			return err
		}
	}
	fmt.Printf("Added heatlossjs to the applications menu. It starts %s, so run this again if you move it.\nTo remove it, delete:\n  %s\n  %s\n", exe, entryPath, iconPath)
	return nil
}
