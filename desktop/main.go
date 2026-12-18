// Desktop version of heatlossjs: serves the web app to this computer only and shows it in a
// window of its own, using a browser that is already installed.
package main

import (
	"errors"
	"flag"
	"fmt"
	"html"
	"io"
	"mime"
	"net"
	"net/http"
	neturl "net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"time"

	heatlossjs "github.com/TrystanLea/heatlossjs"
)

// The browser keeps autosaved plans by address, so the port has to be the same every time
const defaultPort = 8417

const versionPath = "/desktop-version"
const controlPath = "/desktop"
const versionPrefix = "heatlossjs desktop "

var version = "dev" // set by build.sh

const pageStyle = `<!doctype html><meta charset="utf-8"><title>heatlossjs</title>
<style>body{font-family:sans-serif;max-width:560px;margin:80px auto;padding:0 20px;line-height:1.5}</style>`

// Shown in the default browser if there is neither an app window nor a terminal to close
const controlPage = pageStyle + `<h2>heatlossjs is running</h2>
<p><a href="%s" target="_blank">Open the floor plan</a></p>
<p>Stop it here when you have finished.</p>
<form method="post"><button>Stop heatlossjs</button></form>`

const stoppedPage = pageStyle + `<h2>heatlossjs has stopped</h2><p>You can close this page.</p>`

type options struct {
	port       int
	useDefault bool // the default browser, not a window of its own
	noBrowser  bool
}

func main() {
	openConsole()
	if err := start(os.Args[1:]); err != nil && !errors.Is(err, flag.ErrHelp) {
		os.Exit(1)
	}
}

func start(args []string) error {
	// Commands only write to the terminal
	if len(args) > 0 {
		var command func(io.Writer, []string) error
		switch args[0] {
		case "calc":
			command = calcCommand
		case "guide":
			command = guideCommand
		case "image":
			command = imageCommand
		case "new":
			command = newCommand
		}
		if command != nil {
			err := command(os.Stdout, args[1:])
			if err != nil && !errors.Is(err, flag.ErrHelp) {
				fmt.Fprintln(os.Stderr, "Error: "+err.Error())
			}
			return err
		}
	}

	var o options
	flags := flag.NewFlagSet("heatlossjs", flag.ContinueOnError)
	flags.IntVar(&o.port, "port", defaultPort, "port to use, autosaved plans are kept separately for each")
	flags.BoolVar(&o.useDefault, "browser", false, "open in the default browser instead of a window of its own")
	flags.BoolVar(&o.noBrowser, "no-browser", false, "only serve the pages, do not open anything")
	background := flags.Bool("background", false, "used by heatlossjs itself")
	addToMenu := flags.Bool("install", false, "add heatlossjs to the applications menu (Linux)")
	showVersion := flags.Bool("version", false, "show the version and exit")
	flags.Usage = func() {
		fmt.Fprint(flags.Output(), usage)
		flags.VisitAll(func(f *flag.Flag) {
			if f.Name != "background" {
				fmt.Fprintf(flags.Output(), "  -%-12s %s\n", f.Name, f.Usage)
			}
		})
	}
	files, err := parseArgs(flags, args)
	if err != nil {
		return err
	}

	switch {
	case *showVersion:
		fmt.Println(versionPrefix + version)
	case *addToMenu:
		err = install()
	case len(files) > 1:
		err = errors.New("only one file can be opened at a time, see heatlossjs -help")
	case len(files) == 1 && *background:
		err = run(o, files[0])
	case len(files) == 1:
		err = openFile(files[0], o)
	default:
		err = run(o, "")
	}
	if err != nil {
		showError(err)
	}
	return err
}

func baseURL(port int) string { return fmt.Sprintf("http://127.0.0.1:%d", port) }

