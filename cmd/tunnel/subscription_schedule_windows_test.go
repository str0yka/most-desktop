package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"tunnelvpn/internal/subscription"
)

func TestScheduledRefreshUpdatesOverdueSubscriptionsInOrder(t *testing.T) {
	fixture := newRefreshFixture(t)
	profiles := []profile{
		fixture.profile("first", new(uint64(1)), fixture.now().Add(-3*time.Hour)),
		fixture.profile("second", new(uint64(1)), fixture.now().Add(-2*time.Hour)),
		fixture.profile("absent", nil, fixture.now().Add(-time.Hour)),
		fixture.profile("zero", new(uint64(0)), fixture.now().Add(-time.Hour)),
		fixture.profile("overflow", new(uint64(math.MaxInt64/time.Hour+1)), fixture.now().Add(-time.Hour)),
	}
	fixture.save(profiles)
	worker := fixture.start()
	for _, item := range profiles[:2] {
		start := worker.next()
		if start.ID != 0 || start.SubscriptionRefresh != nil || start.State.RefreshingSubscriptionID != item.ID {
			t.Fatalf("unexpected start for %s: %+v", item.ID, start)
		}
		call := fixture.next(item.ID)
		fixture.expectNoRequest()
		call.reply <- httpsRefreshReply{interval: "1"}
		worker.expectResult(item.ID, 0, "")
	}
	fixture.expectNoRequest()

	for index, item := range profiles[2:] {
		requestID := index + 1
		worker.send(request{ID: requestID, Method: "refreshSubscription", Value: item.ID})
		start := worker.next()
		if start.State.RefreshingSubscriptionID != item.ID {
			t.Fatalf("manual start for %s has state %+v", item.ID, start.State)
		}
		fixture.next(item.ID).reply <- httpsRefreshReply{}
		worker.expectResult(item.ID, requestID, "")
	}
	fixture.expectNoRequest()
}

func TestScheduledRefreshSharesManualDownloadAndUsesNewInterval(t *testing.T) {
	fixture := newRefreshFixture(t)
	item := fixture.profile("target", new(uint64(1)), fixture.now().Add(-59*time.Minute))
	fixture.save([]profile{item})
	worker := fixture.start()
	worker.send(request{ID: 1, Method: "refreshSubscription", Value: item.ID})
	start := worker.next()
	call := fixture.next(item.ID)
	fixture.setTime(item.LastUpdatedAt.Add(time.Hour + time.Second))
	worker.send(request{ID: 2, Method: "getState"})
	during := worker.next()
	for _, event := range []message{start, during} {
		if event.SubscriptionRefresh != nil || event.State.RefreshingSubscriptionID != item.ID ||
			!reflect.DeepEqual(event.State.Subscriptions[0], summarizeProfile(item)) {
			t.Fatalf("refresh replaced or lost the active subscription before completion: %+v", event)
		}
	}
	fixture.expectNoRequest()
	call.reply <- httpsRefreshReply{interval: "3"}
	refreshed := worker.expectResult(item.ID, 1, "").Subscriptions[0]
	if refreshed.UpdateIntervalHours == nil || *refreshed.UpdateIntervalHours != 3 ||
		!refreshed.LastUpdatedAt.After(item.LastUpdatedAt) {
		t.Fatalf("manual refresh did not publish the new interval and time: %+v", refreshed)
	}
	fixture.expectNoRequest()

	deadline := refreshed.LastUpdatedAt.Add(3 * time.Hour)
	fixture.setTime(deadline.Add(-time.Second))
	worker.send(request{ID: 3, Method: "getState"})
	state := worker.next()
	if state.ID != 3 || state.State.RefreshingSubscriptionID != "" || state.SubscriptionRefresh != nil {
		t.Fatalf("new interval did not keep the worker idle: %+v", state)
	}
	start = worker.next()
	call = fixture.next(item.ID)
	if start.ID != 0 || start.State.RefreshingSubscriptionID != item.ID || call.at.Before(deadline) {
		t.Fatalf("automatic refresh started at %v, want at or after %v", call.at, deadline)
	}
	worker.send(request{ID: 4, Method: "refreshSubscription", Value: item.ID})
	worker.send(request{ID: 5, Method: "getState"})
	barrier := worker.next()
	if barrier.ID != 5 || barrier.SubscriptionRefresh != nil || barrier.State.RefreshingSubscriptionID != item.ID {
		t.Fatalf("manual request did not join the automatic refresh: %+v", barrier)
	}
	call.reply <- httpsRefreshReply{}
	worker.expectResult(item.ID, 4, "")
	worker.send(request{ID: 6, Method: "getState"})
	if idle := worker.next(); idle.ID != 6 || idle.SubscriptionRefresh != nil || idle.State.RefreshingSubscriptionID != "" {
		t.Fatalf("extra refresh result after the shared download: %+v", idle)
	}
	fixture.expectNoRequest()
}

