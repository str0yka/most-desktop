package main

import (
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	fileDeleteChild     = 0x0040
	trustedInstallerSID = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
)

func inspectDirectory(file *os.File, root, target bool) error {
	handle := windows.Handle(file.Fd())
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		return fmt.Errorf("read directory attributes: %w", err)
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 || info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return errInvalidPath
	}
	sd, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return fmt.Errorf("read directory security: %w", err)
	}
	return verifyDirectoryACL(sd, root, target)
}

func trustedPrincipal(sid *windows.SID) bool {
	return sid != nil && (sid.IsWellKnown(windows.WinBuiltinAdministratorsSid) ||
		sid.IsWellKnown(windows.WinLocalSystemSid) || sid.String() == trustedInstallerSID)
}

func verifyDirectoryACL(sd *windows.SECURITY_DESCRIPTOR, root, target bool) error {
	if sd == nil || !sd.IsValid() {
		return errUnsafeACL
	}
	owner, _, err := sd.Owner()
	if err != nil || !trustedPrincipal(owner) {
		return errUnsafeACL
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return errUnsafeACL
	}
	const knownFileRights = windows.STANDARD_RIGHTS_ALL | 0x01ff |
		windows.GENERIC_READ | windows.GENERIC_EXECUTE | windows.GENERIC_WRITE | windows.GENERIC_ALL
	const mutationRights = windows.GENERIC_WRITE | windows.GENERIC_ALL |
		windows.DELETE | windows.WRITE_DAC | windows.WRITE_OWNER | fileDeleteChild |
		windows.FILE_WRITE_DATA | windows.FILE_WRITE_EA | windows.FILE_WRITE_ATTRIBUTES
	const readAndExecute = windows.FILE_GENERIC_READ | windows.FILE_GENERIC_EXECUTE
	var localRead, inheritedRead windows.ACCESS_MASK
	for index := uint32(0); index < uint32(dacl.AceCount); index++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, index, &ace); err != nil {
			return errUnsafeACL
		}
		if ace.Header.AceFlags & ^uint8(windows.VALID_INHERIT_FLAGS) != 0 {
			return errUnsafeACL
		}
		switch ace.Header.AceType {
		case windows.ACCESS_DENIED_ACE_TYPE:
			if !target {
				continue
			}
		case windows.ACCESS_ALLOWED_ACE_TYPE:
		default:
			return errUnsafeACL
		}
		inheritOnly := ace.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0
		propagates := ace.Header.AceFlags&(windows.OBJECT_INHERIT_ACE|windows.CONTAINER_INHERIT_ACE) != 0
		if inheritOnly && (!target || !propagates) {
			continue
		}
		const sidOffset = int(unsafe.Offsetof(windows.ACCESS_ALLOWED_ACE{}.SidStart))
		if int(ace.Header.AceSize) < sidOffset+8 || ace.Mask & ^windows.ACCESS_MASK(knownFileRights) != 0 {
			return errUnsafeACL
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if sid.Len() != int(ace.Header.AceSize)-sidOffset || !sid.IsValid() {
			return errUnsafeACL
		}
		if trustedPrincipal(sid) || (inheritOnly && sid.IsWellKnown(windows.WinCreatorOwnerSid)) {
			continue
		}
		if ace.Header.AceType == windows.ACCESS_DENIED_ACE_TYPE {
			if ace.Mask&(readAndExecute|windows.GENERIC_READ|windows.GENERIC_EXECUTE|windows.GENERIC_ALL) != 0 {
				return errUnsafeACL
			}
			continue
		}
		// The standard system volume root lets authenticated users add a subdirectory.
		// This right cannot remove an existing child or set a reparse point on the root.
		forbidden := windows.ACCESS_MASK(mutationRights)
		if !root {
			forbidden |= windows.FILE_APPEND_DATA
		}
		if ace.Mask&forbidden != 0 {
			return errUnsafeACL
		}
		if target && (sid.IsWellKnown(windows.WinBuiltinUsersSid) || sid.IsWellKnown(windows.WinAuthenticatedUserSid) || sid.IsWellKnown(windows.WinWorldSid)) {
			mask := ace.Mask
			if mask&windows.GENERIC_READ != 0 {
				mask |= windows.FILE_GENERIC_READ
			}
			if mask&windows.GENERIC_EXECUTE != 0 {
				mask |= windows.FILE_GENERIC_EXECUTE
			}
			if !inheritOnly {
				localRead |= mask
			}
			const inheritFilesAndDirectories = windows.OBJECT_INHERIT_ACE | windows.CONTAINER_INHERIT_ACE
			if ace.Header.AceFlags&(inheritFilesAndDirectories|windows.NO_PROPAGATE_INHERIT_ACE) == inheritFilesAndDirectories {
				inheritedRead |= mask
			}
		}
	}
	if target && (localRead&readAndExecute != readAndExecute || inheritedRead&readAndExecute != readAndExecute) {
		return errUnsafeACL
	}
	return nil
}
