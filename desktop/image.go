package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/goregular"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"
	"golang.org/x/image/vector"
)

// What plan_drawing() in drawing.js returns
type drawing struct {
	Width, Height int
	Shapes        []shape
}

type shape struct {
	Points [][2]float64
	Fill   [3]uint8

	Line   [4]float64
	Width  float64
	Colour [3]uint8

	Text  string
	X, Y  float64
	Size  float64
	Align string
}

func imageCommand(w io.Writer, args []string) error {
	flags := flag.NewFlagSet("image", flag.ContinueOnError)
	floor := flags.String("floor", "", "only the floor with this name")
	edges := flags.Bool("edges", false, "number the edges of the rooms")
	rest, err := parseArgs(flags, args)
	if err != nil {
		return err
	}
	if len(rest) < 1 || len(rest) > 2 {
		return errors.New(`usage: heatlossjs image house.json [plan.png] [-floor "Ground floor"] [-edges]`)
	}
	out := strings.TrimSuffix(rest[0], filepath.Ext(rest[0])) + "-plan.png"
	if len(rest) == 2 {
		out = rest[1]
	}
	// Also so that the plan can't be overwritten by mistake
	if !strings.EqualFold(filepath.Ext(out), ".png") {
		return fmt.Errorf("the picture is a PNG, give it a name that ends in .png instead of %s", out)
	}

	e, err := newEngine()
	if err != nil {
		return err
	}
	data, err := readPlan(e, rest[0])
	if err != nil {
		return err
	}
	text, err := e.call("command_image", string(data), *floor, *edges)
	if err != nil {
		return err
	}
	var d drawing
	if err := json.Unmarshal([]byte(text), &d); err != nil {
		return err
	}
	img, err := d.paint()
	if err != nil {
		return err
	}
	file, err := os.Create(out)
	if err != nil {
		return err
	}
	err = png.Encode(file, img)
	if cerr := file.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		fmt.Fprintln(w, "Made "+out)
	}
	return err
}

func (d drawing) paint() (image.Image, error) {
	img := image.NewRGBA(image.Rect(0, 0, d.Width, d.Height))
	draw.Draw(img, img.Bounds(), image.White, image.Point{}, draw.Src)
	parsed, err := opentype.Parse(goregular.TTF)
	if err != nil {
		return nil, err
	}
	faces := map[float64]font.Face{}
	for _, s := range d.Shapes {
		switch {
		case s.Text != "":
			face := faces[s.Size]
			if face == nil {
				if face, err = opentype.NewFace(parsed, &opentype.FaceOptions{Size: s.Size, DPI: 72}); err != nil {
					return nil, err
				}
				defer face.Close()
				faces[s.Size] = face
			}
			drawText(img, face, s)
		case len(s.Points) > 0:
			fillPolygon(img, s.Points, s.Fill)
		default:
			fillPolygon(img, linePolygon(s.Line, s.Width), s.Colour)
		}
	}
	return img, nil
}

func uniform(c [3]uint8) *image.Uniform {
	return image.NewUniform(color.RGBA{c[0], c[1], c[2], 255})
}

func drawText(img draw.Image, face font.Face, s shape) {
	x, width := s.X, float64(font.MeasureString(face, s.Text))/64
	switch s.Align {
	case "middle":
		x -= width / 2
	case "end":
		x -= width
	}
	// 0.36: half the height of a capital letter
	dot := fixed.Point26_6{X: fixed.Int26_6(x * 64), Y: fixed.Int26_6((s.Y + s.Size*0.36) * 64)}
	(&font.Drawer{Dst: img, Src: uniform(s.Colour), Face: face, Dot: dot}).DrawString(s.Text)
}

// A line as a rectangle, with square ends so that corners are filled
func linePolygon(l [4]float64, width float64) [][2]float64 {
	dx, dy := l[2]-l[0], l[3]-l[1]
	n := math.Hypot(dx, dy)
	if n == 0 {
		return nil
	}
	dx, dy = dx/n*width/2, dy/n*width/2
	return [][2]float64{
		{l[0] - dx - dy, l[1] - dy + dx}, {l[2] + dx - dy, l[3] + dy + dx},
		{l[2] + dx + dy, l[3] + dy - dx}, {l[0] - dx + dy, l[1] - dy - dx},
	}
}

func fillPolygon(img draw.Image, points [][2]float64, fill [3]uint8) {
	if len(points) < 3 {
		return
	}
	x1, y1, x2, y2 := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for _, p := range points {
		x1, y1 = min(x1, p[0]), min(y1, p[1])
		x2, y2 = max(x2, p[0]), max(y2, p[1])
	}
	area := image.Rect(int(math.Floor(x1)), int(math.Floor(y1)), int(math.Ceil(x2)), int(math.Ceil(y2)))
	if area.Empty() || !area.In(img.Bounds()) {
		return
	}
	r := vector.NewRasterizer(area.Dx(), area.Dy())
	for i, p := range points {
		x, y := float32(p[0]-float64(area.Min.X)), float32(p[1]-float64(area.Min.Y))
		if i == 0 {
			r.MoveTo(x, y)
		} else {
			r.LineTo(x, y)
		}
	}
	r.ClosePath()
	r.Draw(img, area, uniform(fill), image.Point{})
}
