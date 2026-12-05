package main

import (
	"cmp"
	"fmt"
	"regexp"
	"strings"
)

var semverPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`)

type version struct {
	core       []string
	prerelease []string
}

func parseVersion(value string) (version, error) {
	matches := semverPattern.FindStringSubmatch(value)
	if matches == nil {
		return version{}, fmt.Errorf("invalid version %q", value)
	}
	parsed := version{core: matches[1:4]}
	if matches[4] != "" {
		parsed.prerelease = strings.Split(matches[4], ".")
		for _, identifier := range parsed.prerelease {
			if len(identifier) > 1 && identifier[0] == '0' && isNumeric(identifier) {
				return version{}, fmt.Errorf("invalid version %q", value)
			}
		}
	}
	return parsed, nil
}

func isNumeric(identifier string) bool {
	return strings.IndexFunc(identifier, func(r rune) bool { return r < '0' || r > '9' }) == -1
}

func compareNumeric(a, b string) int {
	if order := cmp.Compare(len(a), len(b)); order != 0 {
		return order
	}
	return strings.Compare(a, b)
}

func compareVersions(current, registered string) (int, error) {
	a, err := parseVersion(current)
	if err != nil {
		return 0, err
	}
	b, err := parseVersion(registered)
	if err != nil {
		return 0, err
	}
	for i := range a.core {
		if order := compareNumeric(a.core[i], b.core[i]); order != 0 {
			return order, nil
		}
	}
	if len(a.prerelease) == 0 || len(b.prerelease) == 0 {
		return cmp.Compare(len(b.prerelease), len(a.prerelease)), nil
	}
	for i := 0; i < min(len(a.prerelease), len(b.prerelease)); i++ {
		left, right := a.prerelease[i], b.prerelease[i]
		if left == right {
			continue
		}
		switch {
		case isNumeric(left) && isNumeric(right):
			return compareNumeric(left, right), nil
		case isNumeric(left):
			return -1, nil
		case isNumeric(right):
			return 1, nil
		default:
			return strings.Compare(left, right), nil
		}
	}
	return cmp.Compare(len(a.prerelease), len(b.prerelease)), nil
}
