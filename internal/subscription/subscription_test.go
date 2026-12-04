package subscription

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const (
	fixtureUUID = "12345678-9abc-4def-9123-456789abcdef"
	tlsLink     = "vless://" + fixtureUUID + "@edge.example:443?security=tls"
)

func TestParsePlainAndBase64Subscriptions(t *testing.T) {
	first := tlsLink + "#%D0%9F%D0%B0%D1%80%D0%B8%D0%B6"
	duplicate := "vless://123456789abc4def9123456789abcdef@EDGE.EXAMPLE:443?type=raw&security=tls#Rename"
	second := "vless://" + fixtureUUID + "@[2001:db8::1]:8443?security=tls"
	body := "#profile-title: Fixture\r\n" + first + "\r\nvmess://ignored\n" + duplicate + "\n" + second
	for name, content := range map[string]string{
		"plain":       "\ufeff" + body,
		"base64":      base64.StdEncoding.EncodeToString([]byte(body)),
		"base64-url":  base64.RawURLEncoding.EncodeToString([]byte(body)),
		"base64-wrap": wrap(base64.RawStdEncoding.EncodeToString([]byte(body)), 76),
	} {
		t.Run(name, func(t *testing.T) {
			servers, err := Parse([]byte(content))
			if err != nil {
				t.Fatal(err)
			}
			if len(servers) != 2 || servers[0].Name != "Париж" || servers[1].Host != "2001:db8::1" ||
				servers[1].Name != "2001:db8::1" || servers[1].Port != 8443 || servers[0].ID == servers[1].ID {
				t.Fatalf("unexpected server list: %+v", servers)
			}
			renamed, err := Parse([]byte(duplicate))
			if err != nil || len(renamed) != 1 || renamed[0].ID != servers[0].ID {
				t.Fatalf("renaming a server changed its ID: %v", err)
			}
			rendererJSON, err := json.Marshal(servers)
			if err != nil || strings.Contains(string(rendererJSON), fixtureUUID) || strings.Contains(string(rendererJSON), "streamSettings") {
				t.Fatalf("server credentials escaped into renderer JSON: %v", err)
			}
		})
	}
}

func TestParseVLESSOutbounds(t *testing.T) {
	publicKey := base64.RawURLEncoding.EncodeToString([]byte("abcdefghijklmnopqrstuvwxyzABCDEF"))
	for _, test := range []struct {
		name        string
		query       string
		configParts []string
	}{
		{
			name:  "Reality and Vision",
			query: "?type=tcp&security=reality&flow=xtls-rprx-vision&sni=front.example&pbk=" + publicKey + "&sid=12ab&spx=%2Flanding&fp=firefox",
			configParts: []string{`"network":"raw"`, `"flow":"xtls-rprx-vision"`, `"password":"` + publicKey + `"`,
				`"serverName":"front.example"`, `"shortId":"12ab"`, `"spiderX":"/landing"`},
		},
		{
			name:        "TLS and WebSocket",
			query:       "?type=ws&security=tls&path=%2Frelay&host=front.example&alpn=http%2F1.1&ed=2048",
			configParts: []string{`"network":"ws"`, `"alpn":["http/1.1"]`, `"wsSettings":{"host":"front.example","path":"/relay?ed=2048"}`},
		},
		{
			name:        "TLS and gRPC",
			query:       "?type=grpc&security=tls&serviceName=relay&authority=front.example&mode=multi",
			configParts: []string{`"network":"grpc"`, `"grpcSettings":{"authority":"front.example","multiMode":true,"serviceName":"relay"}`},
		},
		{
			name:        "TLS and XHTTP",
			query:       "?type=xhttp&security=tls&path=%2Frelay&mode=stream-up",
			configParts: []string{`"network":"xhttp"`, `"xhttpSettings":{"host":"","mode":"stream-up","path":"/relay"}`},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			servers, err := Parse([]byte("vless://" + fixtureUUID + "@edge.example:443" + test.query))
			if err != nil || len(servers) != 1 {
				t.Fatalf("profile not imported: %v", err)
			}
			outbound := string(servers[0].Outbound)
			configParts := append(test.configParts, `"protocol":"vless"`, `"tag":"vpn"`, `"encryption":"none"`)
			for _, fragment := range configParts {
				if !strings.Contains(outbound, fragment) {
					t.Errorf("missing %s from %s", fragment, outbound)
				}
			}
		})
	}
}

func TestParseUnsupportedSubscription(t *testing.T) {
	for _, content := range []string{
		"happ://crypto/example",
		"trojan://ignored",
		"vless://" + fixtureUUID + "@edge.example:443",
		tlsLink + "&type=quic",
		tlsLink + "&allowInsecure=1",
		tlsLink + "&type=xhttp&extra=%7B%22downloadSettings%22%3A%7B%7D%7D",
		strings.Replace(tlsLink, ":443", ":0", 1),
		strings.Replace(tlsLink, "security=tls", "security=reality&pbk=invalid", 1),
	} {
		if servers, err := Parse([]byte(content)); err == nil || len(servers) != 0 {
			t.Errorf("expected unsupported profile to be skipped: %q", content)
		}
	}
}

func TestFetchSubscription(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/redirect", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/list", http.StatusFound)
	})
	mux.HandleFunc("/list", func(w http.ResponseWriter, r *http.Request) {
		if r.Referer() != "" {
			t.Error("redirect forwarded the subscription URL in the Referer header")
		}
		fmt.Fprintln(w, tlsLink)
	})
	mux.HandleFunc("/downgrade", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://example.test/secret", http.StatusFound)
	})
	mux.HandleFunc("/expired", func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "expired secret token", http.StatusForbidden)
	})
	mux.HandleFunc("/oversize", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintln(w, strings.Repeat("x", maxResponseBytes)+tlsLink)
	})
	server := httptest.NewTLSServer(mux)
	defer server.Close()
	transport := server.Client().Transport

	servers, err := fetch(context.Background(), server.URL+"/redirect?token=secret", transport)
	if err != nil || len(servers) != 1 || servers[0].Host != "edge.example" {
		t.Fatalf("valid subscription failed: %v", err)
	}
	for _, path := range []string{"/expired", "/oversize", "/downgrade"} {
		servers, err := fetch(context.Background(), server.URL+path+"?token=secret", transport)
		if err == nil || len(servers) != 0 || strings.Contains(err.Error(), "secret") {
			t.Errorf("expected safe download error for %s, got %v", path, err)
		}
	}
}

func wrap(text string, width int) string {
	var wrapped strings.Builder
	for len(text) > width {
		wrapped.WriteString(text[:width])
		wrapped.WriteString("\r\n")
		text = text[width:]
	}
	return wrapped.String() + text
}
