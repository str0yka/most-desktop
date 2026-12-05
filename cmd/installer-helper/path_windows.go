package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
	"unsafe"

	"golang.org/x/sys/windows"
)

type pathAction uint8

const (
	checkFresh pathAction = iota
	prepareFresh
	checkInstalled
)

var (
	errInvalidPath = errors.New("expected a directory on a local fixed NTFS volume without reparse points")
	errUnsafeACL   = errors.New("directory ownership or permissions allow untrusted modification")
	errNotEmpty    = errors.New("installation directory is not empty")
)

const (
	directoryRead  = windows.READ_CONTROL | windows.FILE_READ_ATTRIBUTES | windows.SYNCHRONIZE
	directoryShare = windows.FILE_SHARE_READ | windows.FILE_SHARE_WRITE
	// NSIS uses MAX_PATH. Leave room for the package's nested resource paths.
	maxInstallPath = 210
	// Match Program Files read access for desktop users and app containers.
	protectedDirectorySDDL = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;GRGX;;;BU)(A;OICI;GRGX;;;AC)(A;OICI;GRGX;;;S-1-15-2-2)"
)

func checkPath(path string, action pathAction) (int, error) {
	err := walkPath(path, action)
	if err == nil {
		return exitOK, nil
	}
	code := exitOS
	switch {
	case errors.Is(err, errInvalidPath), errors.Is(err, windows.ERROR_INVALID_NAME),
		errors.Is(err, windows.ERROR_BAD_PATHNAME), errors.Is(err, windows.ERROR_DIRECTORY),
		errors.Is(err, windows.ERROR_INVALID_DRIVE), errors.Is(err, windows.ERROR_FILENAME_EXCED_RANGE):
		code = exitPath
	case errors.Is(err, errUnsafeACL), errors.Is(err, windows.ERROR_ACCESS_DENIED), errors.Is(err, windows.ERROR_INVALID_OWNER),
		errors.Is(err, windows.ERROR_PRIVILEGE_NOT_HELD), errors.Is(err, windows.ERROR_WRITE_PROTECT):
		code = exitPermission
	case errors.Is(err, errNotEmpty):
		code = exitNotEmpty
	}
	return code, fmt.Errorf("%q: %w", path, err)
}

