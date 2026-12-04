package main

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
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
	Running        bool                     `json:"running"`
	SubscriptionID string                   `json:"subscriptionId,omitempty"`
	Results        map[string]latencyResult `json:"results"`
}

func (progress *latencySnapshot) finish() {
	progress.Running = false
	progress.SubscriptionID = ""
}

type latencyRun struct {
	cancel context.CancelFunc
	events <-chan latencyEvent
}

type latencyEvent struct {
	ServerID string        `json:"serverId"`
	Result   latencyResult `json:"result"`
}

type latencyTarget struct {
	id       string
	outbound json.RawMessage
}

func (app *controller) latencyProfiles(id string) []profile {
	if id == "" {
		return app.profiles
	}
	index := app.profileIndex(id)
	if index < 0 {
		return nil
	}
	return app.profiles[index : index+1]
}

func (app *controller) checkLatency(id string) error {
	profiles := app.latencyProfiles(id)
	if len(profiles) == 0 {
		return errors.New("There are no servers to check.")
	}
	progress := app.state.Latency
	if progress != nil && progress.Running {
		if progress.SubscriptionID == id {
			return nil
		}
		return errors.New("Wait for the current ping check to finish.")
	}
	if progress == nil {
		progress = &latencySnapshot{Results: make(map[string]latencyResult)}
		app.state.Latency = progress
	}
	for _, item := range profiles {
		for _, server := range item.Servers {
			delete(progress.Results, item.rowID(server.ID))
		}
	}
	progress.Running = true
	progress.SubscriptionID = id
	return nil
}

func (app *controller) pendingLatencyTargets(progress *latencySnapshot) []latencyTarget {
	var pending []latencyTarget
	for _, item := range app.latencyProfiles(progress.SubscriptionID) {
		for _, server := range item.Servers {
			id := item.rowID(server.ID)
			if _, ok := progress.Results[id]; !ok {
				pending = append(pending, latencyTarget{id: id, outbound: server.Outbound})
			}
		}
	}
	return pending
}

func (app *controller) resumeLatency(ctx context.Context) {
	progress := app.state.Latency
	if app.latency != nil || progress == nil || !progress.Running ||
		app.state.Status.transitioning() {
		return
	}
	pending := app.pendingLatencyTargets(progress)
	ctx, cancel := context.WithCancel(ctx)
	events := make(chan latencyEvent)
	app.latency = &latencyRun{cancel: cancel, events: events}
	go runLatency(ctx, pending, events)
}

func (app *controller) pauseLatency() {
	if app.latency == nil {
		return
	}
	app.interruptLatency()
	progress := app.state.Latency
	if len(app.pendingLatencyTargets(progress)) == 0 {
		progress.finish()
	}
}

func (app *controller) interruptLatency() {
	app.stopLatency()
	for id, result := range app.state.Latency.Results {
		if result.Status == latencyChecking {
			delete(app.state.Latency.Results, id)
		}
	}
}

func (app *controller) restartGlobalLatency() {
	progress := app.state.Latency
	if progress == nil || !progress.Running || progress.SubscriptionID != "" {
		return
	}
	app.interruptLatency()
	if len(app.profiles) == 0 {
		progress.finish()
	}
}

func (app *controller) clearProfileLatency(item profile) {
	progress := app.state.Latency
	if progress == nil {
		return
	}
	if progress.SubscriptionID == item.ID {
		app.stopLatency()
		progress.finish()
	}
	for _, server := range item.Servers {
		delete(progress.Results, item.rowID(server.ID))
	}
	app.restartGlobalLatency()
}

func (app *controller) stopLatency() {
	if app.latency != nil {
		app.latency.cancel()
		for range app.latency.events {
		}
		app.latency = nil
	}
}

func runLatency(ctx context.Context, servers []latencyTarget, events chan<- latencyEvent) {
	defer close(events)
	jobs := make(chan latencyTarget)
	var workers sync.WaitGroup
	for range min(latencyParallelism, len(servers)) {
		workers.Go(func() {
			for server := range jobs {
				event := latencyEvent{ServerID: server.id, Result: latencyResult{Status: latencyChecking}}
				if !publishLatency(ctx, events, event) {
					return
				}
				elapsed, err := measureLatency(ctx, server.outbound)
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
