package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/sys/windows"
	"tunnelvpn/internal/subscription"
)

func TestRefreshSubscriptionUpdatesOnlyItsStoredProfile(t *testing.T) {
	first := "vless://" + testUUID + "@vpn.example:443?security=tls"
	added := "vless://" + testUUID + "@new.example:443?security=tls#Added"
	var updates atomic.Int32
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/other":
			fmt.Fprintln(w, "vless://"+testUUID+"@other.example:443?security=tls#Other")
		case "/refresh":
			switch updates.Add(1) {
			case 1:
				fmt.Fprintln(w, first+"#Original")
			case 2:
				fmt.Fprintln(w, added)
				fmt.Fprintln(w, first+"#Renamed")
			case 3:
				http.Error(w, "provider unavailable", http.StatusInternalServerError)
			default:
				fmt.Fprintln(w, added)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(provider.Close)
	transport := http.DefaultTransport
	http.DefaultTransport = provider.Client().Transport
	t.Cleanup(func() { http.DefaultTransport = transport })

	app := controller{path: filepath.Join(t.TempDir(), "profiles.bin")}
	download := func(input request) error {
		t.Helper()
		result, err := app.downloadSubscription(t.Context(), input)
		if err != nil {
			return err
		}
		return app.completeSubscription(<-result, time.Now().UTC())
	}
	for _, path := range []string{"/other", "/refresh"} {
		if err := download(request{Method: "importSubscription", Value: provider.URL + path}); err != nil {
			t.Fatal(err)
		}
	}
	other, target := app.state.Subscriptions[0], app.state.Subscriptions[1]
	selected := target.Servers[0].ID
	if err := app.handle(request{Method: "selectServer", Value: selected}); err != nil {
		t.Fatal(err)
	}
	refresh := request{Method: "refreshSubscription", Value: target.ID}
	if err := download(refresh); err != nil {
		t.Fatal(err)
	}
	profiles := app.state.Subscriptions
	if len(profiles) != 2 || !reflect.DeepEqual(profiles[0], other) || profiles[1].ID != target.ID {
		t.Fatal("refresh changed the subscriptions instead of updating the selected profile in place")
	}
	servers := profiles[1].Servers
	if len(servers) != 2 || servers[0].Name != "Added" || servers[1].Name != "Renamed" ||
		servers[1].ID != selected || app.state.SelectedID != selected {
		t.Fatalf("refreshed servers = %+v, selected = %q", servers, app.state.SelectedID)
	}

	if err := download(refresh); err == nil {
		t.Fatal("refresh accepted an HTTP 500 response")
	}
	saved, savedSelection, err := loadProfiles(app.path)
	if err != nil {
		t.Fatal(err)
	}
	var restored controller
	restored.replaceProfiles(saved, savedSelection)
	if !reflect.DeepEqual(app.state.Subscriptions, profiles) || app.state.SelectedID != selected ||
		!reflect.DeepEqual(restored.state.Subscriptions, profiles) || restored.state.SelectedID != selected {
		t.Fatal("failed refresh changed visible or persisted state")
	}

	if err := download(refresh); err != nil {
		t.Fatal(err)
	}
	target = app.state.Subscriptions[1]
	if len(target.Servers) != 1 || target.Servers[0].Name != "Added" || app.state.SelectedID != target.Servers[0].ID {
		t.Fatalf("removed selection did not fall back within the refreshed subscription: %+v", target)
	}
}

func TestSubscriptionKeepsLastSuccessfulMetadata(t *testing.T) {
	const website = "https://provider.example/site-token"
	const support = "https://t.me/support-token"
	var requests atomic.Int32
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		switch requests.Add(1) {
		case 1:
			w.Header().Set("Profile-Update-Interval", "2")
			w.Header().Set("Subscription-Userinfo", "upload=0; download=9007199254740993; total=0; expire=0")
			w.Header().Set("Profile-Web-Page-Url", website)
			w.Header().Set("Support-Url", support)
			w.Header().Set("Announce", "First notice")
		case 2:
			w.Header().Set("Profile-Update-Interval", "4")
			w.Header().Set("Support-Url", support)
		case 3:
			http.Error(w, "provider unavailable", http.StatusServiceUnavailable)
			return
		case 4:
			w.Header().Set("Announce", "Unsaved notice")
			fmt.Fprintln(w, "vless://"+testUUID+"@changed.example:443?security=tls#Unsaved")
			return
		}
		fmt.Fprintln(w, "vless://"+testUUID+"@vpn.example:443?security=tls#Original")
	}))
	t.Cleanup(provider.Close)
	transport := http.DefaultTransport
	http.DefaultTransport = provider.Client().Transport
	t.Cleanup(func() { http.DefaultTransport = transport })

	app := controller{path: filepath.Join(t.TempDir(), "profiles.bin")}
	download := func(input request) error {
		t.Helper()
		result, err := app.downloadSubscription(t.Context(), input)
		if err != nil {
			t.Fatal(err)
		}
		return app.completeSubscription(<-result, time.Now().UTC())
	}
	assertPersisted := func(want snapshot, wantWebsite string) {
		t.Helper()
		saved, selection, err := loadProfiles(app.path)
		if err != nil {
			t.Fatal(err)
		}
		var restored controller
		restored.replaceProfiles(saved, selection)
		if !reflect.DeepEqual(app.state, want) || !reflect.DeepEqual(restored.state, want) {
			t.Fatal("live or restored snapshot differs from the last successful version")
		}
		if saved[0].Metadata.WebsiteURL != wantWebsite || saved[0].Metadata.SupportURL != support {
			t.Fatal("protected profile lost or kept a provider URL unexpectedly")
		}
	}
	assertPublic := func(want map[string]string, absent ...string) {
		t.Helper()
		raw, err := json.Marshal(app.state.Subscriptions[0])
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(raw, []byte("site-token")) || bytes.Contains(raw, []byte("support-token")) {
			t.Fatal("snapshot exposed provider link addresses")
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw, &fields); err != nil {
			t.Fatal(err)
		}
		for key, value := range want {
			if string(fields[key]) != value {
				t.Errorf("snapshot %s = %s, want %s", key, fields[key], value)
			}
		}
		for _, key := range absent {
			if _, found := fields[key]; found {
				t.Errorf("snapshot unexpectedly contains %s", key)
			}
		}
	}

	beforeImport := time.Now()
	if err := download(request{Method: "importSubscription", Value: provider.URL}); err != nil {
		t.Fatal(err)
	}
	imported := app.state.Subscriptions[0]
	if imported.LastUpdatedAt.Location() != time.UTC || imported.LastUpdatedAt.Before(beforeImport) ||
		imported.LastUpdatedAt.After(time.Now()) {
		t.Fatalf("first successful update time = %v, want current UTC time", imported.LastUpdatedAt)
	}
	assertPublic(map[string]string{
		"lastUpdatedAt":       fmt.Sprintf("%q", imported.LastUpdatedAt.Format(time.RFC3339Nano)),
		"updateIntervalHours": `"2"`,
		"usedBytes":           `"9007199254740993"`,
		"totalBytes":          `"0"`,
		"expiresAt":           `"0"`,
		"description":         `"First notice"`,
		"hasWebsiteURL":       "true",
		"hasSupportURL":       "true",
	}, "websiteURL", "supportURL")
	assertPersisted(app.state, website)
	ciphertext, err := os.ReadFile(app.path)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(ciphertext, []byte(website)) || bytes.Contains(ciphertext, []byte(support)) {
		t.Fatal("provider links were saved in plaintext")
	}

	refresh := request{Method: "refreshSubscription", Value: imported.ID}
	if err := download(refresh); err != nil {
		t.Fatal(err)
	}
	refreshed := app.state
	if !refreshed.Subscriptions[0].LastUpdatedAt.After(imported.LastUpdatedAt) {
		t.Fatal("successful refresh did not advance the update time")
	}
	assertPublic(map[string]string{
		"updateIntervalHours": `"4"`,
		"hasWebsiteURL":       "false",
		"hasSupportURL":       "true",
	}, "websiteURL", "supportURL", "usedBytes", "totalBytes", "expiresAt", "description")
	assertPersisted(refreshed, "")

	if err := download(refresh); err == nil {
		t.Fatal("HTTP failure returned a successful refresh")
	}
	assertPersisted(refreshed, "")

	lockedPath, err := windows.UTF16PtrFromString(app.path)
	if err != nil {
		t.Fatal(err)
	}
	lock, err := windows.CreateFile(lockedPath, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE,
		nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(lock)
	if err := download(refresh); err == nil || err.Error() != "Couldn't save the subscriptions on this computer." {
		t.Fatalf("refresh with a locked profiles.bin returned %v", err)
	}
	assertPersisted(refreshed, "")
}

