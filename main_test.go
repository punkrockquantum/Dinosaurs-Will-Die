package main

import (
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
)

const publishedSHA256 = "fad417fcdeeae9788e367d8c0e9f8cfa37ab88f5140039810ce1d135b2c708ea"

func TestEmbeddedPageMatchesPublishedHash(t *testing.T) {
	sum := sha256.Sum256(page)
	if got := hex.EncodeToString(sum[:]); got != publishedSHA256 {
		t.Fatalf("index.html SHA256 = %s, want %s", got, publishedSHA256)
	}
}

func TestHandler(t *testing.T) {
	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/", http.StatusOK},
		{http.MethodPost, "/", http.StatusMethodNotAllowed},
		{http.MethodGet, "/main.go", http.StatusNotFound},
	} {
		rec := httptest.NewRecorder()
		newHandler().ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		if rec.Code != tc.want {
			t.Errorf("%s %s = %d, want %d", tc.method, tc.path, rec.Code, tc.want)
		}
		if tc.want == http.StatusOK && rec.Body.String() != string(page) {
			t.Error("served page differs from the embedded page")
		}
	}
}

func TestAlreadyRunning(t *testing.T) {
	ours := httptest.NewServer(newHandler())
	defer ours.Close()
	if !alreadyRunning(ours.URL + "/") {
		t.Error("did not recognise a running Playbook")
	}
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	if alreadyRunning(other.URL + "/") {
		t.Error("mistook another server for the Playbook")
	}
}

func TestRunReportsPortInUse(t *testing.T) {
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	if err := run(other.Listener.Addr().(*net.TCPAddr).Port, false); err == nil {
		t.Error("expected an error when another program holds the port")
	}
}
