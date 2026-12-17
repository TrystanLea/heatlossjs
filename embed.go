// Package heatlossjs holds the web app's files for the desktop version, see desktop/.
// It is here because go:embed can only reach files in and below its own folder.
package heatlossjs

import "embed"

// Files are listed one by one where a folder may also hold files that are not for release.
//
//go:embed index.html floorplan.html LICENSE.txt
//go:embed floorplan/*.js floorplan/*.css
//go:embed heatlossjs/*.js heatlossjs/*.css heatlossjs/*.html heatlossjs/*.png
//go:embed misc/jquery-3.7.1.min.js misc/vue-3.5.47.global.prod.js misc/icon.svg
//go:embed files/config_new.js files/heatlossjs_midterrace_24Jul1826.json
var Files embed.FS
