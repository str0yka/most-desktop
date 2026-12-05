package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	coCreateInstance = windows.NewLazySystemDLL("ole32.dll").NewProc("CoCreateInstance")
	classShellLink   = windows.GUID{Data1: 0x00021401, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
	iidShellLinkW    = windows.GUID{Data1: 0x000214f9, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
	iidPersistFile   = windows.GUID{Data1: 0x0000010b, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
)

type unknownMethods struct {
	queryInterface uintptr
	addRef         uintptr
	release        uintptr
}

type shellLink struct {
	methods *struct {
		unknownMethods
		getPath uintptr
	}
}

type persistFile struct {
	methods *struct {
		unknownMethods
		getClassID uintptr
		isDirty    uintptr
		load       uintptr
	}
}

func checkShortcut(path, expected string) (int, error) {
	if !filepath.IsAbs(path) || !strings.EqualFold(filepath.Ext(path), ".lnk") ||
		!filepath.IsAbs(expected) || !strings.EqualFold(filepath.Ext(expected), ".exe") || strings.ContainsRune(expected, 0) {
		return exitUsage, errors.New("expected absolute .lnk and .exe paths")
	}
	target, err := shortcutTarget(path)
	if err != nil {
		return exitOS, err
	}
	if !sameShortcutTarget(target, expected) {
		return exitMismatch, nil
	}
	return exitOK, nil
}

func sameShortcutTarget(target, expected string) bool {
	if strings.EqualFold(target, expected) {
		return true
	}
	if !filepath.IsAbs(target) || !strings.EqualFold(filepath.VolumeName(target), filepath.VolumeName(expected)) {
		return false
	}
	actualFile, err := os.Stat(target)
	if err != nil {
		return false
	}
	expectedFile, err := os.Stat(expected)
	return err == nil && os.SameFile(actualFile, expectedFile)
}

func shortcutTarget(path string) (string, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return "", err
	}
	// The COM apartment belongs to the Windows thread, not the goroutine.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	const sFalse = 1
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != syscall.Errno(sFalse) {
		return "", fmt.Errorf("initialize shortcut COM apartment: %w", err)
	}
	defer windows.CoUninitialize()

	const clsctxInprocServer = 1
	var link *shellLink
	result, _, _ := coCreateInstance.Call(uintptr(unsafe.Pointer(&classShellLink)), 0, clsctxInprocServer,
		uintptr(unsafe.Pointer(&iidShellLinkW)), uintptr(unsafe.Pointer(&link)))
	if uint32(result) != 0 {
		return "", fmt.Errorf("create Shell Link: HRESULT %#08x", uint32(result))
	}
	defer syscall.SyscallN(link.methods.release, uintptr(unsafe.Pointer(link)))

	var file *persistFile
	result, _, _ = syscall.SyscallN(link.methods.queryInterface, uintptr(unsafe.Pointer(link)),
		uintptr(unsafe.Pointer(&iidPersistFile)), uintptr(unsafe.Pointer(&file)))
	if uint32(result) != 0 {
		return "", fmt.Errorf("get Shell Link persistence: HRESULT %#08x", uint32(result))
	}
	defer syscall.SyscallN(file.methods.release, uintptr(unsafe.Pointer(file)))

	const stgmRead = 0
	result, _, _ = syscall.SyscallN(file.methods.load, uintptr(unsafe.Pointer(file)), uintptr(unsafe.Pointer(name)), stgmRead)
	if uint32(result) != 0 {
		return "", fmt.Errorf("load shortcut: HRESULT %#08x", uint32(result))
	}

	// GetPath reads the target in this amd64 process, including environment paths.
	// Resolve can search for moved targets and is deliberately never called.
	var target [32768]uint16
	result, _, _ = syscall.SyscallN(link.methods.getPath, uintptr(unsafe.Pointer(link)),
		uintptr(unsafe.Pointer(&target[0])), uintptr(len(target)), 0, 0)
	if uint32(result) == sFalse || uint32(result) == 0 && target[0] == 0 {
		const slgpRawPath = 4
		result, _, _ = syscall.SyscallN(link.methods.getPath, uintptr(unsafe.Pointer(link)),
			uintptr(unsafe.Pointer(&target[0])), uintptr(len(target)), 0, slgpRawPath)
	}
	if uint32(result) == sFalse {
		return "", nil
	}
	if uint32(result) != 0 {
		return "", fmt.Errorf("get shortcut target: HRESULT %#08x", uint32(result))
	}
	return windows.UTF16ToString(target[:]), nil
}
