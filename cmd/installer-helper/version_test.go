package main

import (
	"fmt"
	"testing"
)

func TestCompareVersions(t *testing.T) {
	tests := []struct {
		current, registered string
		want                int
	}{
		{"0.2.0", "0.2.0", 0},
		{"0.10.0", "0.2.0", 1},
		{"1.0.0", "2.0.0", -1},
		{"0.2.10", "0.2.9", 1},
		{"1.0.0", "1.0.0-rc.1", 1},
		{"1.0.0-rc.1", "1.0.0", -1},
		{"1.0.0-rc.10", "1.0.0-rc.2", 1},
		{"1.0.0-alpha", "1.0.0-alpha.1", -1},
		{"1.0.0-1", "1.0.0-alpha", -1},
		{"1.0.0-alpha", "1.0.0-beta", -1},
		{"1.0.0+build.1", "1.0.0+build.02", 0},
		{"9999999999999999999999999.0.0", "1.0.0", 1},
	}
	for _, test := range tests {
		t.Run(fmt.Sprintf("%s_vs_%s", test.current, test.registered), func(t *testing.T) {
			got, err := compareVersions(test.current, test.registered)
			if err != nil || got != test.want {
				t.Fatalf("compareVersions got (%d, %v), want (%d, nil)", got, err, test.want)
			}
		})
	}
}

func TestRejectInvalidVersions(t *testing.T) {
	for _, value := range []string{"", "v0.2.0", "0.2", "0.02.0", "0.2.0-beta.01", "0.2.0-", "0.2.0+", "0.2.0 ", "latest"} {
		t.Run(value, func(t *testing.T) {
			if _, err := compareVersions(value, "0.2.0"); err == nil {
				t.Fatal("accepted invalid installer version")
			}
			if _, err := compareVersions("0.2.0", value); err == nil {
				t.Fatal("accepted invalid registered version")
			}
		})
	}
}
