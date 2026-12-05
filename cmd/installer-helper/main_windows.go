package main

import (
	"errors"
	"fmt"
	"os"
)

const (
	exitOK         = 0
	exitUsage      = 1
	exitPath       = 2
	exitPermission = 3
	exitNotEmpty   = 4
	exitOS         = 5
	exitMismatch   = 6
	exitDowngrade  = 9
)

func main() {
	code, err := run(os.Args[1:])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
	}
	os.Exit(code)
}

func run(args []string) (int, error) {
	const usage = "expected check fresh <path>, prepare fresh <path>, check installed <path>, compare <installer-version> <registered-version>, or shortcut <link-path> <expected-exe>"
	if len(args) != 3 {
		return exitUsage, errors.New(usage)
	}
	switch {
	case args[0] == "shortcut":
		return checkShortcut(args[1], args[2])
	case args[0] == "compare":
		order, err := compareVersions(args[1], args[2])
		if err != nil {
			return exitUsage, err
		}
		if order < 0 {
			return exitDowngrade, nil
		}
	case args[0] == "check" && args[1] == "fresh":
		return checkPath(args[2], checkFresh)
	case args[0] == "prepare" && args[1] == "fresh":
		return checkPath(args[2], prepareFresh)
	case args[0] == "check" && args[1] == "installed":
		return checkPath(args[2], checkInstalled)
	default:
		return exitUsage, errors.New(usage)
	}
	return exitOK, nil
}
