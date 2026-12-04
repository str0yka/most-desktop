package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"tunnelvpn/internal/subscription"
)

func TestLatencyClearsOnlyAfterSuccessfulSubscriptionReplacement(t *testing.T) {
	server := testServer(t)
	app := controller{path: filepath.Join(t.TempDir(), "profiles.bin")}
	app.replaceProfiles([]subscription.Server{server}, server.ID)
	app.state.Latency = &latencySnapshot{Results: map[string]latencyResult{
		server.ID: {Status: latencySuccess, Milliseconds: 128},
	}}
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

	if err := app.handle(t.Context(), request{Method: "selectServer", Value: server.ID}); err != nil {
		t.Fatal(err)
	}
	if app.state.Latency == nil {
		t.Fatal("selecting a server cleared the latency results")
	}
	if err := app.handle(t.Context(), request{Method: "importSubscription", Value: provider.URL + "/missing"}); err == nil {
		t.Fatal("expected the provider to reject the request")
	}
	if app.state.Latency == nil || app.state.Latency.Results[server.ID].Milliseconds != 128 {
		t.Fatal("a failed import cleared the latency results")
	}
	if err := app.handle(t.Context(), request{Method: "importSubscription", Value: provider.URL + "/subscription"}); err != nil {
		t.Fatal(err)
	}
	if app.state.SelectedID != server.ID || app.state.Latency != nil {
		t.Fatal("replacing a subscription kept old results or changed the existing selection")
	}
}
