// Command multi-site-playbook serves the embedded Playbook page on this
// computer only and opens it in the default browser.
package main

import (
	"bufio"
	_ "embed"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"time"
)

//go:embed index.html
var page []byte

const (
	appHeader = "X-Playbook-App"
	appID     = "multi-site-playbook"

	// Browsers scope saved drafts to the origin, port included, so the port
	// must stay the same between launches.
	defaultPort = 47321
)

func newHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		h := w.Header()
		h.Set(appHeader, appID)
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Cache-Control", "no-cache")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		_, _ = w.Write(page)
	})
	return mux
}

func alreadyRunning(url string) bool {
	client := http.Client{Timeout: 2 * time.Second}
	resp, err := client.Get(url)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.Header.Get(appHeader) == appID
}

func openBrowser(url string) error {
	switch runtime.GOOS {
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	case "darwin":
		return exec.Command("open", url).Start()
	default:
		return exec.Command("xdg-open", url).Start()
	}
}

func run(port int, launch bool) error {
	if port < 1 || port > 65535 {
		return fmt.Errorf("port %d is out of range (1-65535)", port)
	}
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	url := "http://" + addr + "/"

	show := func() {
		if !launch {
			return
		}
		if err := openBrowser(url); err != nil {
			fmt.Println("Could not open a browser automatically. Open the address above yourself.")
		}
	}

	listener, err := net.Listen("tcp", addr)
	if err != nil {
		if alreadyRunning(url) {
			fmt.Println("The Playbook is already running at", url)
			show()
			return nil
		}
		return fmt.Errorf("cannot use port %d (%w). Close the program using it, or start with -port and another number; drafts saved in the browser stay with the original port", port, err)
	}

	fmt.Println("Multi-Site Opportunity Playbook V7.2 is running at", url)
	fmt.Println("Keep this window open while you work. Close it, or press Ctrl+C, to quit.")
	show()

	server := &http.Server{Handler: newHandler(), ReadHeaderTimeout: 5 * time.Second}
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func main() {
	port := flag.Int("port", defaultPort, "local port to serve on")
	noBrowser := flag.Bool("no-browser", false, "do not open a browser")
	flag.Parse()

	if err := run(*port, !*noBrowser); err != nil {
		fmt.Fprintln(os.Stderr, "Error:", err)
		// A double-clicked console window closes on exit, hiding the message.
		fmt.Fprintln(os.Stderr, "Press Enter to close.")
		_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
		os.Exit(1)
	}
}
