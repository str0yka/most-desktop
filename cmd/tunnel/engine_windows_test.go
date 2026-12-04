package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"maps"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/xtls/xray-core/core"
	"tunnelvpn/internal/subscription"
)

const testUUID = "00000000-0000-4000-8000-000000000001"

func testServer(t *testing.T) subscription.Server {
	t.Helper()
	servers, err := subscription.Parse([]byte("vless://" + testUUID + "@vpn.example:443?security=tls#Test"))
	if err != nil {
		t.Fatal(err)
	}
	return servers[0]
}

func TestEngineConfigLoadsInPinnedXray(t *testing.T) {
	server := testServer(t)
	data, err := engineConfig(server.Outbound)
	if err != nil {
		t.Fatal(err)
	}
	config, err := core.LoadConfig("json", bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if len(config.Inbound) != 1 || len(config.Outbound) != 1 || config.Outbound[0].Tag != "vpn" {
		t.Fatal("expected one TUN inbound and one VPN outbound")
	}
}

func TestProfilesPersistWithoutExposingCredentials(t *testing.T) {
	first := testServer(t)
	second := first
	second.ID = "second"
	second.Name = second.Host
	path := filepath.Join(t.TempDir(), "profiles.bin")
	if err := saveProfiles(path, []subscription.Server{first}, first.ID); err != nil {
		t.Fatal(err)
	}
	if err := saveProfiles(path, []subscription.Server{first, second}, second.ID); err != nil {
		t.Fatal(err)
	}
	stored, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(stored, []byte(testUUID)) {
		t.Fatal("profile contains the plaintext VLESS credential")
	}
	servers, selected, err := loadProfiles(path)
	if err != nil || len(servers) != 2 || selected != second.ID || !bytes.Equal(servers[0].Outbound, first.Outbound) {
		t.Fatalf("restored profile: count = %d, selected = %q, err = %v", len(servers), selected, err)
	}
	app := controller{state: snapshot{Status: disconnected}}
	app.replaceProfiles(servers, selected)
	serialized, err := json.Marshal(message{State: &app.state})
	if err != nil {
		t.Fatal(err)
	}
	var reply struct {
		State struct {
			Servers    []map[string]string `json:"servers"`
			SelectedID string              `json:"selectedId"`
		} `json:"state"`
	}
	if err := json.Unmarshal(serialized, &reply); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"id": first.ID, "name": "Test", "protocol": "vless", "transport": "raw", "security": "tls",
	}
	if len(reply.State.Servers) != 2 || !maps.Equal(reply.State.Servers[0], want) || reply.State.SelectedID != second.ID {
		t.Fatal("IPC state must contain the selected ID and only public server fields")
	}
	if reply.State.Servers[1]["name"] != "" {
		t.Fatal("IPC state must not show the fallback hostname as the server name")
	}
}

func TestConnectionTimestampFollowsEngineState(t *testing.T) {
	app := controller{state: snapshot{Status: connecting}}
	check := func(wantStatus status) time.Time {
		t.Helper()
		data, err := json.Marshal(app.state)
		if err != nil {
			t.Fatal(err)
		}
		var wire struct {
			Status      status          `json:"status"`
			ConnectedAt json.RawMessage `json:"connectedAt"`
		}
		if err := json.Unmarshal(data, &wire); err != nil {
			t.Fatal(err)
		}
		if wire.Status != wantStatus {
			t.Fatalf("status = %q, want %q", wire.Status, wantStatus)
		}
		if wantStatus != connected {
			if wire.ConnectedAt != nil {
				t.Fatalf("connectedAt must be absent while %s", wire.Status)
			}
			return time.Time{}
		}
		var timestamp time.Time
		if err := json.Unmarshal(wire.ConnectedAt, &timestamp); err != nil || timestamp.IsZero() {
			t.Fatalf("expected an RFC3339 connection timestamp: %v", err)
		}
		return timestamp
	}

	check(connecting)
	beforeReady := time.Now()
	app.update(engineEvent{ready: true})
	timestamp := check(connected)
	if timestamp.Before(beforeReady) || timestamp.After(time.Now()) {
		t.Fatalf("connectedAt = %v, want the time of the ready event", timestamp)
	}
	app.update(engineEvent{ready: true})
	if !check(connected).Equal(timestamp) {
		t.Fatal("a duplicate ready event advanced connectedAt")
	}
	app.update(engineEvent{error: "VPN connection lost"})
	check(failed)

	reader, input := io.Pipe()
	t.Cleanup(func() { reader.Close(); input.Close() })
	done := make(chan struct{})
	close(done)
	app.engine = &engineProcess{input: input, done: done}
	app.setStatus(connecting, "")
	app.update(engineEvent{ready: true})
	check(connected)
	if err := app.handle(context.Background(), request{Method: "disconnect"}); err != nil {
		t.Fatal(err)
	}
	check(disconnecting)
	app.update(engineEvent{ready: true})
	check(disconnecting)
	app.update(engineEvent{})
	check(disconnected)
}
