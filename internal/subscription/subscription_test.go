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

type unexpectedTransport struct{ t *testing.T }

func (transport unexpectedTransport) RoundTrip(*http.Request) (*http.Response, error) {
	transport.t.Error("invalid provider address reached HTTP")
	return nil, fmt.Errorf("unexpected request")
}

func TestInvalidProviderAddressesStopBeforeHTTP(t *testing.T) {
	for _, address := range []string{"https:///example.org", "https://example.org/%zz"} {
		if _, err := fetch(t.Context(), address, unexpectedTransport{t}); err == nil || err.Error() != "Paste a standard HTTPS subscription link." {
			t.Errorf("unexpected validation result: %v", err)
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

	profile, err := fetch(context.Background(), server.URL+"/redirect?token=secret", transport)
	if err != nil || len(profile.Servers) != 1 || profile.Servers[0].Host != "edge.example" {
		t.Fatalf("valid subscription failed: %v", err)
	}
	for _, path := range []string{"/expired", "/oversize", "/downgrade"} {
		profile, err := fetch(context.Background(), server.URL+path+"?token=secret", transport)
		if err == nil || len(profile.Servers) != 0 || strings.Contains(err.Error(), "secret") {
			t.Errorf("expected safe download error for %s, got %v", path, err)
		}
	}
}

func TestFetchSubscriptionProviderMetadata(t *testing.T) {
	for _, test := range []struct {
		name        string
		titleHeader string
		textHeader  string
		body        string
		wantName    string
		wantText    string
	}{
		{
			name:        "headers override body values",
			titleHeader: "Provider name",
			textHeader:  "base64:0J/RgNC40LLQtdGC",
			body:        "#profile-title: Body name\n#announce: Body notice\n" + tlsLink,
			wantName:    "Provider name",
			wantText:    "Привет",
		},
		{
			name:        "plain body with a malformed header",
			titleHeader: "base64:!",
			body:        "\ufeff#profile-title: Body name\r\n#announce: Notice: hello\r\n" + tlsLink,
			wantName:    "Body name",
			wantText:    "Notice: hello",
		},
		{
			name: "metadata inside and alongside an encoded list",
			body: "#profile-title: Outer name\n" + base64.RawStdEncoding.EncodeToString([]byte(
				"#profile-title: Inner name\n#announce: Inner notice\n"+tlsLink)),
			wantName: "Outer name",
			wantText: "Inner notice",
		},
		{
			name:     "invalid metadata falls back to the source hostname",
			body:     "#profile-title: base64:/w==\n#announce: base64:!\n" + tlsLink,
			wantName: "127.0.0.1",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Profile-Title", test.titleHeader)
				w.Header().Set("Announce", test.textHeader)
				fmt.Fprintln(w, test.body)
			}))
			defer server.Close()
			profile, err := fetch(context.Background(), server.URL+"/feed?token=secret", server.Client().Transport)
			if err != nil || len(profile.Servers) != 1 {
				t.Fatalf("valid subscription failed: %v", err)
			}
			if profile.Name != test.wantName || profile.Description != test.wantText {
				t.Errorf("profile name %q and announcement %q, want %q and %q", profile.Name, profile.Description, test.wantName, test.wantText)
			}
		})
	}
}