func splitInstallPath(path string) (root string, names []string, err error) {
	if len(path) < 4 || path[1] != ':' || path[2] != '\\' || !utf8.ValidString(path) || len(utf16.Encode([]rune(path))) > maxInstallPath {
		return "", nil, errInvalidPath
	}
	drive := path[0] | 0x20
	if drive < 'a' || drive > 'z' {
		return "", nil, errInvalidPath
	}
	names = strings.Split(path[3:], "\\")
	for _, name := range names {
		if name == "" || strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") || len(utf16.Encode([]rune(name))) > 255 {
			return "", nil, errInvalidPath
		}
		if strings.IndexFunc(name, func(r rune) bool {
			return r < 32 || strings.ContainsRune(`<>:"/|?*`, r)
		}) >= 0 || isDeviceName(name) {
			return "", nil, errInvalidPath
		}
	}
	return strings.ToUpper(path[:1]) + `:\`, names, nil
}

func isDeviceName(name string) bool {
	stem, _, _ := strings.Cut(name, ".")
	stem = strings.ToUpper(strings.TrimRight(stem, " "))
	switch stem {
	case "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$":
		return true
	}
	if strings.HasPrefix(stem, "COM") || strings.HasPrefix(stem, "LPT") {
		return utf8.RuneCountInString(stem[3:]) == 1 && strings.Contains("123456789¹²³", stem[3:])
	}
	return false
}

func walkPath(path string, action pathAction) error {
	root, names, err := splitInstallPath(path)
	if err != nil {
		return err
	}
	parent, err := openVolumeRoot(root)
	if err != nil {
		return err
	}
	defer parent.Close()
	if err := inspectDirectory(parent, true, false); err != nil {
		return fmt.Errorf("%s: %w", root, err)
	}
	var protected *windows.SECURITY_DESCRIPTOR
	for index, name := range names {
		last := index == len(names)-1
		child, err := openDirectory(parent, name, windows.FILE_OPEN, nil, directoryRead)
		if errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
			switch action {
			case checkFresh:
				return nil
			case checkInstalled:
				return errInvalidPath
			case prepareFresh:
				if protected == nil {
					protected, err = windows.SecurityDescriptorFromString(protectedDirectorySDDL)
					if err != nil {
						return fmt.Errorf("create directory security descriptor: %w", err)
					}
				}
				// FILE_OPEN_IF applies the security descriptor only when it creates a directory.
				// A directory that appears in the meantime is inspected as an existing object.
				child, err = openDirectory(parent, name, windows.FILE_OPEN_IF, protected, directoryRead)
			}
		}
		if err != nil {
			return fmt.Errorf("%q: %w", name, err)
		}
		defer child.Close()
		if err := inspectDirectory(child, false, last); err != nil {
			return fmt.Errorf("%q: %w", name, err)
		}
		if last && action != checkInstalled {
			if err := checkEmpty(parent, name); err != nil {
				return err
			}
			if action == prepareFresh {
				// Verify the installer can add files and directories without changing the existing ACL.
				const writeContents = windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA
				writable, err := openDirectory(parent, name, windows.FILE_OPEN, nil, writeContents|windows.SYNCHRONIZE)
				if err != nil {
					return fmt.Errorf("open installation directory for writing: %w", err)
				}
				writable.Close()
			}
		}
		parent = child
	}
	return nil
}

func checkEmpty(parent *os.File, name string) error {
	list, err := openDirectory(parent, name, windows.FILE_OPEN, nil, windows.FILE_LIST_DIRECTORY|windows.SYNCHRONIZE)
	if err != nil {
		return fmt.Errorf("open installation directory for listing: %w", err)
	}
	defer list.Close()
	entries, err := list.Readdirnames(1)
	if len(entries) != 0 {
		return errNotEmpty
	}
	if errors.Is(err, io.EOF) {
		return nil
	}
	return err
}

func openVolumeRoot(root string) (*os.File, error) {
	rootName, err := windows.UTF16PtrFromString(root)
	if err != nil {
		return nil, err
	}
	if windows.GetDriveType(rootName) != windows.DRIVE_FIXED {
		return nil, errInvalidPath
	}
	if err := checkDriveRemovalPolicy(root[:2]); err != nil {
		return nil, err
	}
	driveTarget, err := dosDeviceTarget(root[:2])
	if err != nil {
		return nil, err
	}
	// A substituted drive can report DRIVE_FIXED.
	if !strings.HasPrefix(strings.ToLower(driveTarget), `\device\`) {
		return nil, errInvalidPath
	}
	var volumeName [64]uint16
	if err := windows.GetVolumeNameForVolumeMountPoint(rootName, &volumeName[0], uint32(len(volumeName))); err != nil {
		return nil, fmt.Errorf("get mounted volume: %w", err)
	}
	volume := windows.UTF16ToString(volumeName[:])
	if !strings.HasPrefix(volume, `\\?\Volume{`) || !strings.HasSuffix(volume, `}\`) {
		return nil, errInvalidPath
	}
	volumeTarget, err := dosDeviceTarget(volume[4 : len(volume)-1])
	if err != nil {
		return nil, err
	}
	if !strings.EqualFold(driveTarget, volumeTarget) {
		return nil, errInvalidPath
	}
	handle, err := windows.CreateFile(&volumeName[0], directoryRead, directoryShare, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, fmt.Errorf("open volume root: %w", err)
	}
	file := os.NewFile(uintptr(handle), root)
	var fileSystem [32]uint16
	var flags uint32
	if err := windows.GetVolumeInformationByHandle(handle, nil, 0, nil, nil, &flags, &fileSystem[0], uint32(len(fileSystem))); err != nil {
		file.Close()
		return nil, fmt.Errorf("get volume information: %w", err)
	}
	if windows.UTF16ToString(fileSystem[:]) != "NTFS" {
		file.Close()
		return nil, errInvalidPath
	}
	if flags&windows.FILE_READ_ONLY_VOLUME != 0 {
		file.Close()
		return nil, windows.ERROR_WRITE_PROTECT
	}
	return file, nil
}

func checkDriveRemovalPolicy(drive string) error {
	device, err := windows.UTF16PtrFromString(`\\.\` + drive)
	if err != nil {
		return err
	}
	handle, err := windows.CreateFile(device, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		return fmt.Errorf("open drive to check removal policy: %w", err)
	}
	defer windows.CloseHandle(handle)
	const ioctlStorageGetHotplugInfo = 0x002d0c14
	var info struct {
		size               uint32
		mediaRemovable     byte
		mediaHotplug       byte
		deviceHotplug      byte
		writeCacheOverride byte
	}
	var returned uint32
	err = windows.DeviceIoControl(handle, ioctlStorageGetHotplugInfo, nil, 0,
		(*byte)(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), &returned, nil)
	if err != nil {
		return fmt.Errorf("check drive removal policy: %w", err)
	}
	if returned < uint32(unsafe.Sizeof(info)) || info.mediaRemovable != 0 || info.mediaHotplug != 0 || info.deviceHotplug != 0 {
		return errInvalidPath
	}
	const ioctlStorageQueryProperty = 0x002d1400
	var query [12]byte // StorageDeviceProperty, PropertyStandardQuery.
	var descriptor [4096]byte
	if err := windows.DeviceIoControl(handle, ioctlStorageQueryProperty, &query[0], uint32(len(query)),
		&descriptor[0], uint32(len(descriptor)), &returned, nil); err != nil {
		return fmt.Errorf("read drive bus type: %w", err)
	}
	if returned < 32 || descriptor[10] != 0 {
		return errInvalidPath
	}
	switch binary.LittleEndian.Uint32(descriptor[28:32]) {
	case 4, 7, 12: // IEEE 1394, USB, and SD.
		return errInvalidPath
	}
	return nil
}

func dosDeviceTarget(device string) (string, error) {
	name, err := windows.UTF16PtrFromString(device)
	if err != nil {
		return "", err
	}
	var targets [4096]uint16
	_, err = windows.QueryDosDevice(name, &targets[0], uint32(len(targets)))
	if err != nil {
		return "", fmt.Errorf("resolve drive mapping: %w", err)
	}
	return windows.UTF16ToString(targets[:]), nil
}

func openDirectory(parent *os.File, name string, disposition uint32, sd *windows.SECURITY_DESCRIPTOR, access uint32) (*os.File, error) {
	objectName, err := windows.NewNTUnicodeString(name)
	if err != nil {
		return nil, err
	}
	attributes := windows.OBJECT_ATTRIBUTES{
		RootDirectory:      windows.Handle(parent.Fd()),
		ObjectName:         objectName,
		Attributes:         windows.OBJ_CASE_INSENSITIVE,
		SecurityDescriptor: sd,
	}
	attributes.Length = uint32(unsafe.Sizeof(attributes))
	var handle windows.Handle
	var status windows.IO_STATUS_BLOCK
	err = windows.NtCreateFile(&handle, access, &attributes, &status, nil, windows.FILE_ATTRIBUTE_NORMAL, directoryShare,
		disposition, windows.FILE_DIRECTORY_FILE|windows.FILE_OPEN_REPARSE_POINT|windows.FILE_SYNCHRONOUS_IO_NONALERT, 0, 0)
	if status, ok := err.(windows.NTStatus); ok {
		return nil, status.Errno()
	}
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(handle), name), nil
}
