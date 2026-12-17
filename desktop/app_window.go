package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// A browser that can show a page in a window of its own, without tabs or an address bar
type appBrowser struct {
	path    string
	profile string // of heatlossjs only, which holds its autosaved plans
}

func settingsDir() (string, error) {
	config, err := os.UserConfigDir()
	if runtime.GOOS == "windows" {
		config, err = os.UserCacheDir() // AppData\Local, as the browser profile shouldn't roam
	}
	return filepath.Join(config, "heatlossjs"), err
}

func findAppBrowser() *appBrowser {
	settings, err := settingsDir()
	if err != nil {
		return nil
	}
	for _, name := range browserPaths() {
		path, err := exec.LookPath(name)
		if err != nil {
			continue
		}
		profile := filepath.Join(settings, "browser")
		if snap := snapName(path); snap != "" {
			// Snaps can't write to hidden folders in the home folder
			home, err := os.UserHomeDir()
			if err != nil {
				continue
			}
			profile = filepath.Join(home, "snap", snap, "common", "heatlossjs")
		}
		if os.MkdirAll(profile, 0o700) != nil {
			continue
		}
		return &appBrowser{path, profile}
	}
	return nil
}

func browserPaths() []string {
	switch runtime.GOOS {
	case "windows":
		var paths []string
		for _, p := range []string{
			`Microsoft\Edge\Application\msedge.exe`,
			`Google\Chrome\Application\chrome.exe`,
			`BraveSoftware\Brave-Browser\Application\brave.exe`,
		} {
			for _, v := range []string{"ProgramFiles(x86)", "ProgramFiles", "LocalAppData"} {
				if dir := os.Getenv(v); dir != "" {
					paths = append(paths, filepath.Join(dir, p))
				}
			}
		}
		return paths
	case "darwin":
		var paths []string
		for _, app := range []string{"Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"} {
			p := "/Applications/" + app + ".app/Contents/MacOS/" + app
			paths = append(paths, p, filepath.Join(os.Getenv("HOME"), p))
		}
		return paths
	}
	return []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser",
		"microsoft-edge", "microsoft-edge-stable", "brave-browser", "brave"}
}

// The snap that a command belongs to, or ""
func snapName(path string) string {
	if strings.HasPrefix(path, "/snap/bin/") {
		return strings.SplitN(filepath.Base(path), ".", 2)[0]
	}
	// Ubuntu's chromium-browser is a script that starts the snap
	if filepath.Base(path) == "chromium-browser" {
		if _, err := os.Stat("/snap/bin/chromium"); err == nil {
			return "chromium"
		}
	}
	return ""
}

// Opens a window. If the profile is already in use the running browser opens it, and the
// command returned ends straight away.
func (b *appBrowser) open(url string) (*exec.Cmd, error) {
	args := []string{"--app=" + url, "--user-data-dir=" + b.profile,
		"--no-first-run", "--no-default-browser-check", "--disable-background-mode"}
	if runtime.GOOS == "linux" {
		// Nothing secret is kept, so don't ask to unlock the keyring
		args = append(args, "--password-store=basic", "--class=heatlossjs")
	}
	cmd := exec.Command(b.path, args...)
	detach(cmd)
	return cmd, cmd.Start()
}

// Waits until the browser is closed. False if it could not start.
func (b *appBrowser) wait(cmd *exec.Cmd) bool {
	started := time.Now()
	err := cmd.Wait()
	if err != nil && time.Since(started) < 5*time.Second && !profileInUse(b.profile) {
		return false
	}
	// The command also ends if it handed over to a browser that was already open
	for profileInUse(b.profile) {
		time.Sleep(time.Second)
	}
	return true
}

// Opens the default browser
func openBrowser(url string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	detach(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}
