package subscription

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

type vlessOutbound struct {
	Tag      string         `json:"tag"`
	Protocol string         `json:"protocol"`
	Settings vlessSettings  `json:"settings"`
	Stream   map[string]any `json:"streamSettings"`
}

type vlessSettings struct {
	Address    string `json:"address"`
	Port       uint16 `json:"port"`
	ID         string `json:"id"`
	Encryption string `json:"encryption"`
	Flow       string `json:"flow,omitempty"`
}

func parseVLESS(line string) (Server, bool) {
	if len(line) > maxURLBytes || !strings.HasPrefix(strings.ToLower(line), "vless://") {
		return Server{}, false
	}
	location, err := url.Parse(line)
	if err != nil || location.User == nil || (location.Path != "" && location.Path != "/") {
		return Server{}, false
	}

	hostname := strings.ToLower(location.Hostname())
	port, err := strconv.ParseUint(location.Port(), 10, 16)
	if err != nil || port == 0 || !validHost(hostname) {
		return Server{}, false
	}
	id, ok := vlessID(location.User)
	if !ok {
		return Server{}, false
	}
	params, err := url.ParseQuery(location.RawQuery)
	if err != nil {
		return Server{}, false
	}
	for _, values := range params {
		if len(values) != 1 || strings.ContainsFunc(values[0], unicode.IsControl) {
			return Server{}, false
		}
	}
	headerType := params.Get("headerType")
	if params.Get("fm") != "" || (headerType != "" && headerType != "none") {
		return Server{}, false
	}

	encryption := valueOr(params.Get("encryption"), "none")
	if encryption != "none" {
		return Server{}, false
	}
	stream, ok := parseStream(params, hostname)
	if !ok {
		return Server{}, false
	}
	flow := params.Get("flow")
	switch flow {
	case "":
	case "xtls-rprx-vision", "xtls-rprx-vision-udp443":
		if stream["network"] != "raw" || stream["security"] == "none" {
			return Server{}, false
		}
	default:
		return Server{}, false
	}

	outbound, err := json.Marshal(vlessOutbound{
		Tag: "vpn", Protocol: "vless", Stream: stream,
		Settings: vlessSettings{Address: hostname, Port: uint16(port), ID: id, Encryption: encryption, Flow: flow},
	})
	if err != nil {
		return Server{}, false
	}

	hash := sha256.Sum256(outbound)
	return Server{
		ID: hex.EncodeToString(hash[:]), Name: serverName(location.Fragment, hostname),
		Host: hostname, Port: uint16(port), Protocol: "vless", Outbound: outbound,
	}, true
}

func parseStream(params url.Values, hostname string) (map[string]any, bool) {
	security := valueOr(params.Get("security"), "none")
	stream := map[string]any{"security": security}
	path := valueOr(params.Get("path"), "/")
	host := params.Get("host")
	switch params.Get("type") {
	case "", "tcp", "raw":
		stream["network"] = "raw"
	case "ws", "websocket":
		if security == "reality" {
			return nil, false
		}
		if earlyData := params.Get("ed"); earlyData != "" {
			parsedPath, err := url.Parse(path)
			if err != nil {
				return nil, false
			}
			query := parsedPath.Query()
			query.Set("ed", earlyData)
			parsedPath.RawQuery = query.Encode()
			path = parsedPath.String()
		}
		ws := map[string]any{"host": host, "path": path}
		stream["network"], stream["wsSettings"] = "ws", ws
	case "grpc":
		mode := params.Get("mode")
		if mode != "" && mode != "gun" && mode != "multi" {
			return nil, false
		}
		grpc := map[string]any{
			"serviceName": params.Get("serviceName"), "authority": params.Get("authority"),
			"multiMode": mode == "multi",
		}
		stream["network"], stream["grpcSettings"] = "grpc", grpc
	case "xhttp", "splithttp":
		mode := valueOr(params.Get("mode"), "auto")
		switch mode {
		case "auto", "packet-up", "stream-up", "stream-one":
		default:
			return nil, false
		}
		if params.Get("extra") != "" && params.Get("extra") != "{}" {
			return nil, false
		}
		xhttp := map[string]any{"host": host, "path": path, "mode": mode}
		stream["network"], stream["xhttpSettings"] = "xhttp", xhttp
	default:
		return nil, false
	}

	sni := valueOr(params.Get("sni"), hostname)
	fingerprint := valueOr(params.Get("fp"), "chrome")
	switch security {
	case "none":
		if !localHost(hostname) {
			return nil, false
		}
	case "tls":
		insecure := params.Get("allowInsecure")
		if insecure != "" && insecure != "0" && insecure != "false" {
			return nil, false
		}
		tls := map[string]any{"serverName": sni, "fingerprint": fingerprint}
		if alpn := params.Get("alpn"); alpn != "" {
			tls["alpn"] = strings.Split(alpn, ",")
		}
		if pin := params.Get("pcs"); pin != "" {
			tls["pinnedPeerCertSha256"] = pin
		}
		if name := params.Get("vcn"); name != "" {
			tls["verifyPeerCertByName"] = name
		}
		if ech := params.Get("ech"); ech != "" {
			tls["echConfigList"] = ech
		}
		stream["tlsSettings"] = tls
	case "reality":
		reality, ok := parseReality(params, sni, fingerprint)
		if !ok {
			return nil, false
		}
		stream["realitySettings"] = reality
	default:
		return nil, false
	}
	return stream, true
}

