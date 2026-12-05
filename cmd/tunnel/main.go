//go:build windows

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"tunnelvpn/internal/subscription"
)

type status string

const (
	disconnected        status = "disconnected"
	connecting          status = "connecting"
	connected           status = "connected"
	disconnecting       status = "disconnecting"
	stoppingForSwitch   status = "stoppingForSwitch"
	connectingForSwitch status = "connectingForSwitch"
	failed              status = "error"
)

func (s status) transitioning() bool {
	switch s {
	case connecting, disconnecting, stoppingForSwitch, connectingForSwitch:
		return true
	default:
		return false
	}
}

type snapshot struct {
	Status                   status           `json:"status"`
	Subscriptions            []profileSummary `json:"subscriptions"`
	SelectedID               string           `json:"selectedId"`
	ConnectedAt              time.Time        `json:"connectedAt,omitzero"`
	Error                    string           `json:"error,omitempty"`
	Latency                  *latencySnapshot `json:"latency,omitempty"`
	RefreshingSubscriptionID string           `json:"refreshingSubscriptionId,omitempty"`
}

type serverSummary struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Protocol  string `json:"protocol"`
	Transport string `json:"transport"`
	Security  string `json:"security"`
}

type request struct {
	ID              int    `json:"id"`
	Method          string `json:"method"`
	Value           string `json:"value"`
	URL             string `json:"url"`
	AllowDisconnect bool   `json:"allowDisconnect"`
	LinkKind        string `json:"linkKind"`
}

type message struct {
	ID                  int                        `json:"id,omitempty"`
	State               *snapshot                  `json:"state,omitempty"`
	LatencyUpdate       *latencyEvent              `json:"latencyUpdate,omitempty"`
	Error               string                     `json:"error,omitempty"`
	SubscriptionURL     string                     `json:"subscriptionURL,omitempty"`
	SubscriptionRefresh *subscriptionRefreshResult `json:"subscriptionRefresh,omitempty"`
}

type controller struct {
	state        snapshot
	profiles     []profile
	path         string
	engine       *engineProcess
	latency      *latencyRun
	launchEngine func(json.RawMessage) (*engineProcess, error)
}

func main() {
	if len(os.Args) != 2 {
		os.Exit(2)
	}
	if os.Args[1] == "--engine" {
		os.Exit(engineMain())
	}
	if os.Args[1] == latencyProbeArg {
		os.Exit(latencyProbeMain())
	}
	if err := runController(os.Args[1], os.Stdin, os.Stdout, time.Now); err != nil {
		os.Exit(1)
	}
}

