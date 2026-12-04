package subscription

import (
	"cmp"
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
	"unicode/utf8"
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

type Profile struct {
	Name        string
	Description string
	Servers     []Server
}

func Fetch(ctx context.Context, address string) (Profile, error) {
	return fetch(ctx, address, http.DefaultTransport)
}

func fetch(ctx context.Context, address string, transport http.RoundTripper) (Profile, error) {
	address = strings.TrimSpace(address)
	if strings.HasPrefix(strings.ToLower(address), "happ://crypto") {
		return Profile{}, errors.New("Ask your provider for a standard HTTPS link to import an encrypted Happ subscription.")
	}
	location, err := url.Parse(address)
	if len(address) > maxURLBytes || err != nil || !isHTTPS(location) {
		return Profile{}, errors.New("Paste a standard HTTPS subscription link.")
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, location.String(), nil)
	if err != nil {
		return Profile{}, errors.New("Couldn't open the subscription link.")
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
		return Profile{}, downloadError(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return Profile{}, fmt.Errorf("The subscription server returned HTTP %d.", response.StatusCode)
	}
	if response.ContentLength > maxResponseBytes {
		return Profile{}, errors.New("The subscription server's response is too large.")
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
	if err != nil {
		return Profile{}, downloadError(err)
	}
	profile, err := parseProfile(body)
	if err != nil {
		return Profile{}, err
	}
	profile.Name = cmp.Or(providerText(response.Header.Get("Profile-Title")), profile.Name, location.Hostname())
	profile.Description = cmp.Or(providerText(response.Header.Get("Announce")), profile.Description)
	return profile, nil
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
	profile, err := parseProfile(content)
	return profile.Servers, err
}

func parseProfile(content []byte) (Profile, error) {
	if len(content) > maxResponseBytes {
		return Profile{}, errors.New("The subscription server's response is too large.")
	}

	text := trimProfileText(string(content))
	profile := parseLines(text)
	if len(profile.Servers) > 0 {
		return profile, nil
	}

	var encoded strings.Builder
	for line := range strings.SplitSeq(text, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "#") {
			continue
		}
		for field := range strings.FieldsSeq(line) {
			encoded.WriteString(field)
		}
	}
	decoded, ok := decodeBase64(encoded.String())
	if !ok {
		return Profile{}, errNoServers
	}
	inner := parseLines(trimProfileText(string(decoded)))
	if len(inner.Servers) == 0 {
		return Profile{}, errNoServers
	}
	inner.Name = cmp.Or(profile.Name, inner.Name)
	inner.Description = cmp.Or(profile.Description, inner.Description)
	return inner, nil
}

func trimProfileText(text string) string {
	return strings.TrimPrefix(strings.TrimSpace(text), "\ufeff")
}

func parseLines(text string) Profile {
	var profile Profile
	seen := make(map[string]bool)
	for line := range strings.SplitSeq(text, "\n") {
		line = strings.TrimSpace(line)
		if comment, ok := strings.CutPrefix(line, "#"); ok {
			key, value, _ := strings.Cut(comment, ":")
			switch strings.ToLower(strings.TrimSpace(key)) {
			case "profile-title":
				profile.Name = cmp.Or(profile.Name, providerText(value))
			case "announce":
				profile.Description = cmp.Or(profile.Description, providerText(value))
			}
			continue
		}
		server, ok := parseVLESS(line)
		if !ok || seen[server.ID] {
			continue
		}
		seen[server.ID] = true
		profile.Servers = append(profile.Servers, server)
	}
	return profile
}

func providerText(value string) string {
	value = strings.TrimSpace(value)
	if encoded, ok := strings.CutPrefix(value, "base64:"); ok {
		decoded, valid := decodeBase64(encoded)
		if !valid {
			return ""
		}
		value = strings.TrimSpace(string(decoded))
	}
	if !utf8.ValidString(value) {
		return ""
	}
	return value
}

func decodeBase64(encoded string) ([]byte, bool) {
	for _, encoding := range []*base64.Encoding{
		base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding,
	} {
		if decoded, err := encoding.DecodeString(encoded); err == nil {
			return decoded, true
		}
	}
	return nil, false
}
