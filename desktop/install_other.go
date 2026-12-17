//go:build !linux

package main

import "errors"

func install() error { return errors.New("-install is only for Linux") }
