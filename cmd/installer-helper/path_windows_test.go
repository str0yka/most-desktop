package main

import (
	"errors"
	"os"
	"slices"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestSplitInstallPath(t *testing.T) {
	root, names, err := splitInstallPath(`c:\Программы с пробелами\Most`)
	if err != nil || root != `C:\` || !slices.Equal(names, []string{"Программы с пробелами", "Most"}) {
		t.Fatalf("splitInstallPath got (%q, %q, %v)", root, names, err)
	}
	for _, path := range []string{
		"", ".", `Most`, `C:`, `C:\`, `C:Most`, `\Most`, `C:/Most`, `C:\Most\`,
		`\\server\share\Most`, `\\?\C:\Most`, `\\.\C:\Most`, `C:\Other\..\Most`, `C:\.\Most`,
		`C:\Other\\Most`, `C:\Most.`, `C:\Most `, `C:\Most:stream`, `C:\Most?`, "C:\\Most\x00",
		`C:\AUX`, `C:\folder\COM2.txt`, `C:\folder\LPT¹.txt`, `C:\folder\NUL .txt`,
		`C:\` + strings.Repeat("😀", 128),
		`C:\` + strings.Repeat("a", 105) + `\` + strings.Repeat("b", 105),
	} {
		t.Run(path, func(t *testing.T) {
			if _, _, err := splitInstallPath(path); !errors.Is(err, errInvalidPath) {
				t.Fatalf("splitInstallPath got %v, want invalid path", err)
			}
		})
	}
}

func TestVerifyDirectoryACL(t *testing.T) {
	const readOnly = "(A;OICI;FRFX;;;BU)"
	tests := []struct {
		name, sddl   string
		root, target bool
		safe         bool
	}{
		{name: "protected creation", sddl: protectedDirectorySDDL, target: true, safe: true},
		{name: "administrators only", sddl: "O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)", target: true},
		{name: "read blocked in new files", sddl: "O:BAD:P(A;;FRFX;;;BU)", target: true},
		{name: "deny read", sddl: "O:BAD:P(D;OICI;GR;;;AU)" + readOnly, target: true},
		{name: "TrustedInstaller owner", sddl: "O:" + trustedInstallerSID + "D:" + readOnly, target: true, safe: true},
		{name: "default root inheritance", sddl: "O:SYD:(A;;LC;;;AU)(A;OICIIO;SDGXGWGR;;;AU)" + readOnly, root: true, safe: true},
		{name: "root allows delete child", sddl: "O:SYD:(A;;0x40;;;AU)" + readOnly, root: true},
		{name: "root allows reparse data", sddl: "O:SYD:(A;;0x2;;;AU)" + readOnly, root: true},
		{name: "untrusted owner", sddl: "O:BUD:" + readOnly, target: true},
		{name: "null DACL", sddl: "O:SYD:NO_ACCESS_CONTROL", target: true},
		{name: "no DACL", sddl: "O:SY", target: true},
		{name: "inherited modify", sddl: "O:BAD:(A;ID;0x1301bf;;;BU)", target: true},
		{name: "write DACL", sddl: "O:BAD:(A;;WD;;;WD)", target: true},
		{name: "write owner", sddl: "O:BAD:(A;;WO;;;WD)", target: true},
		{name: "write attributes", sddl: "O:BAD:(A;;0x100;;;WD)", target: true},
		{name: "generic write for unknown SID", sddl: "O:BAD:(A;;GW;;;S-1-5-21-1-2-3-1001)", target: true},
		{name: "deny fails to establish safety", sddl: "O:BAD:(D;;GW;;;AU)(A;;GW;;;BU)", target: true},
		{name: "conditional ACE is rejected", sddl: `O:BAD:(XA;;FR;;;BU;(@User.Title == "Example"))`, target: true},
		{name: "untrusted child file inheritance", sddl: "O:BAD:(A;OIIO;GW;;;AU)" + readOnly, target: true},
		{name: "inherit-only ancestor grant", sddl: "O:BAD:(A;OICIIO;GW;;;AU)" + readOnly, safe: true},
		{name: "creator-owner template", sddl: "O:BAD:(A;OICIIO;GA;;;CO)" + readOnly, target: true, safe: true},
		{name: "effective creator-owner grant", sddl: "O:BAD:(A;;GA;;;CO)" + readOnly, target: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			sd, err := windows.SecurityDescriptorFromString(test.sddl)
			if err != nil {
				t.Fatal(err)
			}
			err = verifyDirectoryACL(sd, test.root, test.target)
			if test.safe && err != nil || !test.safe && !errors.Is(err, errUnsafeACL) {
				t.Fatalf("verifyDirectoryACL got %v, safe wants %v", err, test.safe)
			}
		})
	}
}

func TestRunExitCodes(t *testing.T) {
	tests := []struct {
		name string
		args []string
		want int
	}{
		{"equal", []string{"compare", "0.2.0", "0.2.0"}, exitOK},
		{"downgrade", []string{"compare", "0.2.0", "0.2.1"}, exitDowngrade},
		{"version error", []string{"compare", "0.2.0", "unknown"}, exitUsage},
		{"fresh invalid", []string{"check", "fresh", `C:\`}, exitPath},
		{"prepare invalid", []string{"prepare", "fresh", `C:\`}, exitPath},
		{"installed invalid", []string{"check", "installed", `C:\`}, exitPath},
		{"prepare installed unavailable", []string{"prepare", "installed", `C:\`}, exitUsage},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got, err := run(test.args); got != test.want {
				t.Fatalf("run got (%d, %v), want code %d", got, err, test.want)
			}
		})
	}
}

func TestOpenOrCreateDirectoryPreservesExistingACL(t *testing.T) {
	temp := t.TempDir()
	parent, err := os.Open(temp)
	if err != nil {
		t.Fatal(err)
	}
	defer parent.Close()

	const securityInformation = windows.OWNER_SECURITY_INFORMATION | windows.DACL_SECURITY_INFORMATION
	sddl := protectedDirectorySDDL
	token := windows.GetCurrentProcessToken()
	if !token.IsElevated() {
		user, err := token.GetTokenUser()
		if err != nil {
			t.Fatal(err)
		}
		sid := user.User.Sid.String()
		sddl = "O:" + sid + "D:P(A;OICI;FA;;;" + sid + ")"
	}
	protection, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		t.Fatal(err)
	}
	getSDDL := func(file *os.File) string {
		t.Helper()
		sd, err := windows.GetSecurityInfo(windows.Handle(file.Fd()), windows.SE_FILE_OBJECT, securityInformation)
		if err != nil {
			t.Fatal(err)
		}
		return sd.String()
	}

	existing, err := openDirectory(parent, "existing", windows.FILE_CREATE, nil, directoryRead)
	if err != nil {
		t.Fatal(err)
	}
	defer existing.Close()
	before := getSDDL(existing)
	reopened, err := openDirectory(parent, "existing", windows.FILE_OPEN_IF, protection, directoryRead)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if getSDDL(reopened) != before {
		t.Fatal("FILE_OPEN_IF changed the existing ACL")
	}

	created, err := openDirectory(parent, "new", windows.FILE_OPEN_IF, protection, directoryRead)
	if err != nil {
		t.Fatal(err)
	}
	defer created.Close()
	actual, err := windows.GetSecurityInfo(windows.Handle(created.Fd()), windows.SE_FILE_OBJECT, securityInformation)
	if err != nil {
		t.Fatal(err)
	}
	control, _, err := actual.Control()
	if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
		t.Fatalf("new directory DACL is not protected: %v", err)
	}
	if token.IsElevated() {
		if err := verifyDirectoryACL(actual, false, true); err != nil {
			t.Fatal(err)
		}
	}
}
