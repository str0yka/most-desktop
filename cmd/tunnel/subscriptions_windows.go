package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"tunnelvpn/internal/subscription"
)

type profile struct {
	ID             string                `json:"id"`
	URL            string                `json:"url,omitempty"`
	Name           string                `json:"name"`
	Description    string                `json:"description,omitempty"`
	LastUpdatedAt  time.Time             `json:"lastUpdatedAt,omitzero"`
	RefreshRetryAt time.Time             `json:"refreshRetryAt,omitzero"`
	Metadata       subscription.Metadata `json:"metadata,omitzero"`
	Servers        []subscription.Server `json:"-"`
}

func (item profile) rowID(serverID string) string {
	return item.ID + ":" + serverID
}

func (item profile) server(id string) *subscription.Server {
	rawID, ok := strings.CutPrefix(id, item.ID+":")
	if !ok {
		return nil
	}
	for i := range item.Servers {
		if item.Servers[i].ID == rawID {
			return &item.Servers[i]
		}
	}
	return nil
}

type profileSummary struct {
	ID                  string          `json:"id"`
	Name                string          `json:"name"`
	Description         string          `json:"description,omitempty"`
	LastUpdatedAt       time.Time       `json:"lastUpdatedAt,omitzero"`
	UpdateIntervalHours *uint64         `json:"updateIntervalHours,omitempty,string"`
	UsedBytes           *uint64         `json:"usedBytes,omitempty,string"`
	TotalBytes          *uint64         `json:"totalBytes,omitempty,string"`
	ExpiresAt           *uint64         `json:"expiresAt,omitempty,string"`
	HasWebsiteURL       bool            `json:"hasWebsiteURL"`
	HasSupportURL       bool            `json:"hasSupportURL"`
	NeedsURL            bool            `json:"needsURL,omitempty"`
	Servers             []serverSummary `json:"servers"`
}

func summarizeProfile(item profile) profileSummary {
	public := profileSummary{
		ID:                  item.ID,
		Name:                item.Name,
		Description:         item.Description,
		LastUpdatedAt:       item.LastUpdatedAt,
		UpdateIntervalHours: item.Metadata.UpdateIntervalHours,
		UsedBytes:           item.Metadata.UsedBytes,
		TotalBytes:          item.Metadata.TotalBytes,
		ExpiresAt:           item.Metadata.ExpiresAt,
		HasWebsiteURL:       item.Metadata.WebsiteURL != "",
		HasSupportURL:       item.Metadata.SupportURL != "",
		NeedsURL:            item.URL == "",
		Servers:             make([]serverSummary, 0, len(item.Servers)),
	}
	for _, server := range item.Servers {
		summary := serverSummary{ID: item.rowID(server.ID), Protocol: server.Protocol}
		if server.Name != server.Host {
			summary.Name = server.Name
		}
		var outbound struct {
			Stream struct {
				Network  string `json:"network"`
				Security string `json:"security"`
			} `json:"streamSettings"`
		}
		if json.Unmarshal(server.Outbound, &outbound) == nil {
			summary.Transport = outbound.Stream.Network
			summary.Security = outbound.Stream.Security
		}
		public.Servers = append(public.Servers, summary)
	}
	return public
}

type subscriptionDownload struct {
	profileID string
	url       string
	data      subscription.Profile
	err       error
}

type subscriptionJob struct {
	completed <-chan subscriptionDownload
	requestID int
	refresh   *subscriptionRefreshResult
}

type subscriptionRefreshResult struct {
	SubscriptionID string `json:"subscriptionId"`
	Name           string `json:"name"`
	Error          string `json:"error,omitempty"`
}

func (app *controller) refreshResult(id string) *subscriptionRefreshResult {
	result := &subscriptionRefreshResult{SubscriptionID: id}
	if index := app.profileIndex(id); index >= 0 {
		result.Name = app.profiles[index].Name
	}
	return result
}

func (app *controller) downloadSubscription(ctx context.Context, input request) (<-chan subscriptionDownload, error) {
	result := subscriptionDownload{url: strings.TrimSpace(input.Value)}
	if input.Method == "refreshSubscription" {
		index := app.profileIndex(input.Value)
		if index < 0 {
			return nil, errors.New("This subscription is no longer available.")
		}
		item := app.profiles[index]
		result.profileID, result.url = item.ID, item.URL
		if result.url == "" {
			result.url = strings.TrimSpace(input.URL)
			if result.url == "" {
				return nil, errors.New("Enter the original subscription link to update this list.")
			}
		}
	}
	for _, item := range app.profiles {
		if item.ID != result.profileID && item.URL != "" && item.URL == result.url {
			return nil, errors.New("This subscription has already been added.")
		}
	}

	completed := make(chan subscriptionDownload, 1)
	go func() {
		result.data, result.err = subscription.Fetch(ctx, result.url)
		completed <- result
	}()
	return completed, nil
}

