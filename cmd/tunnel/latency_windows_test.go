package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"tunnelvpn/internal/subscription"
)

func TestLatencyIsScopedAndClearsOnlyAfterSuccessfulRefresh(t *testing.T) {
	server := testServer(t)
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/subscription" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprintf(w, "vless://%s@vpn.example:443?security=tls#Test\n", testUUID)
	}))
	t.Cleanup(provider.Close)
	transport := http.DefaultTransport
	http.DefaultTransport = provider.Client().Transport
	t.Cleanup(func() { http.DefaultTransport = transport })

	one := profile{ID: "one", URL: provider.URL + "/missing", Servers: []subscription.Server{server}}
	two := profile{ID: "two", URL: provider.URL + "/other", Servers: []subscription.Server{server}}
	app := controller{path: filepath.Join(t.TempDir(), "profiles.bin")}
	firstID, secondID := one.rowID(server.ID), two.rowID(server.ID)
	app.replaceProfiles([]profile{one, two}, firstID)
	app.state.Latency = &latencySnapshot{Results: map[string]latencyResult{
		firstID:  {Status: latencySuccess, Milliseconds: 128},
		secondID: {Status: latencySuccess, Milliseconds: 42},
	}}

	if err := app.handle(request{Method: "selectServer", Value: firstID}); err != nil {
		t.Fatal(err)
	}
	if app.state.Latency == nil {
		t.Fatal("selecting a server cleared the latency results")
	}
	if err := app.handle(request{Method: "checkLatency", Value: two.ID}); err != nil {
		t.Fatal(err)
	}
	progress := app.state.Latency
	if !progress.Running || progress.SubscriptionID != two.ID || len(progress.Results) != 1 || progress.Results[firstID].Milliseconds != 128 {
		t.Fatal("starting a ping check reset pending state for the wrong subscription")
	}
	progress.Results[secondID] = latencyResult{Status: latencySuccess, Milliseconds: 42}
	progress.finish()

	refresh := func(id string) error {
		t.Helper()
		result, err := app.downloadSubscription(t.Context(), request{Method: "refreshSubscription", Value: id})
		if err != nil {
			t.Fatal(err)
		}
		return app.completeSubscription(<-result, time.Now().UTC())
	}
	if err := refresh(one.ID); err == nil {
		t.Fatal("expected the provider to reject the request")
	}
	if progress.Results[firstID].Milliseconds != 128 || progress.Results[secondID].Milliseconds != 42 {
		t.Fatal("a failed refresh cleared latency results")
	}
	one.URL = provider.URL + "/subscription"
	app.replaceProfiles([]profile{one, two}, firstID)
	if err := refresh(one.ID); err != nil {
		t.Fatal(err)
	}
	if app.state.SelectedID != firstID || len(progress.Results) != 1 || progress.Results[secondID].Milliseconds != 42 {
		t.Fatal("refresh did not clear only its own results and preserve the existing selection")
	}
}

func TestCheckAllLatencyQueuesEverySubscriptionAndResumes(t *testing.T) {
	server := testServer(t)
	one := profile{ID: "one", Servers: []subscription.Server{server}}
	two := profile{ID: "two", Servers: []subscription.Server{server}}
	firstID, secondID := one.rowID(server.ID), two.rowID(server.ID)
	app := controller{}

	if err := app.handle(request{Method: "checkAllLatency"}); err == nil {
		t.Fatal("a global check started without servers")
	}
	app.replaceProfiles([]profile{one, two}, firstID)
	if err := app.handle(request{Method: "checkLatency"}); err == nil {
		t.Fatal("an empty subscription ID started a global check")
	}
	app.state.Latency = &latencySnapshot{Results: map[string]latencyResult{
		firstID:  {Status: latencySuccess, Milliseconds: 42},
		secondID: {Status: latencySuccess, Milliseconds: 84},
	}}

	if err := app.handle(request{Method: "checkAllLatency"}); err != nil {
		t.Fatal(err)
	}
	progress := app.state.Latency
	targets := app.pendingLatencyTargets(progress)
	if !progress.Running || progress.SubscriptionID != "" || len(progress.Results) != 0 ||
		len(targets) != 2 || targets[0].id != firstID || targets[1].id != secondID {
		t.Fatalf("global check did not start with one target per server row: %+v, %+v", progress, targets)
	}
	progress.Results[firstID] = latencyResult{Status: latencySuccess, Milliseconds: 128}
	if err := app.handle(request{Method: "checkAllLatency"}); err != nil {
		t.Fatal(err)
	}
	if err := app.handle(request{Method: "checkLatency", Value: one.ID}); err == nil {
		t.Fatal("global and scoped checks ran concurrently")
	}
	if progress.Results[firstID].Milliseconds != 128 {
		t.Fatal("repeating the request reset an active global check")
	}

	progress.Results[secondID] = latencyResult{Status: latencyChecking}
	attachTestLatencyRun(t, &app)
	app.pauseLatency()
	targets = app.pendingLatencyTargets(progress)
	if !progress.Running || app.latency != nil || len(targets) != 1 || targets[0].id != secondID {
		t.Fatal("pausing did not retain the completed result and requeue the active target")
	}
}

func TestCheckAllLatencyReconcilesSubscriptionChanges(t *testing.T) {
	server := testServer(t)
	one := profile{ID: "one", URL: "https://one.example/list", Servers: []subscription.Server{server}}
	two := profile{ID: "two", Servers: []subscription.Server{server}}
	firstID, secondID := one.rowID(server.ID), two.rowID(server.ID)
	app := controller{path: filepath.Join(t.TempDir(), "profiles.bin")}
	app.replaceProfiles([]profile{one, two}, firstID)
	if err := app.handle(request{Method: "checkAllLatency"}); err != nil {
		t.Fatal(err)
	}
	progress := app.state.Latency
	progress.Results[firstID] = latencyResult{Status: latencyChecking}
	progress.Results[secondID] = latencyResult{Status: latencySuccess, Milliseconds: 54}
	attachTestLatencyRun(t, &app)
	if err := app.completeSubscription(subscriptionDownload{
		profileID: one.ID, url: one.URL, data: subscription.Profile{Servers: one.Servers},
	}, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	targets := app.pendingLatencyTargets(progress)
	if app.latency != nil || !progress.Running || len(targets) != 1 || targets[0].id != firstID ||
		progress.Results[secondID].Milliseconds != 54 {
		t.Fatal("refresh did not requeue its servers and retain the other subscription result")
	}

	attachTestLatencyRun(t, &app)
	if err := app.removeSubscription(one.ID, false); err != nil {
		t.Fatal(err)
	}
	if len(app.pendingLatencyTargets(progress)) != 0 || app.latency != nil || !progress.Running ||
		len(progress.Results) != 1 || progress.Results[secondID].Milliseconds != 54 {
		t.Fatal("removal left a stale target or cleared the other subscription result")
	}

	attachTestLatencyRun(t, &app)
	if err := app.completeSubscription(subscriptionDownload{
		url: "https://new.example/list", data: subscription.Profile{Servers: one.Servers},
	}, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	targets = app.pendingLatencyTargets(progress)
	newProfile := app.profiles[1]
	if app.latency != nil || !progress.Running || len(targets) != 1 ||
		targets[0].id != newProfile.rowID(server.ID) || progress.Results[secondID].Milliseconds != 54 {
		t.Fatal("the active global check did not pick up a newly added subscription")
	}
}

func attachTestLatencyRun(t *testing.T, app *controller) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	events := make(chan latencyEvent)
	go func() {
		<-ctx.Done()
		close(events)
	}()
	app.latency = &latencyRun{cancel: cancel, events: events}
}
