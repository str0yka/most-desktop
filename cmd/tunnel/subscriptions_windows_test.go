package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"tunnelvpn/internal/subscription"
)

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
	if err := app.completeSubscription(add); err != nil {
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
	if err := app.completeSubscription(refuse); err == nil {
		t.Fatal("refresh changed the connected server")
	}
	persisted, persistedSelection, err := loadProfiles(app.path)
	if err != nil || len(persisted) != 2 || persisted[0].Name != active.Name || persistedSelection != selected {
		t.Fatalf("refused refresh changed persisted state, selected = %q, err = %v", persistedSelection, err)
	}
	if app.state.Subscriptions[0].Name != active.Name {
		t.Fatal("refused refresh changed visible state")
	}

	refresh := subscriptionDownload{
		profileID: active.ID, url: active.URL,
		data: subscription.Profile{Name: "Updated", Description: "Announcement", Servers: []subscription.Server{server}},
	}
	if err := app.completeSubscription(refresh); err != nil {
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