// file: the absolute path of a file to open a window on, or ""
func run(o options, file string) error {
	port, useDefault, noBrowser := o.port, o.useDefault, o.noBrowser
	base := baseURL(port)
	page := floorplanURL(base, "")

	var app *appBrowser
	if !useDefault && !noBrowser {
		app = findAppBrowser()
	}
	alreadyRunning := false
	showInDefault := func() {
		url := page
		if !hasTerminal() && !alreadyRunning {
			url = base + controlPath + "?page=" + neturl.QueryEscape(strings.TrimPrefix(page, base))
		}
		if err := openBrowser(url); err != nil {
			fmt.Println("Could not open the browser, open the address above in it.")
		}
	}

	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		running, ok := runningVersion(base)
		alreadyRunning = ok
		if !ok {
			return fmt.Errorf("Could not start on port %d: %w\n\n"+
				"If another program is using it, close that program or start heatlossjs with -port and another number.\n"+
				"Autosaved plans are kept separately for each port.", port, err)
		}
		if running != version {
			return fmt.Errorf("heatlossjs %s is already running. Close it first to use this version, %s.", running, version)
		}
		if file != "" {
			id, err := openInRunning(base, port, file)
			if err != nil {
				return err
			}
			page = floorplanURL(base, id)
		} else {
			fmt.Println("heatlossjs is already running at " + page)
		}
		if app != nil {
			if _, err := app.open(page); err != nil {
				showInDefault()
			}
		} else if !noBrowser {
			showInDefault()
		}
		// Give the browser a moment to start
		time.Sleep(time.Second)
		return nil
	}

	live := newLiveFiles()
	if err := live.saveToken(port); err != nil {
		fmt.Println("Files can't be opened from another heatlossjs command: " + err.Error())
	}
	if file != "" {
		page = floorplanURL(base, live.add(file))
	}

	done := make(chan struct{})
	var once sync.Once
	stop := func() { once.Do(func() { close(done) }) }

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, stopSignals...)
	go func() { <-signals; stop() }()

	server := &http.Server{Handler: handler(base, live, stop), ReadHeaderTimeout: 10 * time.Second}
	failed := make(chan error, 1)
	go func() { failed <- server.Serve(listener) }()

	fmt.Printf("heatlossjs %s is running at %s\n\n", version, page)
	var window *os.Process
	if app != nil {
		if cmd, err := app.open(page); err == nil {
			window = cmd.Process
			fmt.Println("It stops when you close its window, or press Ctrl+C here.")
			go func() {
				if app.wait(cmd) {
					stop()
				} else {
					fmt.Println("Could not open a window with " + app.path + ", using the default browser. Press Ctrl+C here to stop.")
					showInDefault()
				}
			}()
		} else {
			app = nil
		}
	}
	if app == nil {
		fmt.Println("Keep this open while you use it. To stop, press Ctrl+C.")
		if !noBrowser {
			showInDefault()
		}
	}

	select {
	case err := <-failed:
		return err
	case <-done:
	}
	if window != nil {
		closeProcess(window) // does nothing if it has ended
	}
	// Lets the reply to the stop button through
	time.Sleep(200 * time.Millisecond)
	if err := server.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
		return err
	}
	return nil
}

// Whether there is a terminal to show messages in and to stop heatlossjs from
func hasTerminal() bool {
	out, err := os.Stdout.Stat()
	if err != nil || out.Mode()&os.ModeCharDevice == 0 {
		return false
	}
	null, err := os.Stat(os.DevNull)
	return err != nil || !os.SameFile(out, null)
}

// In the terminal, and as a page in the browser if there is none
func showError(err error) {
	fmt.Fprintln(os.Stderr, "\n"+err.Error())
	if hasTerminal() {
		return
	}
	path := filepath.Join(os.TempDir(), fmt.Sprintf("heatlossjs-error-%d.html", os.Getpid()))
	text := strings.ReplaceAll(html.EscapeString(err.Error()), "\n", "<br>")
	file, ferr := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if ferr != nil {
		return
	}
	io.WriteString(file, pageStyle+"<h2>heatlossjs could not start</h2><p>"+text+"</p>")
	file.Close()
	if openBrowser("file:///"+strings.TrimPrefix(filepath.ToSlash(path), "/")) == nil {
		time.Sleep(time.Second)
	}
}

func handler(base string, live *liveFiles, stop func()) http.Handler {
	// Windows takes these from the registry, where other programs can have changed them
	for ext, kind := range map[string]string{
		".html": "text/html; charset=utf-8",
		".js":   "text/javascript; charset=utf-8",
		".css":  "text/css; charset=utf-8",
		".json": "application/json",
		".png":  "image/png",
		".svg":  "image/svg+xml",
	} {
		mime.AddExtensionType(ext, kind)
	}

	files := http.FileServer(http.FS(heatlossjs.Files))
	mux := http.NewServeMux()
	mux.HandleFunc(versionPath, func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, versionPrefix+version)
	})
	mux.HandleFunc(controlPath, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != http.MethodPost {
			page := r.URL.Query().Get("page")
			if !strings.HasPrefix(page, "/floorplan.html") {
				page = "/floorplan.html"
			}
			fmt.Fprintf(w, controlPage, html.EscapeString(page))
			return
		}
		// Only from the page itself, not from another site
		if r.Header.Get("Origin") != base {
			http.Error(w, "Not allowed", http.StatusForbidden)
			return
		}
		io.WriteString(w, stoppedPage)
		stop()
	})
	mux.HandleFunc("/LICENSE.txt", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		io.WriteString(w, heatlossjs.License)
	})
	mux.HandleFunc(openPath, live.serveOpen)
	mux.HandleFunc(filePath, live.serveFile)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		// so that a new version's files are used straight away
		w.Header().Set("Cache-Control", "no-cache")
		files.ServeHTTP(w, r)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Another site could point its own name at this computer, and then read the replies
		if "http://"+r.Host != base {
			http.Error(w, "Not allowed", http.StatusForbidden)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

// The version of heatlossjs that is already running, false if it is something else
func runningVersion(base string) (string, bool) {
	client := http.Client{Timeout: 2 * time.Second}
	r, err := client.Get(base + versionPath)
	if err != nil {
		return "", false
	}
	defer r.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(r.Body, 200))
	return strings.CutPrefix(string(body), versionPrefix)
}