func TestScheduledRefreshRejectsDifferentSubscriptionWhileBusy(t *testing.T) {
	fixture := newRefreshFixture(t)
	active := fixture.profile("active", new(uint64(1)), fixture.now().Add(-2*time.Hour))
	other := fixture.profile("other", new(uint64(24)), fixture.now())
	fixture.save([]profile{active, other})
	worker := fixture.start()
	if start := worker.next(); start.ID != 0 || start.State.RefreshingSubscriptionID != active.ID {
		t.Fatal("expected a scheduled refresh")
	}
	call := fixture.next(active.ID)
	worker.send(request{ID: 1, Method: "refreshSubscription", Value: other.ID})
	rejected := worker.next()
	const busy = "Wait for the current subscription download to finish."
	if rejected.ID != 1 || rejected.Error != busy || rejected.SubscriptionRefresh == nil ||
		rejected.SubscriptionRefresh.SubscriptionID != other.ID || rejected.SubscriptionRefresh.Error != busy ||
		rejected.State.RefreshingSubscriptionID != active.ID ||
		!reflect.DeepEqual(rejected.State.Subscriptions[1], summarizeProfile(other)) {
		t.Fatal("competing refresh should leave the active job and other subscription intact")
	}
	fixture.expectNoRequest()
	call.reply <- httpsRefreshReply{interval: "1"}
	worker.expectResult(active.ID, 0, "")
	fixture.expectNoRequest()
}

func TestScheduledRefreshRetriesFailureAfterRestart(t *testing.T) {
	for _, manual := range []bool{false, true} {
		t.Run(fmt.Sprintf("manual=%t", manual), func(t *testing.T) {
			fixture := newRefreshFixture(t)
			const interval = time.Hour
			item := fixture.profile("target", new(uint64(1)), fixture.now().Add(-interval-time.Second))
			deadline := item.LastUpdatedAt.Add(interval)
			if manual {
				fixture.setTime(deadline.Add(-time.Minute))
			}
			fixture.save([]profile{item})
			worker := fixture.start()
			requestID := 0
			if manual {
				requestID = 1
				worker.send(request{ID: requestID, Method: "refreshSubscription", Value: item.ID})
			}
			start := worker.next()
			if start.State.RefreshingSubscriptionID != item.ID {
				t.Fatalf("unexpected refresh start: %+v", start)
			}
			call := fixture.next(item.ID)
			fixture.setTime(deadline.Add(15 * time.Minute))
			failureStarted := fixture.now()
			call.reply <- httpsRefreshReply{status: http.StatusServiceUnavailable}
			failed := worker.expectResult(item.ID, requestID, "The subscription server returned HTTP 503.")
			if !reflect.DeepEqual(failed.Subscriptions[0], summarizeProfile(item)) {
				t.Fatalf("failed refresh changed the last successful snapshot: %+v", failed)
			}
			failureFinished := fixture.now()
			fixture.expectNoRequest()
			worker.stop()

			saved, _, err := loadProfiles(fixture.path)
			if err != nil {
				t.Fatal(err)
			}
			retry := saved[0].RefreshRetryAt
			if retry.Before(failureStarted.Add(interval)) || retry.After(failureFinished.Add(interval)) ||
				retry.Location() != time.UTC || !saved[0].LastUpdatedAt.Equal(item.LastUpdatedAt) {
				t.Fatalf("persisted retry at %v, latest success at %v", retry, saved[0].LastUpdatedAt)
			}
			fixture.setTime(retry.Add(-time.Second))
			restarted := fixture.start()
			restarted.send(request{ID: 2, Method: "getState"})
			idle := restarted.next()
			if idle.ID != 2 || idle.State.RefreshingSubscriptionID != "" || idle.SubscriptionRefresh != nil {
				t.Fatalf("worker retried before the saved deadline: %+v", idle)
			}
			start = restarted.next()
			call = fixture.next(item.ID)
			if start.ID != 0 || start.State.RefreshingSubscriptionID != item.ID || call.at.Before(retry) {
				t.Fatalf("worker retried at %v, want at or after %v", call.at, retry)
			}
			call.reply <- httpsRefreshReply{interval: "2"}
			restarted.expectResult(item.ID, 0, "")
			saved, _, err = loadProfiles(fixture.path)
			if err != nil || !saved[0].RefreshRetryAt.IsZero() {
				t.Fatalf("successful retry did not clear the persisted deadline: %v, %+v", err, saved)
			}
			fixture.expectNoRequest()
		})
	}
}

type httpsRefreshReply struct {
	interval string
	status   int
}

type httpsRefreshCall struct {
	method string
	path   string
	at     time.Time
	reply  chan httpsRefreshReply
}

type refreshFixture struct {
	t      *testing.T
	path   string
	url    string
	epoch  time.Time
	offset atomic.Int64
	calls  chan httpsRefreshCall
}

