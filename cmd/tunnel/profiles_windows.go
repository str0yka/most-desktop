package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"tunnelvpn/internal/subscription"
)

type storedServer struct {
	subscription.Server
	Config json.RawMessage `json:"config"`
}

type storedProfiles struct {
	Servers    []storedServer `json:"servers"`
	SelectedID string         `json:"selectedId"`
}

func loadProfiles(path string) ([]subscription.Server, string, error) {
	ciphertext, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, "", nil
	}
	if err != nil {
		return nil, "", err
	}
	plaintext, err := transformProfileData(ciphertext, false)
	if err != nil {
		return nil, "", err
	}
	defer clear(plaintext)
	var saved storedProfiles
	if err := json.Unmarshal(plaintext, &saved); err != nil {
		return nil, "", err
	}
	servers := make([]subscription.Server, 0, len(saved.Servers))
	selected := ""
	for _, entry := range saved.Servers {
		if entry.ID == "" || len(entry.Config) == 0 {
			return nil, "", errors.New("invalid saved server")
		}
		entry.Server.Outbound = entry.Config
		servers = append(servers, entry.Server)
		if saved.SelectedID == entry.ID {
			selected = entry.ID
		}
	}
	if selected == "" && len(servers) > 0 {
		selected = servers[0].ID
	}
	return servers, selected, nil
}

func saveProfiles(path string, servers []subscription.Server, selected string) error {
	saved := storedProfiles{SelectedID: selected, Servers: make([]storedServer, 0, len(servers))}
	for _, server := range servers {
		saved.Servers = append(saved.Servers, storedServer{Server: server, Config: server.Outbound})
	}
	plaintext, err := json.Marshal(saved)
	if err != nil {
		return err
	}
	defer clear(plaintext)
	ciphertext, err := transformProfileData(plaintext, true)
	if err != nil {
		return err
	}
	directory := filepath.Dir(path)
	if err := os.MkdirAll(directory, 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(directory, ".profiles-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, writeError := file.Write(ciphertext)
	if err := errors.Join(writeError, file.Sync(), file.Close()); err != nil {
		return err
	}
	// Antivirus can briefly hold the file during replacement on Windows.
	for attempt := 0; attempt < 3; attempt++ {
		err = os.Rename(file.Name(), path)
		if !errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
			return err
		}
		time.Sleep(50 * time.Millisecond)
	}
	return err
}

func transformProfileData(data []byte, encrypt bool) ([]byte, error) {
	if len(data) == 0 {
		return nil, errors.New("empty profile data")
	}
	input := windows.DataBlob{Size: uint32(len(data)), Data: &data[0]}
	var output windows.DataBlob
	var err error
	if encrypt {
		err = windows.CryptProtectData(&input, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &output)
	} else {
		err = windows.CryptUnprotectData(&input, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &output)
	}
	if err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(uintptr(unsafe.Pointer(output.Data))))
	result := unsafe.Slice(output.Data, int(output.Size))
	defer clear(result)
	return bytes.Clone(result), nil
}
