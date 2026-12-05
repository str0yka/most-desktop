package main

import (
	"errors"
	"math"
	"time"
)

func (item profile) refreshInterval() time.Duration {
	hours := item.Metadata.UpdateIntervalHours
	if hours == nil || *hours > uint64(math.MaxInt64/time.Hour) {
		return 0
	}
	return time.Duration(*hours) * time.Hour
}

func (item profile) refreshDeadline() time.Time {
	interval := item.refreshInterval()
	if interval == 0 || item.URL == "" || item.LastUpdatedAt.IsZero() {
		return time.Time{}
	}
	if !item.RefreshRetryAt.IsZero() {
		return item.RefreshRetryAt
	}
	return item.LastUpdatedAt.Add(interval)
}

func (app *controller) nextSubscriptionRefresh() (string, time.Time) {
	var id string
	var deadline time.Time
	for _, item := range app.profiles {
		next := item.refreshDeadline()
		if !next.IsZero() && (deadline.IsZero() || next.Before(deadline)) {
			id, deadline = item.ID, next
		}
	}
	return id, deadline
}

func (app *controller) saveRefreshRetry(id string, failedAt time.Time) error {
	index := app.profileIndex(id)
	if index < 0 {
		return nil
	}
	item := &app.profiles[index]
	deadline := item.refreshDeadline()
	if deadline.IsZero() || failedAt.Before(deadline) {
		return nil
	}
	item.RefreshRetryAt = failedAt.Add(item.refreshInterval())
	if err := saveProfiles(app.path, app.profiles, app.state.SelectedID); err != nil {
		return errors.New("Couldn't save the subscription retry time on this computer.")
	}
	return nil
}
