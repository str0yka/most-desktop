package main

import (
	"context"
	"sync"

	"tunnelvpn/internal/subscription"
)

const latencyParallelism = 4

type latencyStatus string

const (
	latencyChecking    latencyStatus = "checking"
	latencySuccess     latencyStatus = "success"
	latencyUnavailable latencyStatus = "unavailable"
)

type latencyResult struct {
	Status       latencyStatus `json:"status"`
	Milliseconds int64         `json:"milliseconds"`
}

type latencySnapshot struct {
	Running bool                     `json:"running"`
	Results map[string]latencyResult `json:"results"`
}

type latencyRun struct {
	cancel context.CancelFunc
	events <-chan latencyEvent
}

type latencyEvent struct {
	ServerID string        `json:"serverId"`
	Result   latencyResult `json:"result"`
}

func (app *controller) resumeLatency(ctx context.Context) {
	progress := app.state.Latency
	if app.latency != nil || progress == nil || !progress.Running ||
		app.state.Status == connecting || app.state.Status == disconnecting {
		return
	}
	pending := make([]subscription.Server, 0, len(app.servers)-len(progress.Results))
	for _, server := range app.servers {
		if _, ok := progress.Results[server.ID]; !ok {
			pending = append(pending, server)
		}
	}
	ctx, cancel := context.WithCancel(ctx)
	events := make(chan latencyEvent)
	app.latency = &latencyRun{cancel: cancel, events: events}
	go runLatency(ctx, pending, events)
}

func (app *controller) pauseLatency() {
	if app.latency == nil {
		return
	}
	app.stopLatency()
	progress := app.state.Latency
	for id, result := range progress.Results {
		if result.Status == latencyChecking {
			delete(progress.Results, id)
		}
	}
	progress.Running = len(progress.Results) < len(app.servers)
}

func (app *controller) clearLatency() {
	app.stopLatency()
	app.state.Latency = nil
}

func (app *controller) stopLatency() {
	if app.latency != nil {
		app.latency.cancel()
		for range app.latency.events {
		}
		app.latency = nil
	}
}

func runLatency(ctx context.Context, servers []subscription.Server, events chan<- latencyEvent) {
	defer close(events)
	jobs := make(chan subscription.Server)
	var workers sync.WaitGroup
	for range min(latencyParallelism, len(servers)) {
		workers.Go(func() {
			for server := range jobs {
				event := latencyEvent{ServerID: server.ID, Result: latencyResult{Status: latencyChecking}}
				if !publishLatency(ctx, events, event) {
					return
				}
				elapsed, err := measureLatency(ctx, server.Outbound)
				result := latencyResult{Status: latencyUnavailable}
				if err == nil {
					result = latencyResult{Status: latencySuccess, Milliseconds: elapsed.Milliseconds()}
				}
				event.Result = result
				if !publishLatency(ctx, events, event) {
					return
				}
			}
		})
	}

queue:
	for _, server := range servers {
		select {
		case <-ctx.Done():
			break queue
		case jobs <- server:
		}
	}
	close(jobs)
	workers.Wait()
}

func publishLatency(ctx context.Context, events chan<- latencyEvent, event latencyEvent) bool {
	select {
	case <-ctx.Done():
		return false
	case events <- event:
		return true
	}
}
