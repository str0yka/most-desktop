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
	"net/netip"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"

	xraynet "github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/common/platform"
	"github.com/xtls/xray-core/core"
	"github.com/xtls/xray-core/transport/internet"
	"golang.org/x/sys/windows"
	"golang.zx2c4.com/wireguard/windows/tunnel/winipcfg"
)

const (
	latencyProbeArg = "--latency-probe"
	latencyTimeout  = 5 * time.Second
)

func measureLatency(ctx context.Context, outbound json.RawMessage) (time.Duration, error) {
	// Xray's DNS, dialer and logger include process-wide state. Give each probe
	// its own process, using the same executable identity as the TUN for WFP.
	ctx, cancel := context.WithTimeout(ctx, latencyTimeout+3*time.Second)
	defer cancel()
	executable, err := os.Executable()
	if err != nil {
		return 0, err
	}
	cmd := exec.CommandContext(ctx, executable, latencyProbeArg)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	cmd.Env = append(os.Environ(), platform.BrowserDialerAddress+"=")
	var output bytes.Buffer
	cmd.Stdout = &output
	input, err := cmd.StdinPipe()
	if err != nil {
		return 0, err
	}
	defer input.Close()
	cmd.Cancel = input.Close
	cmd.WaitDelay = 500 * time.Millisecond
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	writeErr := json.NewEncoder(input).Encode(outbound)
	if writeErr != nil {
		input.Close()
	}
	processErr := cmd.Wait()
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if err := errors.Join(writeErr, processErr); err != nil {
		return 0, err
	}
	var elapsed time.Duration
	if err := json.Unmarshal(output.Bytes(), &elapsed); err != nil || elapsed <= 0 || elapsed > latencyTimeout {
		return 0, errors.New("invalid latency probe result")
	}
	return elapsed, nil
}

func latencyProbeMain() int {
	output := os.Stdout
	os.Stdout = os.Stderr
	input := bufio.NewReader(os.Stdin)
	var outbound json.RawMessage
	if err := json.NewDecoder(input).Decode(&outbound); err != nil {
		return 2
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		io.Copy(io.Discard, input)
		cancel()
	}()
	if err := configureLatencyDialer(); err != nil {
		return 1
	}
	elapsed, err := runLatencyProbe(ctx, outbound)
	if err != nil {
		return 1
	}
	if err := json.NewEncoder(output).Encode(elapsed); err != nil {
		return 1
	}
	return 0
}

func runLatencyProbe(ctx context.Context, outbound json.RawMessage) (elapsed time.Duration, err error) {
	var profile struct {
		Protocol string `json:"protocol"`
	}
	if err := json.Unmarshal(outbound, &profile); err != nil || profile.Protocol != "vless" {
		return 0, errors.New("invalid VLESS latency probe profile")
	}
	data, err := json.Marshal(map[string]any{
		"log":       map[string]any{"access": "none", "error": "none", "loglevel": "none"},
		"outbounds": []json.RawMessage{outbound},
	})
	if err != nil {
		return 0, err
	}
	config, err := core.LoadConfig("json", bytes.NewReader(data))
	if err != nil {
		return 0, err
	}
	instance, err := core.NewWithContext(ctx, config)
	if err != nil {
		return 0, err
	}
	defer func() {
		err = errors.Join(err, instance.Close())
	}()
	if err := instance.Start(); err != nil {
		return 0, err
	}
	ctx, cancel := context.WithTimeout(ctx, latencyTimeout)
	defer cancel()
	transport := &http.Transport{
		// HTTP's transport detaches its dial from request cancellation. Use the
		// probe's context so Xray's upstream operation shares the deadline.
		DialContext: func(_ context.Context, network, address string) (net.Conn, error) {
			destination, err := xraynet.ParseDestination(network + ":" + address)
			if err != nil {
				return nil, err
			}
			return core.Dial(ctx, instance, destination)
		},
		DisableKeepAlives: true,
	}
	defer transport.CloseIdleConnections()
	client := http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, probeURL, nil)
	if err != nil {
		return 0, err
	}
	start := time.Now()
	response, err := client.Do(request)
	elapsed = time.Since(start)
	if err != nil {
		return 0, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("latency probe returned HTTP %d", response.StatusCode)
	}
	return elapsed, nil
}