func (app *controller) completeSubscription(result subscriptionDownload, updatedAt time.Time) error {
	if result.err != nil {
		return result.err
	}
	if len(result.data.Servers) == 0 {
		return errors.New("The subscription contains no supported VLESS servers.")
	}
	item := profile{
		ID:            result.profileID,
		URL:           result.url,
		Name:          result.data.Name,
		Description:   result.data.Description,
		LastUpdatedAt: updatedAt,
		Metadata:      result.data.Metadata,
		Servers:       result.data.Servers,
	}
	if item.ID == "" {
		item.ID = rand.Text()
		if err := app.setProfiles(slices.Concat(app.profiles, []profile{item}), app.state.SelectedID); err != nil {
			return err
		}
		app.restartGlobalLatency()
		if app.state.Status == failed && len(app.profiles) == 1 {
			app.setStatus(disconnected, "")
		}
		return nil
	}

	index := app.profileIndex(item.ID)
	if index < 0 {
		return errors.New("This subscription is no longer available.")
	}
	old := app.profiles[index]
	selected := app.state.SelectedID
	if app.hasActiveSelection() && old.server(selected) != nil && item.server(selected) == nil {
		return errors.New("The connected server changed. Disconnect the VPN before updating this subscription.")
	}

	profiles := slices.Clone(app.profiles)
	profiles[index] = item
	if old.server(selected) != nil && item.server(selected) == nil {
		selected = item.rowID(item.Servers[0].ID)
	}
	if err := app.setProfiles(profiles, selected); err != nil {
		return err
	}
	app.clearProfileLatency(old)
	return nil
}

func (app *controller) removeSubscription(id string, allowDisconnect bool) error {
	index := app.profileIndex(id)
	if index < 0 {
		return errors.New("This subscription is no longer available.")
	}
	if app.state.Status.transitioning() {
		return errors.New("Wait for the VPN to finish connecting or disconnecting before removing a subscription.")
	}
	item := app.profiles[index]
	disconnect := app.state.Status == connected && item.server(app.state.SelectedID) != nil
	if disconnect && !allowDisconnect {
		return errors.New("Confirm that you want to disconnect the VPN and remove this subscription.")
	}
	profiles := slices.Delete(slices.Clone(app.profiles), index, index+1)
	if err := app.setProfiles(profiles, app.state.SelectedID); err != nil {
		return err
	}
	app.clearProfileLatency(item)
	if disconnect {
		app.stopConnection(disconnecting)
	}
	return nil
}

func (app *controller) hasActiveSelection() bool {
	switch app.state.Status {
	case connected, connecting, stoppingForSwitch, connectingForSwitch:
		return true
	default:
		return false
	}
}

func (app *controller) subscriptionURL(id string) (string, error) {
	index := app.profileIndex(id)
	if index < 0 {
		return "", errors.New("This subscription is no longer available.")
	}
	url := app.profiles[index].URL
	if url == "" {
		return "", errors.New("Refresh this subscription with its original URL before copying.")
	}
	return url, nil
}

func (app *controller) subscriptionLink(id, kind string) (string, error) {
	index := app.profileIndex(id)
	if index < 0 {
		return "", errors.New("This subscription is no longer available.")
	}
	metadata := app.profiles[index].Metadata
	var address string
	switch kind {
	case "website":
		address = metadata.WebsiteURL
	case "support":
		address = metadata.SupportURL
	default:
		return "", errors.New("Unknown subscription link.")
	}
	if address == "" {
		return "", errors.New("The subscription link is unavailable.")
	}
	return address, nil
}

func (app *controller) profileIndex(id string) int {
	return slices.IndexFunc(app.profiles, func(item profile) bool { return item.ID == id })
}

func findServer(profiles []profile, id string) *subscription.Server {
	for _, item := range profiles {
		if server := item.server(id); server != nil {
			return server
		}
	}
	return nil
}

func preferredServer(profiles []profile, selected string) string {
	if findServer(profiles, selected) != nil {
		return selected
	}
	if len(profiles) != 0 {
		return profiles[0].rowID(profiles[0].Servers[0].ID)
	}
	return ""
}

func (app *controller) setProfiles(profiles []profile, selected string) error {
	selected = preferredServer(profiles, selected)
	if err := saveProfiles(app.path, profiles, selected); err != nil {
		return errors.New("Couldn't save the subscriptions on this computer.")
	}
	app.replaceProfiles(profiles, selected)
	return nil
}

func (app *controller) replaceProfiles(profiles []profile, selected string) {
	app.profiles = profiles
	app.state.Subscriptions = make([]profileSummary, 0, len(profiles))
	for _, item := range profiles {
		app.state.Subscriptions = append(app.state.Subscriptions, summarizeProfile(item))
	}
	app.state.SelectedID = selected
}