func TestLegacyProfilesPreserveSelection(t *testing.T) {
	first := testServer(t)
	second := first
	second.ID = "second"
	plaintext, err := json.Marshal(struct {
		SelectedID string         `json:"selectedId"`
		Servers    []storedServer `json:"servers"`
	}{
		SelectedID: second.ID,
		Servers: []storedServer{
			{Server: first, Config: first.Outbound},
			{Server: second, Config: second.Outbound},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	oldData, err := transformProfileData(plaintext, true)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "profiles.bin")
	if err := os.WriteFile(path, oldData, 0600); err != nil {
		t.Fatal(err)
	}

	profiles, selected, err := loadProfiles(path)
	if err != nil || len(profiles) != 1 || len(profiles[0].Servers) != 2 || selected != profiles[0].rowID(second.ID) {
		t.Fatalf("restored subscriptions = %d, selected = %q, err = %v", len(profiles), selected, err)
	}
	app := controller{path: path}
	app.replaceProfiles(profiles, selected)
	if !app.state.Subscriptions[0].NeedsURL || !bytes.Equal(findServer(profiles, selected).Outbound, second.Outbound) {
		t.Fatal("migration lost a connection configuration or omitted the missing URL indicator")
	}
	legacy := app.state.Subscriptions[0]
	if !legacy.LastUpdatedAt.IsZero() || legacy.UpdateIntervalHours != nil || legacy.UsedBytes != nil ||
		legacy.TotalBytes != nil || legacy.ExpiresAt != nil || legacy.HasWebsiteURL || legacy.HasSupportURL {
		t.Fatal("old profile gained metadata before a successful refresh")
	}
	if _, err := app.downloadSubscription(t.Context(), request{Method: "refreshSubscription", Value: profiles[0].ID}); err == nil {
		t.Fatal("refresh of a legacy subscription accepted an empty URL")
	}
	if err := app.handle(request{Method: "selectServer", Value: profiles[0].rowID(first.ID)}); err != nil {
		t.Fatal(err)
	}
	saved, savedSelection, err := loadProfiles(path)
	if err != nil || len(saved) != 1 || saved[0].ID != profiles[0].ID || savedSelection != profiles[0].rowID(first.ID) {
		t.Fatalf("persisted subscriptions = %d, selected = %q, err = %v", len(saved), savedSelection, err)
	}

	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Profile-Update-Interval", "3")
		fmt.Fprintln(w, "vless://"+testUUID+"@vpn.example:443?security=tls#Test")
	}))
	t.Cleanup(provider.Close)
	transport := http.DefaultTransport
	http.DefaultTransport = provider.Client().Transport
	t.Cleanup(func() { http.DefaultTransport = transport })

	result, err := app.downloadSubscription(t.Context(), request{
		Method: "refreshSubscription", Value: profiles[0].ID, URL: provider.URL,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := app.completeSubscription(<-result, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	saved, _, err = loadProfiles(path)
	if err != nil {
		t.Fatal(err)
	}
	updated := app.state.Subscriptions[0]
	if updated.NeedsURL || updated.LastUpdatedAt.IsZero() || updated.UpdateIntervalHours == nil ||
		*updated.UpdateIntervalHours != 3 || !reflect.DeepEqual(summarizeProfile(saved[0]), updated) {
		t.Fatal("first successful refresh of an old profile did not save its metadata")
	}
}

func TestSubscriptionChangesWhileConnected(t *testing.T) {
	server := testServer(t)
	changed, err := subscription.Parse([]byte("vless://" + testUUID + "@changed.example:443?security=tls#Changed"))
	if err != nil {
		t.Fatal(err)
	}
	active := profile{ID: "one", URL: "https://provider.example/token", Name: "Initial", Servers: []subscription.Server{server}}
	selected := active.rowID(server.ID)
	connectedAt := time.Now()
	active.LastUpdatedAt = connectedAt.Add(-time.Hour).UTC()
	pipe := &switchEngineInput{Writer: io.Discard}
	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	app := controller{
		path:   filepath.Join(t.TempDir(), "profiles.bin"),
		state:  snapshot{Status: connected, ConnectedAt: connectedAt},
		engine: &engineProcess{input: pipe, done: done},
	}
	if err := app.setProfiles([]profile{active}, selected); err != nil {
		t.Fatal(err)
	}

	add := subscriptionDownload{
		url:  "https://another.example/token",
		data: subscription.Profile{Name: "Another", Servers: []subscription.Server{server}},
	}
	if err := app.completeSubscription(add, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	if len(app.profiles) != 2 || app.state.SelectedID != selected || app.state.Subscriptions[1].Servers[0].ID == selected {
		t.Fatal("adding the same server under another subscription changed or duplicated the selected row")
	}
	if _, err := app.downloadSubscription(t.Context(), request{Method: "importSubscription", Value: " " + add.url}); err == nil {
		t.Fatal("adding an existing URL created another download")
	}

	refuse := subscriptionDownload{
		profileID: active.ID, url: active.URL,
		data: subscription.Profile{Name: "Should not replace", Servers: changed},
	}
	if err := app.completeSubscription(refuse, time.Now().UTC()); err == nil {
		t.Fatal("refresh changed the connected server")
	}
	persisted, persistedSelection, err := loadProfiles(app.path)
	if err != nil || len(persisted) != 2 || persisted[0].Name != active.Name || persistedSelection != selected {
		t.Fatalf("refused refresh changed persisted state, selected = %q, err = %v", persistedSelection, err)
	}
	if app.state.Subscriptions[0].Name != active.Name || !app.state.Subscriptions[0].LastUpdatedAt.Equal(active.LastUpdatedAt) ||
		!persisted[0].LastUpdatedAt.Equal(active.LastUpdatedAt) || app.state.Status != connected ||
		app.state.SelectedID != selected || !app.state.ConnectedAt.Equal(connectedAt) || pipe.closed {
		t.Fatal("refused refresh changed visible state, last success, or active connection")
	}

	refresh := subscriptionDownload{
		profileID: active.ID, url: active.URL,
		data: subscription.Profile{Name: "Updated", Description: "Announcement", Servers: []subscription.Server{server}},
	}
	if err := app.completeSubscription(refresh, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	if app.state.Subscriptions[0].Name != "Updated" || app.state.Subscriptions[0].Description != "Announcement" ||
		app.state.SelectedID != selected || !app.state.ConnectedAt.Equal(connectedAt) || pipe.closed {
		t.Fatal("refresh did not update metadata while preserving the original connection")
	}

	remove := request{Method: "removeSubscription", Value: active.ID}
	if err := app.handle(remove); err == nil || pipe.closed || len(app.state.Subscriptions) != 2 {
		t.Fatal("removing the connected subscription without confirmation changed state")
	}
	remove.AllowDisconnect = true
	path := app.path
	app.path = t.TempDir()
	if err := app.handle(remove); err == nil || pipe.closed || len(app.state.Subscriptions) != 2 {
		t.Fatal("a failed save removed or disconnected the active subscription")
	}
	app.path = path
	if err := app.handle(remove); err != nil {
		t.Fatal(err)
	}
	remainingID := app.state.Subscriptions[0].Servers[0].ID
	if !pipe.closed || app.state.Status != disconnecting || len(app.state.Subscriptions) != 1 || app.state.SelectedID != remainingID {
		t.Fatal("confirmed removal did not disconnect and select a remaining server")
	}
	app.update(engineEvent{})
	if app.state.Status != disconnected {
		t.Fatal("removing the active subscription should end disconnected")
	}
	persisted, persistedSelection, err = loadProfiles(app.path)
	if err != nil || len(persisted) != 1 || persisted[0].ID == active.ID || persistedSelection != remainingID {
		t.Fatalf("removed subscription did not stay removed, selected = %q, err = %v", persistedSelection, err)
	}
}