func newRefreshFixture(t *testing.T) *refreshFixture {
	t.Helper()
	fixture := &refreshFixture{
		t: t, path: filepath.Join(t.TempDir(), "profiles.bin"), epoch: time.Now(), calls: make(chan httpsRefreshCall, 8),
	}
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		call := httpsRefreshCall{r.Method, r.URL.Path, fixture.now(), make(chan httpsRefreshReply, 1)}
		fixture.calls <- call
		select {
		case <-r.Context().Done():
		case response := <-call.reply:
			if response.status != 0 {
				w.WriteHeader(response.status)
				return
			}
			w.Header().Set("Profile-Title", r.URL.Path[1:])
			w.Header().Set("Profile-Update-Interval", response.interval)
			fmt.Fprintln(w, "vless://"+testUUID+"@vpn.example:443?security=tls#Updated")
		}
	}))
	fixture.url = provider.URL
	t.Cleanup(provider.Close)
	transport := http.DefaultTransport
	http.DefaultTransport = provider.Client().Transport
	t.Cleanup(func() { http.DefaultTransport = transport })
	return fixture
}

func (fixture *refreshFixture) now() time.Time {
	// Advance the fixture on the same monotonic clock as time.Timer. A small
	// wall-clock correction must not make an on-time retry look premature.
	return fixture.epoch.Add(time.Since(fixture.epoch) + time.Duration(fixture.offset.Load())).UTC()
}

func (fixture *refreshFixture) setTime(at time.Time) {
	fixture.offset.Store(int64(at.Sub(fixture.epoch.UTC()) - time.Since(fixture.epoch)))
}

func (fixture *refreshFixture) profile(id string, interval *uint64, updated time.Time) profile {
	return profile{
		ID: id, URL: fixture.url + "/" + id, Name: id, LastUpdatedAt: updated,
		Metadata: subscription.Metadata{UpdateIntervalHours: interval},
		Servers:  []subscription.Server{testServer(fixture.t)},
	}
}

func (fixture *refreshFixture) save(profiles []profile) {
	fixture.t.Helper()
	if err := saveProfiles(fixture.path, profiles, preferredServer(profiles, "")); err != nil {
		fixture.t.Fatal(err)
	}
}

func (fixture *refreshFixture) next(id string) httpsRefreshCall {
	fixture.t.Helper()
	select {
	case call := <-fixture.calls:
		if call.method != http.MethodGet || call.path != "/"+id {
			fixture.t.Fatalf("received %s %s, want GET /%s", call.method, call.path, id)
		}
		return call
	case <-time.After(5 * time.Second):
		fixture.t.Fatalf("timed out waiting for GET /%s", id)
		return httpsRefreshCall{}
	}
}

func (fixture *refreshFixture) expectNoRequest() {
	fixture.t.Helper()
	select {
	case call := <-fixture.calls:
		fixture.t.Fatalf("unexpected %s %s", call.method, call.path)
	case <-time.After(50 * time.Millisecond):
	}
}

type refreshTestWorker struct {
	t        *testing.T
	requests *json.Encoder
	messages chan message
	stop     func()
}

func (fixture *refreshFixture) start() *refreshTestWorker {
	t := fixture.t
	t.Helper()
	stdin, requests := io.Pipe()
	messages, stdout := io.Pipe()
	done := make(chan error, 1)
	go func() {
		defer stdin.Close()
		err := runController(fixture.path, stdin, stdout, fixture.now)
		stdout.CloseWithError(err)
		done <- err
	}()
	worker := &refreshTestWorker{t: t, requests: json.NewEncoder(requests), messages: make(chan message, 8)}
	worker.stop = sync.OnceFunc(func() {
		requests.Close()
		messages.Close()
		select {
		case err := <-done:
			if err != nil && !errors.Is(err, io.ErrClosedPipe) {
				t.Errorf("Go worker exited with %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Error("Go worker did not exit")
		}
	})
	t.Cleanup(worker.stop)
	go func() {
		defer close(worker.messages)
		decoder := json.NewDecoder(messages)
		for {
			var event message
			if err := decoder.Decode(&event); err != nil {
				return
			}
			worker.messages <- event
		}
	}()
	return worker
}

func (worker *refreshTestWorker) send(input request) {
	worker.t.Helper()
	if err := worker.requests.Encode(input); err != nil {
		worker.t.Fatal(err)
	}
}

func (worker *refreshTestWorker) next() message {
	worker.t.Helper()
	select {
	case event, open := <-worker.messages:
		if !open || event.State == nil {
			worker.t.Fatalf("expected a worker snapshot, got %+v", event)
		}
		return event
	case <-time.After(5 * time.Second):
		worker.t.Fatal("timed out waiting for a worker message")
		return message{}
	}
}

func (worker *refreshTestWorker) expectResult(id string, requestID int, reason string) *snapshot {
	worker.t.Helper()
	event := worker.next()
	result := event.SubscriptionRefresh
	if event.ID != requestID || event.State.RefreshingSubscriptionID != "" ||
		result == nil || result.SubscriptionID != id || result.Name != id || result.Error != reason {
		worker.t.Fatalf("unexpected refresh result: message %+v, result %+v", event, result)
	}
	if (requestID == 0 && event.Error != "") || (requestID != 0 && event.Error != reason) {
		worker.t.Fatalf("unexpected top-level error %q for refresh %d", event.Error, requestID)
	}
	return event.State
}
