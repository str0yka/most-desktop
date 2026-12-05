package main

import (
	"encoding/binary"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestShortcutCommand(t *testing.T) {
	dir := t.TempDir()
	const variable = "MOST_SHORTCUT_TEST_ROOT"
	t.Setenv(variable, dir)
	expected := filepath.Join(dir, "Мост.exe")
	environment := shortcutFixture("%" + variable + `%\Мост.exe`)

	tests := []struct {
		name     string
		data     []byte
		expected string
		want     int
	}{
		{"environment", environment, expected, exitOK},
		{"case", environment, strings.ToLower(expected), exitOK},
		{"unrelated", environment, filepath.Join(dir, "Other.exe"), exitMismatch},
		{"relative expected", environment, "Мост.exe", exitUsage},
		{"no target", shortcutFixture(""), expected, exitMismatch},
		{"corrupt", []byte("not a shell link"), expected, exitOS},
		{"missing", nil, expected, exitOS},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			path := filepath.Join(dir, test.name+".lnk")
			if test.data != nil {
				if err := os.WriteFile(path, test.data, 0600); err != nil {
					t.Fatal(err)
				}
			}
			got, err := run([]string{"shortcut", path, test.expected})
			if got != test.want {
				t.Fatalf("shortcut exit = %d (%v), want %d", got, err, test.want)
			}
		})
	}
}

func TestShortcutCommandExplicitPath(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "Most.lnk")
	target := filepath.Join(dir, "Most.exe")
	executable, err := os.ReadFile(filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, executable, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MOST_SHORTCUT_TEST_ROOT", dir)
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path $env:MOST_SHORTCUT_TEST_ROOT 'Most.lnk'))
$shortcut.TargetPath = Join-Path $env:MOST_SHORTCUT_TEST_ROOT 'Most.exe'
$shortcut.Save()
`)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("create test shortcut: %v\n%s", err, output)
	}
	if code, err := run([]string{"shortcut", path, target}); code != exitOK || err != nil {
		resolved, resolveErr := shortcutTarget(path)
		t.Fatalf("shortcut exit = %d (%v), target %q (%v), want %q", code, err, resolved, resolveErr, target)
	}
}

// Build the ShellLinkHeader and the optional EnvironmentVariableDataBlock
// documented in [MS-SHLLINK]. Neither the link target nor Most is required.
func shortcutFixture(environmentPath string) []byte {
	const headerSize = 0x4c
	data := make([]byte, headerSize)
	binary.LittleEndian.PutUint32(data, headerSize)
	copy(data[4:], []byte{0x01, 0x14, 0x02, 0, 0, 0, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46})
	binary.LittleEndian.PutUint32(data[0x3c:], 1) // SW_SHOWNORMAL
	if environmentPath != "" {
		const hasExpString = 0x00000200
		const preferEnvironmentPath = 0x02000000
		binary.LittleEndian.PutUint32(data[0x14:], hasExpString|preferEnvironmentPath)
		var environment [0x314]byte
		binary.LittleEndian.PutUint32(environment[:], uint32(len(environment)))
		binary.LittleEndian.PutUint32(environment[4:], 0xa0000001)
		for i, code := range utf16.Encode([]rune(environmentPath)) {
			binary.LittleEndian.PutUint16(environment[268+2*i:], code)
		}
		data = append(data, environment[:]...)
	}
	return append(data, 0, 0, 0, 0) // TerminalBlock
}