func runController(path string, stdin io.Reader, stdout io.Writer, now func() time.Time) error {
	app := controller{path: path, state: snapshot{Status: disconnected}, launchEngine: startEngine}
	defer func() {
		app.stopLatency()
		if app.engine != nil {
			app.engine.close()
		}
	}()
	profiles, selected, err := loadProfiles(path)
	app.replaceProfiles(profiles, selected)
	if err != nil {
		app.setStatus(failed, "Couldn't load the server list. Import your subscription again.")
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	requests := make(chan request)
	go func() {
		defer cancel()
		scanner := bufio.NewScanner(stdin)
		for scanner.Scan() {
			var input request
			if json.Unmarshal(scanner.Bytes(), &input) != nil || input.ID <= 0 {
				return
			}
			select {
			case requests <- input:
			case <-ctx.Done():
				return
			}
		}
	}()

	output := json.NewEncoder(stdout)
	reply := func(response message, err error) error {
		if err != nil {
			response.Error = err.Error()
		}
		return output.Encode(response)
	}
	var download subscriptionJob
	finishDownload := func(err error) error {
		response := message{ID: download.requestID, State: &app.state, SubscriptionRefresh: download.refresh}
		download = subscriptionJob{}
		app.state.RefreshingSubscriptionID = ""
		if response.SubscriptionRefresh != nil && err != nil {
			retryErr := app.saveRefreshRetry(response.SubscriptionRefresh.SubscriptionID, now().UTC())
			err = errors.Join(err, retryErr)
			response.SubscriptionRefresh.Error = err.Error()
		}
		if response.ID == 0 {
			return output.Encode(response)
		}
		return reply(response, err)
	}
	startDownload := func(input request) error {
		download.requestID = input.ID
		if input.Method == "refreshSubscription" {
			download.refresh = app.refreshResult(input.Value)
		}
		var err error
		download.completed, err = app.downloadSubscription(ctx, input)
		if err != nil {
			return finishDownload(err)
		}
		if download.refresh != nil {
			app.state.RefreshingSubscriptionID = download.refresh.SubscriptionID
			return output.Encode(message{State: &app.state})
		}
		return nil
	}
	timer := time.NewTimer(0)
	timer.Stop()
	defer timer.Stop()
	for {
		app.resumeLatency(ctx)
		var events <-chan engineEvent
		if app.engine != nil {
			events = app.engine.events
		}
		var latencyEvents <-chan latencyEvent
		if app.latency != nil {
			latencyEvents = app.latency.events
		}
		var due <-chan time.Time
		var dueID string
		if download.completed == nil {
			id, deadline := app.nextSubscriptionRefresh()
			if id != "" {
				dueID, due = id, timer.C
				timer.Reset(deadline.Sub(now()))
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case <-due:
			if err := startDownload(request{Method: "refreshSubscription", Value: dueID}); err != nil {
				return err
			}
		case input := <-requests:
			var err error
			switch input.Method {
			case "getSubscriptionURL":
				url, err := app.subscriptionURL(input.Value)
				if err := reply(message{ID: input.ID, SubscriptionURL: url}, err); err != nil {
					return err
				}
				continue
			case "getSubscriptionLink":
				url, err := app.subscriptionLink(input.Value, input.LinkKind)
				if err := reply(message{ID: input.ID, SubscriptionURL: url}, err); err != nil {
					return err
				}
				continue
			case "importSubscription", "refreshSubscription":
				if download.completed == nil {
					if err := startDownload(input); err != nil {
						return err
					}
					continue
				}
				err = errors.New("Wait for the current subscription download to finish.")
				response := message{ID: input.ID, State: &app.state}
				if input.Method == "refreshSubscription" {
					if download.requestID == 0 && app.state.RefreshingSubscriptionID == input.Value {
						download.requestID = input.ID
						continue
					}
					response.SubscriptionRefresh = app.refreshResult(input.Value)
					response.SubscriptionRefresh.Error = err.Error()
				}
				if err := reply(response, err); err != nil {
					return err
				}
				continue
			default:
				err = app.handle(input)
			}
			if err := reply(message{ID: input.ID, State: &app.state}, err); err != nil {
				return err
			}
		case result := <-download.completed:
			if err := finishDownload(app.completeSubscription(result, now().UTC())); err != nil {
				return err
			}
		case event := <-events:
			if ctx.Err() != nil {
				return nil
			}
			app.update(event)
			if err := output.Encode(message{State: &app.state}); err != nil {
				return err
			}
		case event, ok := <-latencyEvents:
			update := message{State: &app.state}
			if ok {
				app.state.Latency.Results[event.ServerID] = event.Result
				update = message{LatencyUpdate: &event}
			} else {
				app.latency.cancel()
				app.latency = nil
				app.state.Latency.finish()
			}
			if err := output.Encode(update); err != nil {
				return err
			}
		}
	}
}

func (app *controller) handle(input request) error {
	current := app.state.Status
	switch input.Method {
	case "getState":
		return nil
	case "checkLatency":
		if app.profileIndex(input.Value) < 0 {
			return errors.New("This subscription is no longer available.")
		}
		return app.checkLatency(input.Value)
	case "checkAllLatency":
		return app.checkLatency("")
	case "selectServer", "switchServer":
		if current.transitioning() {
			return errors.New("Choose a server after the VPN finishes connecting or disconnecting.")
		}
		server := findServer(app.profiles, input.Value)
		if server == nil {
			return errors.New("This server is no longer available.")
		}
		if current == connected && input.Value == app.state.SelectedID {
			return nil
		}
		if err := app.setProfiles(app.profiles, input.Value); err != nil {
			return err
		}
		if current == connected {
			app.stopConnection(stoppingForSwitch)
		} else if input.Method == "switchServer" {
			app.startConnection(server, connectingForSwitch)
		} else {
			app.setStatus(disconnected, "")
		}
	case "removeSubscription":
		return app.removeSubscription(input.Value, input.AllowDisconnect)
	case "connect":
		if current == connected || current.transitioning() {
			return nil
		}
		server := findServer(app.profiles, app.state.SelectedID)
		if server == nil {
			return errors.New("Import a subscription and choose a server.")
		}
		app.startConnection(server, connecting)
	case "disconnect":
		switch current {
		case connected, connecting:
			app.stopConnection(disconnecting)
		case disconnecting, stoppingForSwitch, connectingForSwitch:
		default:
			app.setStatus(disconnected, "")
		}
	default:
		return errors.New("Unknown VPN command.")
	}
	return nil
}

func (app *controller) startConnection(server *subscription.Server, next status) {
	app.pauseLatency()
	engine, err := app.launchEngine(server.Outbound)
	if err != nil {
		app.setStatus(failed, err.Error())
		return
	}
	app.engine = engine
	app.setStatus(next, "")
}

func (app *controller) stopConnection(next status) {
	app.pauseLatency()
	app.setStatus(next, "")
	app.engine.stop()
}

func (app *controller) update(event engineEvent) {
	if event.ready {
		if app.state.Status == connecting || app.state.Status == connectingForSwitch {
			app.setStatus(connected, "")
		}
		return
	}
	app.engine = nil
	if app.state.Status == stoppingForSwitch {
		app.startConnection(findServer(app.profiles, app.state.SelectedID), connectingForSwitch)
		return
	}
	if event.error != "" {
		app.setStatus(failed, event.error)
		return
	}
	if app.state.Status == connectingForSwitch {
		app.setStatus(failed, "The VPN process exited before the connection was ready.")
		return
	}
	app.setStatus(disconnected, "")
}

func (app *controller) setStatus(next status, detail string) {
	if next != connected {
		app.state.ConnectedAt = time.Time{}
	} else if app.state.Status != connected {
		app.state.ConnectedAt = time.Now().UTC()
	}
	app.state.Status, app.state.Error = next, detail
}

var startupErrors = map[int]string{
	2: "Couldn't read the server configuration.",
	3: "Run the app as administrator to connect to the VPN.",
	4: "Couldn't find Wintun. Rebuild the app.",
	5: "Xray couldn't start the network adapter. Check the server configuration and any other active VPNs.",
	6: "The server didn't respond to the VPN connection check. Choose another server or try again.",
	7: "The VPN connection was lost. Try connecting again.",
	8: "Xray encountered an error while disconnecting the VPN.",
}

type engineEvent struct {
	ready bool
	error string
}

func engineError(code int) string {
	if text, ok := startupErrors[code]; ok {
		return text
	}
	return fmt.Sprintf("The VPN process exited unexpectedly with code %d.", code)
}

const engineStopTimeout = 12 * time.Second
