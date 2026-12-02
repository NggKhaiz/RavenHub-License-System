// FOXFORGE example — license check (Go, stdlib only).
//
//	go run license-check.go --server=http://127.0.0.1:5000 \
//	    --slug=my-app --key=FOX-... --hwid=abab...(64 hex)
//
// Exit0 = licensed ·1 = not licensed ·2 = usage/server error.
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"time"
)

var hwidRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

func main() {
	server := flag.String("server", "", "foxforge base URL")
	slug := flag.String("slug", "", "app slug")
	key := flag.String("key", "", "license key (FOX-...)")
	hwid := flag.String("hwid", "", "64 hex chars (default: stable dummy)")
	help := flag.Bool("help", false, "show usage")
	flag.Parse()

	if *help {
		fmt.Println("usage: go run license-check.go --server=<url> --slug=<app> --key=<FOX-...> [--hwid=<64hex>]")
		fmt.Println("  validates a FOXFORGE license key against a running server")
		return
	}
	if *server == "" || *slug == "" || *key == "" {
		fmt.Fprintln(os.Stderr, "missing --server/--slug/--key (see --help)")
		os.Exit(2)
	}
	if *hwid == "" {
		*hwid = "abababababababababababababababababababababababababababababababab"
	}
	if !hwidRe.MatchString(*hwid) {
		fmt.Fprintln(os.Stderr, "hwid must be64 hex chars")
		os.Exit(2)
	}

	payload, _ := json.Marshal(map[string]string{"slug": *slug, "key": *key, "hwid": *hwid})
	res, err := http.Post((*server)+"/api/v1/validate", "application/json", bytes.NewReader(payload))
	if err != nil {
		fmt.Fprintf(os.Stderr, "cannot reach server: %v\n", err)
		os.Exit(2)
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusBadRequest {
		// fail-closed precheck: bad/expired/revoked key → not licensed
		var e struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(res.Body).Decode(&e)
		reason := e.Error
		if reason == "" {
			reason = "invalid key"
		}
		fmt.Printf("NOT LICENSED — %s\n", reason)
		os.Exit(1)
	}
	if res.StatusCode != http.StatusOK {
		fmt.Fprintf(os.Stderr, "server error: HTTP %d\n", res.StatusCode)
		os.Exit(2)
	}
	var data struct {
		Valid     bool   `json:"valid"`
		Reason    string `json:"reason"`
		ExpiresAt int64  `json:"expires_at"`
	}
	if err := json.NewDecoder(res.Body).Decode(&data); err != nil {
		fmt.Fprintf(os.Stderr, "bad response: %v\n", err)
		os.Exit(2)
	}
	if data.Valid {
		exp := "never"
		if data.ExpiresAt > 0 {
			exp = time.UnixMilli(data.ExpiresAt).UTC().Format(time.RFC3339)
		}
		fmt.Printf("VALID — expires: %s\n", exp)
		os.Exit(0)
	}
	reason := data.Reason
	if reason == "" {
		reason = "invalid"
	}
	fmt.Printf("NOT LICENSED — %s\n", reason)
	os.Exit(1)
}
