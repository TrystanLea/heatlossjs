// Package heatlossjs holds the web app's files for the desktop version, see desktop/.
// It is here, and not in www/, so that www/ has only what a web server should serve.
package heatlossjs

import (
	"embed"
	"io/fs"
)

// Files are listed one by one where a folder may also hold files that are not for release.
//
//go:embed www/index.html www/floorplan.html www/table.html
//go:embed www/floorplan/*.js www/floorplan/*.css
//go:embed www/cooling/*.js www/cooling/*.css
//go:embed www/heatlossjs/*.js www/heatlossjs/*.css www/heatlossjs/*.html www/heatlossjs/*.png
//go:embed www/lib/jquery-3.7.1.min.js www/lib/vue-3.5.47.global.prod.js www/lib/icon.svg
//go:embed www/examples/config_new.js www/examples/heatlossjs_midterrace_24Jul1826.json
//go:embed www/examples/heatlossjs_near_passivhaus_18Dec0906.json www/examples/weather_llanberis_2022.json
var embedded embed.FS

// Files is the content of www/, with paths as the pages use them
var Files = sub(embedded, "www")

//go:embed LICENSE.txt
var License string

func sub(files fs.FS, dir string) fs.FS {
	f, err := fs.Sub(files, dir)
	if err != nil {
		panic(err)
	}
	return f
}