func TestFetchSubscriptionResolvesEachMetadataField(t *testing.T) {
	const announcement = "\n\n<notice>\r\nLast line\n"
	for _, test := range []struct {
		name        string
		headers     map[string]string
		outer       string
		inner       string
		want        string
		description string
	}{
		{
			name: "valid headers win over both comment sources",
			headers: map[string]string{
				"Profile-Update-Interval": "1",
				"Subscription-Userinfo":   "upload=0; download=12500000000; total=100000000000; expire=1800000000",
				"Profile-Web-Page-Url":    "https://website.example",
				"Support-Url":             "https://support.example",
				"Announce":                "base64:" + base64.StdEncoding.EncodeToString([]byte(announcement)),
			},
			outer:       "#profile-update-interval: 2\n#announce: Outer notice\n#profile-web-page-url: https://outer.example\n#support-url: https://outer.example\n#subscription-userinfo: upload=1; download=2; total=3; expire=4\n",
			inner:       "#profile-update-interval: 3\n#announce: Inner notice\n",
			want:        `{"updateIntervalHours":"1","usedBytes":"12500000000","totalBytes":"100000000000","expiresAt":"1800000000","websiteURL":"https://website.example","supportURL":"https://support.example"}`,
			description: announcement,
		},
		{
			name: "invalid or absent fields fall back independently",
			headers: map[string]string{
				"Profile-Update-Interval": "-1",
				"Subscription-Userinfo":   "upload=bad; download=12500000000; total=; expire=0",
				"Profile-Web-Page-Url":    "https://example.test:65536",
				"Support-Url":             "file:///local",
				"Announce":                "base64:/w==",
			},
			outer:       "#profile-update-interval: 1.5\n#subscription-userinfo: upload=0; download=2; total=0; expire=9\n#profile-web-page-url: https://outer.example\n#support-url: /relative\n#announce: Plain: text\n",
			inner:       "#profile-update-interval: 3\n#subscription-userinfo: upload=1; total=9\n#profile-web-page-url: https://inner.example\n#support-url: https://t.me/example\n#announce: Inner notice\n",
			want:        `{"updateIntervalHours":"3","usedBytes":"12500000000","totalBytes":"0","expiresAt":"0","websiteURL":"https://outer.example","supportURL":"https://t.me/example"}`,
			description: "Plain: text",
		},
		{
			name: "explicit zeros are known and win over positive values",
			headers: map[string]string{
				"Profile-Update-Interval": "0",
				"Subscription-Userinfo":   "upload=0; download=0; total=0; expire=0",
			},
			outer: "#profile-update-interval: 4\n#subscription-userinfo: upload=10; download=20; total=30; expire=40\n",
			want:  `{"updateIntervalHours":"0","usedBytes":"0","totalBytes":"0","expiresAt":"0"}`,
		},
		{
			name:  "largest possible sum is retained",
			outer: "#subscription-userinfo: upload=18446744073709551614; download=1\n",
			want:  `{"usedBytes":"18446744073709551615"}`,
		},
		{
			name: "unrenderable header expiry falls back without dropping traffic",
			headers: map[string]string{
				"Subscription-Userinfo": "expire=18446744073709551615; total=0; download=12; upload=3",
			},
			outer: "#subscription-userinfo: expire=1800000001\n",
			want:  `{"usedBytes":"15","totalBytes":"0","expiresAt":"1800000001"}`,
		},
		{
			name:  "expiry one second above the limit falls back to the encoded comment",
			outer: "#subscription-userinfo: expire=8640000000001\n",
			inner: "#subscription-userinfo: expire=1800000002\n",
			want:  `{"expiresAt":"1800000002"}`,
		},
		{
			name: "expiry at the limit is kept",
			headers: map[string]string{
				"Subscription-Userinfo": "expire=8640000000000",
			},
			outer: "#subscription-userinfo: expire=1800000003\n",
			want:  `{"expiresAt":"8640000000000"}`,
		},
		{
			name:  "overflowing sum leaves other fields available",
			outer: "#subscription-userinfo: upload=18446744073709551615; download=1; total=100\n",
			want:  `{"totalBytes":"100"}`,
		},
		{
			name:  "out of range numbers and a missing counter stay unknown",
			outer: "#profile-update-interval: 18446744073709551616\n#subscription-userinfo: upload=0; total=0; expire=1.5\n",
			want:  `{"totalBytes":"0"}`,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				for key, value := range test.headers {
					w.Header().Set(key, value)
				}
				fmt.Fprint(w, test.outer, base64.RawStdEncoding.EncodeToString([]byte(test.inner+tlsLink)))
			}))
			defer server.Close()
			profile, err := fetch(t.Context(), server.URL, server.Client().Transport)
			if err != nil {
				t.Fatal(err)
			}
			metadata, err := json.Marshal(profile.Metadata)
			if err != nil {
				t.Fatal(err)
			}
			if string(metadata) != test.want || profile.Description != test.description {
				t.Errorf("metadata %s with announcement %q, want %s with announcement %q",
					metadata, profile.Description, test.want, test.description)
			}
		})
	}
}

func TestProviderNumberDistinguishesMissingInvalidAndZero(t *testing.T) {
	var metadata providerMetadata
	if metadata.interval.status != numberMissing {
		t.Fatal("omitted interval must be missing")
	}
	metadata.read("profile-update-interval", "bad")
	if metadata.interval.status != numberInvalid || metadata.finish().UpdateIntervalHours != nil {
		t.Fatal("invalid interval must remain unknown")
	}
	metadata.read("profile-update-interval", "0")
	if interval := metadata.finish().UpdateIntervalHours; interval == nil || *interval != 0 {
		t.Fatal("a valid zero fallback must be kept")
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
