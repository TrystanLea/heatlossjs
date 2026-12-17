package main

import (
	_ "embed"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const usage = `heatlossjs                     open the floor plan builder
heatlossjs house.json          open a window on a file. Changes made in the window are saved
                               to the file, and changes to the file show in the window.
heatlossjs new house.json      make a file with an empty plan
heatlossjs calc house.json     heat loss, emitters and warnings. With -rooms for what each room
                               loses heat through, -json for all the figures.
heatlossjs image house.json    picture of the plan, to house-plan.png or the .png named after it.
                               With -floor "Ground floor" for one floor, -edges to number the walls.
heatlossjs guide               how to design a house with these commands, for AI agents

Options
`

//go:embed guide.md
var guide string

func guideCommand(w io.Writer, args []string) error {
	_, err := io.WriteString(w, guide)
	return err
}

// Parses flags before, between and after the other arguments, which it returns
func parseArgs(flags *flag.FlagSet, args []string) ([]string, error) {
	var rest []string
	for {
		if err := flags.Parse(args); err != nil {
			return nil, err
		}
		if flags.NArg() == 0 {
			return rest, nil
		}
		rest = append(rest, flags.Arg(0))
		args = flags.Args()[1:]
	}
}

// Reads a plan file and checks that it can be used
func readPlan(e *engine, path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if err = checkJSON(data); err == nil {
		_, err = e.call("command_check", string(data))
	}
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return data, nil
}

func calcCommand(w io.Writer, args []string) error {
	flags := flag.NewFlagSet("calc", flag.ContinueOnError)
	asJSON := flags.Bool("json", false, "all the figures, as JSON")
	byRoom := flags.Bool("rooms", false, "with what each room loses heat through")
	rest, err := parseArgs(flags, args)
	if err != nil {
		return err
	}
	if len(rest) != 1 {
		return errors.New("usage: heatlossjs calc house.json [-rooms] [-json]")
	}
	e, err := newEngine()
	if err != nil {
		return err
	}
	data, err := readPlan(e, rest[0])
	if err != nil {
		return err
	}
	out, err := e.call("command_calc", string(data), *asJSON, *byRoom)
	if err != nil {
		return err
	}
	_, err = io.WriteString(w, out)
	return err
}

func newCommand(w io.Writer, args []string) error {
	if len(args) != 1 || strings.HasPrefix(args[0], "-") {
		return errors.New("usage: heatlossjs new house.json")
	}
	path := args[0]
	e, err := newEngine()
	if err != nil {
		return err
	}
	text, err := e.call("command_new", strings.TrimSuffix(filepath.Base(path), filepath.Ext(path)))
	if err != nil {
		return err
	}
	// Never over an existing file
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	_, err = file.WriteString(text)
	if cerr := file.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		fmt.Fprintln(w, "Made "+path+"\nAI agents: read \"heatlossjs guide\" before working on it")
	}
	return err
}

// Opens a window on a file and returns, leaving heatlossjs running in the background, so that a
// program that ran this can carry on
func openFile(path string, o options) error {
	e, err := newEngine()
	if err != nil {
		return err
	}
	if _, err := readPlan(e, path); err != nil {
		return err
	}
	// The real file, as saving replaces it and would otherwise replace a link to it
	if path, err = filepath.Abs(path); err != nil {
		return err
	}
	if path, err = filepath.EvalSymlinks(path); err != nil {
		return err
	}

	base := baseURL(o.port)
	if _, ok := runningVersion(base); !ok {
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		args := []string{"-background", fmt.Sprintf("-port=%d", o.port)}
		if o.useDefault {
			args = append(args, "-browser")
		}
		if o.noBrowser {
			args = append(args, "-no-browser")
		}
		cmd := exec.Command(exe, append(args, path)...)
		detach(cmd)
		if err := cmd.Start(); err != nil {
			return err
		}
		ended := make(chan error, 1)
		go func() { ended <- cmd.Wait() }()
		for i := 0; ; i++ {
			if _, ok := runningVersion(base); ok {
				break
			}
			select {
			case <-ended:
				return fmt.Errorf("heatlossjs could not start. Port %d may be in use by another program, choose another with -port", o.port)
			case <-time.After(100 * time.Millisecond):
			}
			if i == 100 {
				return errors.New("heatlossjs did not start")
			}
		}
		fmt.Println("Opened " + path)
		return nil
	}
	if err := run(o, path); err != nil {
		return err
	}
	fmt.Println("Opened " + path)
	return nil
}