func parseReality(params url.Values, sni, fingerprint string) (map[string]string, bool) {
	password := params.Get("pbk")
	key, err := base64.RawURLEncoding.DecodeString(password)
	if err != nil || len(key) != 32 {
		return nil, false
	}
	shortID := strings.ToLower(params.Get("sid"))
	if _, err := hex.DecodeString(shortID); err != nil || len(shortID) > 16 {
		return nil, false
	}
	spiderPath := valueOr(params.Get("spx"), "/")
	if _, err := url.Parse(spiderPath); err != nil || !strings.HasPrefix(spiderPath, "/") {
		return nil, false
	}
	reality := map[string]string{
		"serverName": sni, "fingerprint": fingerprint,
		"password": password, "shortId": shortID, "spiderX": spiderPath,
	}
	if verify := params.Get("pqv"); verify != "" {
		publicKey, err := base64.RawURLEncoding.DecodeString(verify)
		if err != nil || len(publicKey) != 1952 {
			return nil, false
		}
		reality["mldsa65Verify"] = verify
	}
	return reality, true
}

func vlessID(user *url.Userinfo) (string, bool) {
	if _, hasPassword := user.Password(); hasPassword {
		return "", false
	}
	id := user.Username()
	if id == "" || !utf8.ValidString(id) || strings.ContainsFunc(id, unicode.IsControl) {
		return "", false
	}
	if len(id) <= 30 {
		return id, true
	}
	if len(id) == 32 {
		id = id[:8] + "-" + id[8:12] + "-" + id[12:16] + "-" + id[16:20] + "-" + id[20:]
	}
	if len(id) != 36 || id[8] != '-' || id[13] != '-' || id[18] != '-' || id[23] != '-' {
		return "", false
	}
	decoded, err := hex.DecodeString(strings.ReplaceAll(id, "-", ""))
	return strings.ToLower(id), err == nil && len(decoded) == 16
}

func validHost(host string) bool {
	if ip := net.ParseIP(host); ip != nil {
		return !ip.IsUnspecified() && !ip.IsMulticast() && !ip.Equal(net.IPv4bcast)
	}
	host = strings.TrimSuffix(host, ".")
	if len(host) > 253 {
		return false
	}
	for _, label := range strings.Split(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, character := range label {
			if (character < 'a' || character > 'z') && (character < '0' || character > '9') && character != '-' {
				return false
			}
		}
	}
	return true
}

func localHost(host string) bool {
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
	}
	return strings.TrimSuffix(host, ".") == "localhost"
}

func serverName(fragment, hostname string) string {
	var name strings.Builder
	count := 0
	for _, character := range strings.TrimSpace(fragment) {
		if unicode.IsControl(character) || unicode.Is(unicode.Bidi_Control, character) {
			continue
		}
		name.WriteRune(character)
		count++
		if count == 100 {
			break
		}
	}
	return valueOr(strings.TrimSpace(name.String()), hostname)
}

func valueOr(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}
