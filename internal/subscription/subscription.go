package subscription

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	maxResponseBytes = 2 << 20
	maxURLBytes      = 16 << 10
)

var errNoServers = errors.New("The subscription contains no supported VLESS servers.")

type Server struct {
	ID       string          `json:"id"`
	Name     string          `json:"name"`
	Host     string          `json:"host"`
	Port     uint16          `json:"port"`
	Protocol string          `json:"protocol"`
	Outbound json.RawMessage `json:"-"`
}

func Fetch(ctx context.Context, address string) ([]Server, error) {
	return fetch(ctx, address, http.DefaultTransport)
}

func fetch(ctx context.Context, address string, transport http.RoundTripper) ([]Server, error) {
	address = strings.TrimSpace(address)
	if strings.HasPrefix(strings.ToLower(address), "happ://crypto") {
		return nil, errors.New("Ask your provider for a standard HTTPS link to import an encrypted Happ subscription.")
	}
	location, err := url.Parse(address)
	if len(address) > maxURLBytes || err != nil || !isHTTPS(location) {
		return nil, errors.New("Paste a standard HTTPS subscription link.")
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, location.String(), nil)
	if err != nil {
		return nil, errors.New("Couldn't open the subscription link.")
	}
	request.Header.Set("Accept", "text/plain, */*;q=0.5")

	client := http.Client{
		Transport: transport,
		Timeout:   15 * time.Second,
		CheckRedirect: func(request *http.Request, previous []*http.Request) error {
			if len(previous) >= 5 || !isHTTPS(request.URL) {
				return errors.New("invalid subscription redirect")
			}
			request.Header.Del("Referer")
			return nil
		},
	}
	response, err := client.Do(request)
	if err != nil {
		return nil, downloadError(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("The subscription server returned HTTP %d.", response.StatusCode)
	}
	if response.ContentLength > maxResponseBytes {
		return nil, errors.New("The subscription server's response is too large.")
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
	if err != nil {
		return nil, downloadError(err)
	}
	return Parse(body)
}

func isHTTPS(location *url.URL) bool {
	return location != nil && location.Scheme == "https" &&
		location.Hostname() != "" && location.User == nil
}

func downloadError(err error) error {
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return errors.New("The subscription server didn't respond in time.")
	case errors.Is(err, context.Canceled):
		return errors.New("The subscription download was canceled.")
	default:
		return errors.New("Couldn't download the subscription. Check the link and your internet connection.")
	}
}

func Parse(content []byte) ([]Server, error) {
	if len(content) > maxResponseBytes {
		return nil, errors.New("The subscription server's response is too large.")
	}

	text := strings.TrimPrefix(strings.TrimSpace(string(content)), "\ufeff")
	if servers := parseLines(text); len(servers) > 0 {
		return servers, nil
	}

	encoded := strings.Join(strings.Fields(text), "")
	for _, encoding := range []*base64.Encoding{
		base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding,
	} {
		decoded, err := encoding.DecodeString(encoded)
		if err == nil {
			if servers := parseLines(string(decoded)); len(servers) > 0 {
				return servers, nil
			}
			break
		}
	}
	return nil, errNoServers
}

func parseLines(text string) []Server {
	text = strings.TrimPrefix(strings.TrimSpace(text), "\ufeff")
	var servers []Server
	seen := make(map[string]bool)
	for text != "" {
		var line string
		line, text, _ = strings.Cut(text, "\n")
		server, ok := parseVLESS(strings.TrimSpace(line))
		if !ok || seen[server.ID] {
			continue
		}
		seen[server.ID] = true
		servers = append(servers, server)
	}
	return servers
}
