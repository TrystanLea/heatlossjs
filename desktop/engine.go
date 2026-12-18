package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"strings"

	heatlossjs "github.com/TrystanLea/heatlossjs"
	"github.com/dop251/goja"
)

// The web app's own calculation, run without a browser so that there is only one
type engine struct{ vm *goja.Runtime }

// In the order that floorplan.html loads them
var scripts = []string{
	"heatlossjs/ufh.js", "heatlossjs/calc.js", "floorplan/floorplan_model.js", "floorplan/auto_sizer.js",
	"floorplan/ufh_designer.js", "floorplan/wall_check.js", "floorplan/plan_file.js",
}

//go:embed drawing.js
var drawingScript string

const engineSetup = `var console = { log: function() {} };
var config = {};`

const engineCommands = `
function open_file(src) {
	var contents = JSON.parse(src);
	return { plan: plan_file.read(contents), generated: plan_file.has_generated(contents) };
}
function command_check(src) { open_file(src); return ""; }
function command_calc(src, as_json, by_room) {
	var file = open_file(src);
	var report = plan_file.report(file.plan);
	if (file.generated) report.warnings.push("This file has settings, rooms or radiators outside \"floorplan\", which are used over those inside it. " +
		"To edit the plan directly, first remove every key except \"floorplan\", or make a change with the file open in heatlossjs");
	return as_json ? JSON.stringify(report, null, 2)+"\n" : plan_file.report_text(report, by_room);
}
function command_image(src, floor, edges) {
	return JSON.stringify(plan_drawing(open_file(src).plan, floor, edges));
}
function command_new(name) {
	var plan = floorplan_model.default_plan();
	plan.project_name = name;
	return plan_file.write(plan_file.normalize(plan), {});
}`

func newEngine() (*engine, error) {
	vm := goja.New()
	if _, err := vm.RunString(engineSetup); err != nil {
		return nil, err
	}
	for _, name := range scripts {
		src, err := fs.ReadFile(heatlossjs.Files, name)
		if err != nil {
			return nil, err
		}
		if _, err := vm.RunScript(name, string(src)); err != nil {
			return nil, err
		}
	}
	if _, err := vm.RunScript("drawing.js", drawingScript); err != nil {
		return nil, err
	}
	_, err := vm.RunString(engineCommands)
	return &engine{vm}, err
}

func (e *engine) call(name string, args ...any) (string, error) {
	fn, ok := goja.AssertFunction(e.vm.Get(name))
	if !ok {
		return "", errors.New("no function " + name)
	}
	values := make([]goja.Value, len(args))
	for i, a := range args {
		values[i] = e.vm.ToValue(a)
	}
	result, err := fn(goja.Undefined(), values...)
	var thrown *goja.Exception
	if errors.As(err, &thrown) {
		// Only the message for the errors that plan_file.js throws, others are bugs
		if o, ok := thrown.Value().(*goja.Object); ok && o.Get("name").String() == "Error" {
			return "", errors.New(o.Get("message").String())
		}
		return "", fmt.Errorf("the calculation failed: %s", thrown.String())
	}
	if err != nil {
		return "", err
	}
	return result.String(), nil
}

// Checks that it is JSON, with the line of the mistake if not
func checkJSON(data []byte) error {
	var v any
	err := json.Unmarshal(data, &v)
	var syntax *json.SyntaxError
	if errors.As(err, &syntax) {
		line := 1 + bytes.Count(data[:min(int(syntax.Offset), len(data))], []byte("\n"))
		return fmt.Errorf("not valid JSON, line %d: %s", line, strings.TrimPrefix(syntax.Error(), "json: "))
	}
	return err
}
