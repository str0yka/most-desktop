//go:build windows

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"tunnelvpn/internal/subscription"
)

type status string

const (
	disconnected  status = "disconnected"
	connecting    status = "connecting"
	connected     status = "connected"
	disconnecting status = "disconnecting"
	failed        status = "error"
)

type snapshot struct {
	Status      status           `json:"status"`
	Servers     []serverSummary  `json:"servers"`
	SelectedID  string           `json:"selectedId"`
	ConnectedAt time.Time        `json:"connectedAt,omitzero"`
	Error       string           `json:"error,omitempty"`
	Latency     *latencySnapshot `json:"latency,omitempty"`
}

type serverSummary struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Protocol  string `json:"protocol"`
	Transport string `json:"transport"`
	Security  string `json:"security"`
}

type request struct {
	ID     int    `json:"id"`
	Method string `json:"method"`
	Value  string `json:"value"`
}

type message struct {
	ID            int           `json:"id,omitempty"`
	State         *snapshot     `json:"state,omitempty"`
	LatencyUpdate *latencyEvent `json:"latencyUpdate,omitempty"`
	Error         string        `json:"error,omitempty"`
}

type controller struct {
	state   snapshot
	servers []subscription.Server
	path    string
	engine  *engineProcess
	latency *latencyRun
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
	if err := runController(os.Args[1]); err != nil {
		os.Exit(1)
	}
}

func runController(path string) error {
	app := controller{path: path, state: snapshot{Status: disconnected}}
	defer func() {
		app.clearLatency()
		if app.engine != nil {
			app.engine.close()
		}
	}()
	servers, selected, err := loadProfiles(path)
	app.replaceProfiles(servers, selected)
	if err != nil {
		app.setStatus(failed, "Couldn't load the server list. Import your subscription again.")
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	requests := make(chan request)
	go func() {
		defer cancel()
		scanner := bufio.NewScanner(os.Stdin)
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

	output := json.NewEncoder(os.Stdout)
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
		select {
		case <-ctx.Done():
			return nil
		case input := <-requests:
			reply := message{ID: input.ID, State: &app.state}
			if err := app.handle(ctx, input); err != nil {
				reply.Error = err.Error()
			}
			if err := output.Encode(reply); err != nil {
				return err
			}
		case event := <-events:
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
				app.state.Latency.Running = false
			}
			if err := output.Encode(update); err != nil {
				return err
			}
		}
	}
}

func (app *controller) handle(ctx context.Context, input request) error {
	switch input.Method {
	case "getState":
		return nil
	case "checkLatency":
		if len(app.servers) == 0 {
			return errors.New("Add a subscription to check server latency.")
		}
		if app.state.Latency == nil || !app.state.Latency.Running {
			app.state.Latency = &latencySnapshot{
				Running: true,
				Results: make(map[string]latencyResult, len(app.servers)),
			}
		}
	case "importSubscription", "selectServer":
		if app.engine != nil {
			return errors.New("Disconnect the VPN before updating the server list or choosing another server.")
		}
		if input.Method == "selectServer" {
			if app.findServer(input.Value) == nil {
				return errors.New("This server is no longer available.")
			}
			return app.setProfiles(app.servers, input.Value)
		}
		servers, err := subscription.Fetch(ctx, input.Value)
		if err != nil {
			return err
		}
		selected := servers[0].ID
		for _, server := range servers {
			if server.ID == app.state.SelectedID {
				selected = server.ID
				break
			}
		}
		if err := app.setProfiles(servers, selected); err != nil {
			return err
		}
		app.clearLatency()
	case "connect":
		if app.engine != nil {
			return nil
		}
		server := app.findServer(app.state.SelectedID)
		if server == nil {
			return errors.New("Import a subscription and choose a server.")
		}
		app.pauseLatency()
		engine, err := startEngine(server.Outbound)
		if err != nil {
			app.setStatus(failed, err.Error())
			return nil
		}
		app.engine = engine
		app.setStatus(connecting, "")
	case "disconnect":
		if app.engine != nil {
			app.pauseLatency()
			app.setStatus(disconnecting, "")
			app.engine.stop()
		} else {
			app.setStatus(disconnected, "")
		}
	default:
		return errors.New("Unknown VPN command.")
	}
	return nil
}

func (app *controller) update(event engineEvent) {
	if event.ready {
		if app.state.Status == connecting {
			app.setStatus(connected, "")
		}
		return
	}
	app.engine = nil
	if event.error != "" {
		app.setStatus(failed, event.error)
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

func (app *controller) findServer(id string) *subscription.Server {
	for index := range app.servers {
		if app.servers[index].ID == id {
			return &app.servers[index]
		}
	}
	return nil
}

func (app *controller) setProfiles(servers []subscription.Server, selected string) error {
	if err := saveProfiles(app.path, servers, selected); err != nil {
		return errors.New("Couldn't save the server list on this computer.")
	}
	app.replaceProfiles(servers, selected)
	app.setStatus(disconnected, "")
	return nil
}

func (app *controller) replaceProfiles(servers []subscription.Server, selected string) {
	list := make([]serverSummary, 0, len(servers))
	for _, server := range servers {
		summary := serverSummary{ID: server.ID, Protocol: server.Protocol}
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
		list = append(list, summary)
	}
	app.servers = servers
	app.state.Servers = list
	app.state.SelectedID = selected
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
