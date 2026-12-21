package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

func newServer(live *liveFiles) *httptest.Server {
	s := httptest.NewUnstartedServer(nil)
	s.Config.Handler = handler("http://"+s.Listener.Addr().String(), live, func() {})
	s.Start()
	return s
}

func get(t *testing.T, url string) (*http.Response, string) {
	t.Helper()
	r, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Body.Close()
	body, err := io.ReadAll(r.Body)
	if err != nil {
		t.Fatal(err)
	}
	return r, string(body)
}

// Every local file the pages use has to be in embed.go
func TestPagesAreComplete(t *testing.T) {
	s := newServer(newLiveFiles())
	defer s.Close()
	links := regexp.MustCompile(`(?:src|href)="([^"#:{}]+)"|getJSON\("([^"]+)"|"(examples/[^"]+)"`)
	for _, page := range []string{"floorplan.html", "index.html", "table.html", "heatlossjs/template.html", "floorplan/floorplan.js", "cooling/cooling_panel.js"} {
		r, body := get(t, s.URL+"/"+page)
		if r.StatusCode != 200 {
			t.Fatalf("%s: status %d", page, r.StatusCode)
		}
		found := 0
		for _, m := range links.FindAllStringSubmatch(body, -1) {
			found++
			link := m[1] + m[2] + m[3]
			r, _ := get(t, s.URL+"/"+link)
			if r.StatusCode != 200 {
				t.Errorf("%s uses %s: status %d", page, link, r.StatusCode)
			}
			path, _, _ := strings.Cut(link, "?")
			kind := r.Header.Get("Content-Type")
			if strings.HasSuffix(path, ".css") && !strings.HasPrefix(kind, "text/css") ||
				strings.HasSuffix(path, ".js") && !strings.HasPrefix(kind, "text/javascript") {
				t.Errorf("%s has type %s", link, kind)
			}
		}
		if found == 0 {
			t.Errorf("%s: no links found", page)
		}
	}
}

func TestRunningVersion(t *testing.T) {
	s := newServer(newLiveFiles())
	defer s.Close()
	if v, ok := runningVersion(s.URL); !ok || v != version {
		t.Errorf("got %q, %v", v, ok)
	}
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	if _, ok := runningVersion(other.URL); ok {
		t.Error("another program was taken for heatlossjs")
	}
}

func TestStopButton(t *testing.T) {
	stopped := false
	base := "http://127.0.0.1:8417"
	h := handler(base, newLiveFiles(), func() { stopped = true })
	for _, origin := range []string{"", "https://example.com", base} {
		r := httptest.NewRequest("POST", base+controlPath, nil)
		r.Header.Set("Origin", origin)
		h.ServeHTTP(httptest.NewRecorder(), r)
		if stopped != (origin == base) {
			t.Errorf("origin %q: stopped %v", origin, stopped)
		}
	}
}
