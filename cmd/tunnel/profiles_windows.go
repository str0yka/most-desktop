package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"tunnelvpn/internal/subscription"
)

type storedServer struct {
	subscription.Server
	Config json.RawMessage `json:"config"`
}

type storedProfile struct {
	profile
	Servers []storedServer `json:"servers"`
}

type storedProfiles struct {
	Subscriptions []storedProfile `json:"subscriptions"`
	SelectedID    string          `json:"selectedId"`
	LegacyServers []storedServer  `json:"servers,omitempty"`
}

func loadProfiles(path string) ([]profile, string, error) {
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
	if saved.Subscriptions == nil && len(saved.LegacyServers) > 0 {
		legacy := profile{ID: "legacy", Name: "Imported subscription"}
		saved.Subscriptions = []storedProfile{{profile: legacy, Servers: saved.LegacyServers}}
		saved.SelectedID = legacy.rowID(saved.SelectedID)
	}

	profiles := make([]profile, 0, len(saved.Subscriptions))
	ids := make(map[string]bool, len(saved.Subscriptions))
	for _, entry := range saved.Subscriptions {
		if entry.ID == "" || strings.Contains(entry.ID, ":") || ids[entry.ID] || len(entry.Servers) == 0 {
			return nil, "", errors.New("invalid saved subscription")
		}
		ids[entry.ID] = true
		item := entry.profile
		item.Servers = make([]subscription.Server, 0, len(entry.Servers))
		serverIDs := make(map[string]bool, len(entry.Servers))
		for _, server := range entry.Servers {
			if server.ID == "" || serverIDs[server.ID] || len(server.Config) == 0 {
				return nil, "", errors.New("invalid saved server")
			}
			serverIDs[server.ID] = true
			server.Server.Outbound = server.Config
			item.Servers = append(item.Servers, server.Server)
		}
		profiles = append(profiles, item)
	}
	return profiles, preferredServer(profiles, saved.SelectedID), nil
}

func saveProfiles(path string, profiles []profile, selected string) error {
	saved := storedProfiles{SelectedID: selected, Subscriptions: make([]storedProfile, 0, len(profiles))}
	for _, item := range profiles {
		entry := storedProfile{profile: item, Servers: make([]storedServer, 0, len(item.Servers))}
		for _, server := range item.Servers {
			entry.Servers = append(entry.Servers, storedServer{Server: server, Config: server.Outbound})
		}
		saved.Subscriptions = append(saved.Subscriptions, entry)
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
