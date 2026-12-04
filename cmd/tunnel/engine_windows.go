package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/bits"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/xtls/xray-core/core"
	_ "github.com/xtls/xray-core/main/distro/all"
	"golang.org/x/sys/windows"
)

const (
	tunName           = "TunnelVPN"
	tunIPv4           = "198.18.0.1"
	probeURL          = "https://1.1.1.1/cdn-cgi/trace"
	ipUnicastIF       = 31 // Windows IP_UNICAST_IF.
	probeTimeout      = 4 * time.Second
	startupProbeLimit = 12 * time.Second
	probeInterval     = 20 * time.Second
)

type engineProcess struct {
	input    io.WriteCloser
	process  *os.Process
	events   <-chan engineEvent
	done     <-chan struct{}
	stopOnce sync.Once
}

func startEngine(outbound json.RawMessage) (*engineProcess, error) {
	if !windows.GetCurrentProcessToken().IsElevated() {
		return nil, errors.New(engineError(3))
	}
	executable, err := os.Executable()
	if err != nil {
		return nil, errors.New("Couldn't locate the VPN executable.")
	}
	cmd := exec.Command(executable, "--engine")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	input, err := cmd.StdinPipe()
	if err != nil {
		return nil, errors.New("Couldn't open a pipe to the VPN process.")
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		input.Close()
		return nil, errors.New("Couldn't open a pipe to the VPN process.")
	}
	if err := cmd.Start(); err != nil {
		input.Close()
		output.Close()
		return nil, errors.New("Couldn't start the VPN process.")
	}
	events := make(chan engineEvent, 2)
	done := make(chan struct{})
	engine := &engineProcess{input: input, process: cmd.Process, events: events, done: done}
	go func() {
		defer close(done)
		scanner := bufio.NewScanner(output)
		for scanner.Scan() {
			if scanner.Text() == "ready" {
				events <- engineEvent{ready: true}
			}
		}
		var exitError *exec.ExitError
		err := cmd.Wait()
		switch {
		case errors.As(err, &exitError):
			events <- engineEvent{error: engineError(exitError.ExitCode())}
		case err != nil:
			events <- engineEvent{error: "The VPN process exited unexpectedly."}
		default:
			events <- engineEvent{}
		}
	}()
	if err := json.NewEncoder(input).Encode(outbound); err != nil {
		engine.close()
		return nil, errors.New("Couldn't send the configuration to the VPN process.")
	}
	return engine, nil
}

func (engine *engineProcess) stop() {
	engine.stopOnce.Do(func() {
		engine.input.Close()
		go func() {
			timer := time.NewTimer(engineStopTimeout)
			defer timer.Stop()
			select {
			case <-engine.done:
			case <-timer.C:
				engine.process.Kill()
			}
		}()
	})
}

func (engine *engineProcess) close() {
	engine.stop()
	<-engine.done
}

func engineMain() int {
	input := bufio.NewReader(os.Stdin)
	var outbound json.RawMessage
	if err := json.NewDecoder(input).Decode(&outbound); err != nil {
		return 2
	}
	controlOutput := os.Stdout
	os.Stdout = os.Stderr
	if !windows.GetCurrentProcessToken().IsElevated() {
		return 3
	}
	executable, err := os.Executable()
	if err != nil {
		return 4
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(executable), "wintun.dll")); err != nil {
		return 4
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		io.Copy(io.Discard, input)
		cancel()
	}()
	return runEngine(ctx, outbound, controlOutput)
}

func engineConfig(outbound json.RawMessage) ([]byte, error) {
	return json.Marshal(map[string]any{
		"log": map[string]any{"access": "none", "error": "none", "loglevel": "none"},
		"inbounds": []map[string]any{{
			"protocol": "tun",
			"settings": map[string]any{
				"name":                   tunName,
				"gateway":                []string{tunIPv4 + "/30", "fdfe:dcba:9876::1/126"},
				"dns":                    []string{"1.1.1.1", "2606:4700:4700::1111"},
				"autoSystemRoutingTable": []string{"0.0.0.0/0", "::/0"},
				"autoOutboundsInterface": "auto",
				"autoSystemWfpBlockLeak": []string{"dns", "misconfigtun"},
			},
		}},
		"outbounds": []json.RawMessage{outbound},
	})
}

func runEngine(ctx context.Context, outbound json.RawMessage, output io.Writer) (exitCode int) {
	data, err := engineConfig(outbound)
	if err != nil {
		return 2
	}
	config, err := core.LoadConfig("json", bytes.NewReader(data))
	if err != nil {
		return 2
	}
	instance, err := core.New(config)
	if err != nil {
		return 5
	}
	defer func() {
		if err := instance.Close(); err != nil && exitCode == 0 {
			exitCode = 8
		}
	}()
	if err := instance.Start(); err != nil {
		return 5
	}
	if !waitForConnection(ctx) {
		if ctx.Err() != nil {
			return 0
		}
		return 6
	}
	if _, err := fmt.Fprintln(output, "ready"); err != nil {
		return 0
	}
	timer := time.NewTicker(probeInterval)
	defer timer.Stop()
	consecutiveFailures := 0
	for {
		select {
		case <-ctx.Done():
			return 0
		case <-timer.C:
			if probe(ctx) {
				consecutiveFailures = 0
			} else if ctx.Err() == nil {
				consecutiveFailures++
				if consecutiveFailures == 2 {
					return 7
				}
			}
		}
	}
}

func waitForConnection(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, startupProbeLimit)
	defer cancel()
	for ctx.Err() == nil {
		if probe(ctx) {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(750 * time.Millisecond):
		}
	}
	return false
}

func probe(ctx context.Context) bool {
	adapter, err := net.InterfaceByName(tunName)
	if err != nil {
		return false
	}
	dialer := net.Dialer{
		LocalAddr: &net.TCPAddr{IP: net.ParseIP(tunIPv4)},
		Control: func(_, _ string, conn syscall.RawConn) error {
			var bindError error
			err := conn.Control(func(fd uintptr) {
				index := bits.ReverseBytes32(uint32(adapter.Index))
				bindError = windows.SetsockoptInt(windows.Handle(fd), windows.IPPROTO_IP, ipUnicastIF, int(index))
			})
			return errors.Join(err, bindError)
		},
	}
	transport := &http.Transport{DialContext: dialer.DialContext, DisableKeepAlives: true}
	client := http.Client{
		Transport:     transport,
		Timeout:       probeTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, probeURL, nil)
	if err != nil {
		return false
	}
	response, err := client.Do(request)
	if err != nil {
		return false
	}
	response.Body.Close()
	return response.StatusCode == http.StatusOK
}