type latencyRoute struct {
	prefix netip.Prefix
	luid   winipcfg.LUID
	index  uint32
	metric uint64
}

func configureLatencyDialer() error {
	adapters, err := winipcfg.GetAdaptersAddresses(windows.AF_UNSPEC, 0)
	if err != nil {
		return err
	}
	outsideTUN := make(map[winipcfg.LUID]*winipcfg.IPAdapterAddresses)
	tunActive := false
	for _, adapter := range adapters {
		if adapter.OperStatus != winipcfg.IfOperStatusUp {
			continue
		}
		if strings.EqualFold(adapter.FriendlyName(), tunName) {
			tunActive = true
			continue
		}
		outsideTUN[adapter.LUID] = adapter
	}
	if !tunActive {
		return nil
	}
	entries, err := winipcfg.GetIPForwardTable2(windows.AF_UNSPEC)
	if err != nil {
		return err
	}
	routes := make([]latencyRoute, 0, len(entries))
	for _, entry := range entries {
		adapter := outsideTUN[entry.InterfaceLUID]
		prefix := entry.DestinationPrefix.Prefix()
		if adapter == nil || entry.InterfaceIndex == 0 || !prefix.IsValid() {
			continue
		}
		metric := adapter.Ipv4Metric
		if prefix.Addr().Is6() {
			metric = adapter.Ipv6Metric
		}
		routes = append(routes, latencyRoute{
			prefix: prefix, luid: entry.InterfaceLUID, index: entry.InterfaceIndex,
			metric: uint64(entry.Metric) + uint64(metric),
		})
	}
	// Bind Xray's sockets and leave name resolution to Windows DNS policy.
	return internet.RegisterDialerController(func(network, address string, conn syscall.RawConn) error {
		return bindLatencySocket(routes, network, address, conn)
	})
}

func bindLatencySocket(routes []latencyRoute, network, address string, conn syscall.RawConn) error {
	remote, err := netip.ParseAddrPort(address)
	if err != nil {
		return err
	}
	ip := remote.Addr().Unmap().WithZone("")
	zone := remote.Addr().Zone()
	if ip.IsLoopback() {
		return nil
	}
	family := winipcfg.AddressFamily(windows.AF_INET6)
	if ip.Is4() {
		family = windows.AF_INET
	}
	var best *latencyRoute
	for i := range routes {
		route := &routes[i]
		if !route.prefix.Contains(ip) || (zone != "" && zone != strconv.FormatUint(uint64(route.index), 10)) ||
			(best != nil && (route.prefix.Bits() < best.prefix.Bits() ||
				(route.prefix.Bits() == best.prefix.Bits() && route.metric >= best.metric))) {
			continue
		}
		adapter, err := route.luid.IPInterface(family)
		// Windows can ignore the per-socket interface when either option is enabled.
		if err != nil || adapter.WeakHostSend || adapter.ForwardingEnabled {
			continue
		}
		best = route
	}
	if best == nil {
		return errors.New("no route outside TunnelVPN")
	}
	level, option, index := windows.IPPROTO_IPV6, internet.IPV6_UNICAST_IF, int(best.index)
	if ip.Is4() {
		level, option, index = windows.IPPROTO_IP, ipUnicastIF, int(bits.ReverseBytes32(best.index))
	}
	var socketErr error
	controlErr := conn.Control(func(fd uintptr) {
		handle := windows.Handle(fd)
		if network == "udp6" {
			ipv6Only, err := windows.GetsockoptInt(handle, windows.IPPROTO_IPV6, windows.IPV6_V6ONLY)
			if err != nil {
				socketErr = internet.NewBindError(err)
				return
			}
			if ipv6Only == 0 {
				// Xray retries a bind failure on a socket of the destination's family.
				socketErr = internet.NewBindError(errors.New("latency probe requires a single-family UDP socket"))
				return
			}
		}
		if err := windows.SetsockoptInt(handle, level, option, index); err != nil {
			socketErr = internet.NewBindError(err)
		}
	})
	return errors.Join(controlErr, socketErr)
}
