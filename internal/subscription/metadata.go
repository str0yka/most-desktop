package subscription

import (
	"cmp"
	"math"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"
)

const maxExpirySeconds = 8_640_000_000_000 // JavaScript Date's upper bound in Unix seconds.

type Metadata struct {
	UpdateIntervalHours *uint64 `json:"updateIntervalHours,omitempty,string"`
	UsedBytes           *uint64 `json:"usedBytes,omitempty,string"`
	TotalBytes          *uint64 `json:"totalBytes,omitempty,string"`
	ExpiresAt           *uint64 `json:"expiresAt,omitempty,string"`
	WebsiteURL          string  `json:"websiteURL,omitempty"`
	SupportURL          string  `json:"supportURL,omitempty"`
}

type providerMetadata struct {
	name        string
	description string
	interval    providerNumber
	upload      providerNumber
	download    providerNumber
	total       providerNumber
	expiry      providerNumber
	websiteURL  string
	supportURL  string
}

func (metadata *providerMetadata) read(key, value string) {
	switch strings.ToLower(strings.TrimSpace(key)) {
	case "profile-title":
		metadata.name = cmp.Or(metadata.name, strings.TrimSpace(providerText(value)))
	case "announce":
		metadata.description = cmp.Or(metadata.description, providerText(value))
	case "profile-update-interval":
		metadata.interval.read(value, math.MaxUint64)
	case "subscription-userinfo":
		for pair := range strings.SplitSeq(value, ";") {
			key, value, _ := strings.Cut(pair, "=")
			switch strings.ToLower(strings.TrimSpace(key)) {
			case "upload":
				metadata.upload.read(value, math.MaxUint64)
			case "download":
				metadata.download.read(value, math.MaxUint64)
			case "total":
				metadata.total.read(value, math.MaxUint64)
			case "expire":
				metadata.expiry.read(value, maxExpirySeconds)
			}
		}
	case "profile-web-page-url":
		metadata.websiteURL = cmp.Or(metadata.websiteURL, providerURL(value))
	case "support-url":
		metadata.supportURL = cmp.Or(metadata.supportURL, providerURL(value))
	}
}

func (metadata providerMetadata) finish() Metadata {
	result := Metadata{
		UpdateIntervalHours: metadata.interval.known(),
		TotalBytes:          metadata.total.known(),
		ExpiresAt:           metadata.expiry.known(),
		WebsiteURL:          metadata.websiteURL,
		SupportURL:          metadata.supportURL,
	}
	if metadata.upload.status == numberValid && metadata.download.status == numberValid &&
		metadata.upload.value <= math.MaxUint64-metadata.download.value {
		used := metadata.upload.value + metadata.download.value
		result.UsedBytes = &used
	}
	return result
}

type providerNumberStatus uint8

const (
	numberMissing providerNumberStatus = iota
	numberInvalid
	numberValid
)

type providerNumber struct {
	value  uint64
	status providerNumberStatus
}

func (number *providerNumber) read(raw string, max uint64) {
	if number.status == numberValid {
		return
	}
	value, err := strconv.ParseUint(strings.TrimSpace(raw), 10, 64)
	if err != nil || value > max {
		number.status = numberInvalid
		return
	}
	number.value, number.status = value, numberValid
}

func (number providerNumber) known() *uint64 {
	if number.status != numberValid {
		return nil
	}
	return &number.value
}

func providerURL(value string) string {
	address, err := url.Parse(strings.TrimSpace(value))
	if err != nil || address.Hostname() == "" || address.User != nil ||
		(address.Scheme != "https" && address.Scheme != "http") {
		return ""
	}
	if port := address.Port(); port != "" {
		if _, err := strconv.ParseUint(port, 10, 16); err != nil {
			return ""
		}
	}
	return address.String()
}

func providerText(value string) string {
	value = strings.TrimSpace(value)
	if encoded, ok := strings.CutPrefix(value, "base64:"); ok {
		decoded, valid := decodeBase64(encoded)
		if !valid {
			return ""
		}
		value = string(decoded)
	}
	if !utf8.ValidString(value) {
		return ""
	}
	return value
}
