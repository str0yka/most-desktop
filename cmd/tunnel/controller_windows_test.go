package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"testing"
	"time"

	"tunnelvpn/internal/subscription"
)

type switchEngineInput struct {
	io.Writer
	closed bool
}

func (input *switchEngineInput) Close() error {
	input.closed = true
	return nil
}

func TestSwitchServerWhileConnected(t *testing.T) {
	for _, tc := range []struct {
		name      string
		launchErr error
		event     engineEvent
		wantError string
	}{
		{name: "ready", event: engineEvent{ready: true}},
		{name: "launch fails", launchErr: errors.New("launch failed"), wantError: "launch failed"},
		{name: "new engine fails", event: engineEvent{error: "startup failed"}, wantError: "startup failed"},
		{name: "new engine exits before ready", wantError: "The VPN process exited before the connection was ready."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			first := testServer(t)
			other, err := subscription.Parse([]byte("vless://" + testUUID + "@other.example:443?security=tls#Other"))
			if err != nil {
				t.Fatal(err)
			}
			target := other[0]
			path := filepath.Join(t.TempDir(), "profiles.bin")
			item := profile{ID: "one", Servers: []subscription.Server{first, target}}
			profiles := []profile{item}
			firstID, targetID := item.rowID(first.ID), item.rowID(target.ID)
			if err := saveProfiles(path, profiles, firstID); err != nil {
				t.Fatal(err)
			}

			oldInput := &switchEngineInput{Writer: io.Discard}
			newInput := &switchEngineInput{Writer: io.Discard}
			done := make(chan struct{})
			t.Cleanup(func() { close(done) })
			previousTime := time.Now().Add(-time.Hour)
			launches := 0
			app := controller{
				path:   path,
				state:  snapshot{Status: connected, ConnectedAt: previousTime},
				engine: &engineProcess{input: oldInput, done: done},
				launchEngine: func(outbound json.RawMessage) (*engineProcess, error) {
					launches++
					if !bytes.Equal(outbound, target.Outbound) {
						t.Fatal("launched with the wrong outbound")
					}
					if tc.launchErr != nil {
						return nil, tc.launchErr
					}
					return &engineProcess{input: newInput, done: done}, nil
				},
			}
			app.replaceProfiles(profiles, firstID)
			ctx := t.Context()
			selectServer := func(id string) error {
				return app.handle(request{Method: "switchServer", Value: id})
			}
			checkPhase := func(want status) {
				t.Helper()
				if app.state.Status != want || app.state.SelectedID != targetID ||
					!app.state.ConnectedAt.IsZero() || app.state.Error != "" {
					t.Fatalf("switch phase state = %+v, want %s with target selected", app.state, want)
				}
				if err := selectServer(firstID); err == nil {
					t.Fatal("accepted a second selection during a switch")
				}
				for _, method := range []string{"connect", "disconnect"} {
					if err := app.handle(request{Method: method}); err != nil {
						t.Fatal(err)
					}
				}
				app.resumeLatency(ctx)
				if app.state.Status != want || app.latency != nil || newInput.closed {
					t.Fatal("a stale command or queued latency interrupted the switch")
				}
			}

			if err := selectServer("missing"); err == nil {
				t.Fatal("accepted an unknown server")
			}
			app.path = t.TempDir()
			if err := selectServer(targetID); err == nil {
				t.Fatal("accepted a selection that could not be saved")
			}
			if err := selectServer(firstID); err != nil {
				t.Fatalf("selecting the connected server should be a no-op: %v", err)
			}
			if oldInput.closed || launches != 0 || app.state.Status != connected ||
				app.state.SelectedID != firstID || !app.state.ConnectedAt.Equal(previousTime) {
				t.Fatal("rejected or redundant selection changed the active connection")
			}
			app.path = path

			app.state.Latency = &latencySnapshot{Running: true, SubscriptionID: item.ID, Results: map[string]latencyResult{
				firstID:  {Status: latencySuccess, Milliseconds: 42},
				targetID: {Status: latencyChecking},
			}}
			probeCtx, cancelProbe := context.WithCancel(ctx)
			defer cancelProbe()
			probeEvents := make(chan latencyEvent)
			app.latency = &latencyRun{cancel: cancelProbe, events: probeEvents}
			go func() {
				<-probeCtx.Done()
				close(probeEvents)
			}()

			if err := selectServer(targetID); err != nil {
				t.Fatal(err)
			}
			if !oldInput.closed || launches != 0 || probeCtx.Err() == nil {
				t.Fatal("switch did not stop the old engine and pause latency before launch")
			}
			if progress := app.state.Latency; !progress.Running || len(progress.Results) != 1 ||
				progress.Results[firstID].Milliseconds != 42 {
				t.Fatal("switch did not preserve completed latency results and queue unfinished work")
			}
			_, persisted, err := loadProfiles(path)
			if err != nil || persisted != targetID {
				t.Fatalf("persisted selection = %q, err = %v", persisted, err)
			}
			checkPhase(stoppingForSwitch)
			app.update(engineEvent{ready: true})
			checkPhase(stoppingForSwitch)
			if launches != 0 {
				t.Fatal("the target launched before the old exit event")
			}
			app.update(engineEvent{error: "late error from the old engine"})
			if tc.launchErr == nil {
				checkPhase(connectingForSwitch)
				app.update(tc.event)
			}

			if launches != 1 || app.state.SelectedID != targetID || app.state.Error != tc.wantError {
				t.Fatalf("launches = %d, final state = %+v", launches, app.state)
			}
			if tc.wantError != "" {
				if app.state.Status != failed || !app.state.ConnectedAt.IsZero() {
					t.Fatalf("failure left the VPN connected: %+v", app.state)
				}
			} else if app.state.Status != connected || !app.state.ConnectedAt.After(previousTime) {
				t.Fatalf("new ready event did not restart the timer: %+v", app.state)
			}

			canceledProbeCtx, cancel := context.WithCancel(ctx)
			cancel()
			app.resumeLatency(canceledProbeCtx)
			if app.latency == nil {
				t.Fatal("queued latency did not resume after the switch")
			}
			app.stopLatency()
		})
	}
}

func TestSwitchServerAfterConnectionLoss(t *testing.T) {
	first := testServer(t)
	servers, err := subscription.Parse([]byte("vless://" + testUUID + "@next.example:443?security=tls#Next"))
	if err != nil {
		t.Fatal(err)
	}
	target := servers[0]
	app := controller{
		path:  filepath.Join(t.TempDir(), "profiles.bin"),
		state: snapshot{Status: failed, Error: "Connection lost"},
		launchEngine: func(outbound json.RawMessage) (*engineProcess, error) {
			if !bytes.Equal(outbound, target.Outbound) {
				t.Fatal("launched with the wrong outbound")
			}
			return &engineProcess{}, nil
		},
	}
	one := profile{ID: "one", Servers: []subscription.Server{first}}
	two := profile{ID: "two", Servers: []subscription.Server{target}}
	targetID := two.rowID(target.ID)
	app.replaceProfiles([]profile{one, two}, one.rowID(first.ID))

	if err := app.handle(request{Method: "switchServer", Value: targetID}); err != nil {
		t.Fatal(err)
	}
	if app.state.Status != connectingForSwitch || app.state.SelectedID != targetID || app.state.Error != "" {
		t.Fatalf("switch after connection loss = %+v, want the target to be connecting", app.state)
	}
	app.update(engineEvent{ready: true})
	if app.state.Status != connected || app.state.ConnectedAt.IsZero() {
		t.Fatalf("new connection = %+v, want connected with a timestamp", app.state)
	}
}
