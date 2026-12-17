package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const smallHouse = `{"floorplan": {
	"project_name": "Small",
	"levels": [{"id": "L1", "name": "Ground floor", "height": 2.4}],
	"rooms": [
		{"name": "Living", "level": "L1", "points": [[0,0],[5,0],[5,4],[0,4]],
		 "radiators": [{"name": "K2 1200x600", "heat50k": 2051}]},
		{"name": "Hall", "level": "L1", "points": [[5.1,4],[5.1,0],[7,0],[7,4]], "temperature": 18}
	],
	"openings": [{"level": "L1", "kind": "window", "x": 2, "y": 0, "axis": "h", "width": 1.2, "height": 1.2}]
}}`

func writeTemp(t *testing.T, text string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "house.json")
	if err := os.WriteFile(path, []byte(text), 0o640); err != nil {
		t.Fatal(err)
	}
	return path
}

// A hand written plan with only the essentials, checked against a sum by hand
func TestCalc(t *testing.T) {
	var out strings.Builder
	if err := calcCommand(&out, []string{writeTemp(t, smallHouse), "-json"}); err != nil {
		t.Fatal(err)
	}
	var r struct {
		Building struct {
			HeatLoss float64 `json:"heat_loss_W"`
		}
		Rooms []struct {
			Name     string
			HeatLoss float64 `json:"heat_loss_W"`
		}
		Warnings []string
	}
	if err := json.Unmarshal([]byte(out.String()), &r); err != nil {
		t.Fatal(err)
	}
	// Living, defaults, 20 C inside, -3 C outside, 10 C ground, 18 C hall:
	//   external walls (5+4+5)*2.4 - 1.44 = 32.16 m2 * 0.3 * 23 = 221.9
	//   window 1.44*1.6*23 = 53.0, roof 20*0.15*23 = 69, floor 20*0.6*10 = 120
	//   wall to hall 4*2.4*1.7*2 = 32.6, air 0.33*0.5*48*23 = 182.2. Total 678.7
	if len(r.Rooms) != 2 || r.Rooms[0].Name != "Living" || r.Rooms[0].HeatLoss != 679 {
		t.Errorf("got %+v", r.Rooms)
	}
}

func TestCalcErrors(t *testing.T) {
	change := func(old, new string) string {
		if !strings.Contains(smallHouse, old) {
			t.Fatal("no " + old)
		}
		return strings.Replace(smallHouse, old, new, 1)
	}
	for name, c := range map[string]struct{ text, want string }{
		"syntax":       {change(`"heat50k": 2051`, `"heat50k": `), "line 6"},
		"no plan":      {`{}`, "does not contain a floor plan"},
		"floor":        {change(`"Hall", "level": "L1"`, `"Hall", "level": "L2"`), `Room "Hall" is on the floor "L2"`},
		"points":       {change(`[5,4]`, `["5",4]`), `Room "Living" needs "points"`},
		"crossed":      {change(`[5,4],[0,4]`, `[0,4],[5,4]`), "cross each other"},
		"same id":      {strings.ReplaceAll(smallHouse, `{"name"`, `{"id": "r1", "name"`), "already used"},
		"opening size": {change(`"width": 1.2, `, ``), `needs a "width"`},
	} {
		err := calcCommand(io.Discard, []string{writeTemp(t, c.text)})
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

func TestNew(t *testing.T) {
	path := filepath.Join(t.TempDir(), "my house.json")
	if err := newCommand(io.Discard, []string{path}); err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	if err := calcCommand(&out, []string{path}); err != nil || !strings.Contains(out.String(), "my house") {
		t.Errorf("%v %s", err, out.String())
	}
	if err := newCommand(io.Discard, []string{path}); err == nil {
		t.Error("made a file over an existing one")
	}
}

func TestLiveFile(t *testing.T) {
	path := writeTemp(t, smallHouse)
	live := newLiveFiles()
	id := live.add(path)
	s := newServer(live)
	defer s.Close()

	call := func(method, id, known, body string) (int, fileReply) {
		t.Helper()
		r, _ := http.NewRequest(method, s.URL+filePath+"?id="+id+"&known="+url.QueryEscape(known), strings.NewReader(body))
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var f fileReply
		json.NewDecoder(res.Body).Decode(&f)
		return res.StatusCode, f
	}

	_, first := call("GET", id, "", "")
	if first.Text != smallHouse || first.Name != "house.json" {
		t.Fatalf("got %+v", first)
	}
	if _, f := call("GET", id, first.Version, ""); f.Text != "" {
		t.Error("sent the text again")
	}
	status, saved := call("PUT", id, first.Version, `{"a": 1}`)
	if data, _ := os.ReadFile(path); status != 200 || string(data) != `{"a": 1}` {
		t.Errorf("save: %d %s", status, data)
	}
	if info, _ := os.Stat(path); info.Mode().Perm()&0o007 != 0 && os.PathSeparator == '/' {
		t.Errorf("permissions changed to %v", info.Mode())
	}

	// Changed by another program since: neither version is lost
	os.WriteFile(path, []byte(`{"theirs": 1}`), 0o640)
	status, f := call("PUT", id, saved.Version, `{"mine": 1}`)
	if data, _ := os.ReadFile(path); status != 409 || f.Text != `{"theirs": 1}` || string(data) != `{"theirs": 1}` {
		t.Errorf("conflict: %d %+v %s", status, f, data)
	}
	if status, _ := call("PUT", id, f.Version, `{"cut off": `); status == 200 {
		t.Error("saved invalid JSON")
	}
	if status, _ := call("GET", "wrong", "", ""); status != 404 {
		t.Errorf("wrong id: %d", status)
	}
	if list, _ := os.ReadDir(filepath.Dir(path)); len(list) != 1 {
		t.Errorf("files left behind: %v", list)
	}
}

func TestAccess(t *testing.T) {
	live := newLiveFiles()
	s := newServer(live)
	defer s.Close()
	path := writeTemp(t, smallHouse)
	open := func(token, host string) int {
		r, _ := http.NewRequest("POST", s.URL+openPath, strings.NewReader(path))
		r.Header.Set("X-Heatlossjs-Token", token)
		if host != "" {
			r.Host = host
		}
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	if c := open("", ""); c != 403 {
		t.Errorf("no token: %d", c)
	}
	if c := open(live.token, "example.com"); c != 403 {
		t.Errorf("other host name: %d", c)
	}
	if c := open(live.token, ""); c != 200 {
		t.Errorf("with token: %d", c)
	}
}
