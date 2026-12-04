package netprobe

import (
	"bufio"
	"context"
	"net"
	"net/textproto"
	"strconv"
	"strings"
	"testing"
	"time"
)

// fakeRTSP answers OPTIONS and requires Digest auth for DESCRIBE.
func fakeRTSP(t *testing.T, server string) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer func() { _ = c.Close() }()
				tp := textproto.NewReader(bufio.NewReader(c))
				for {
					line, err := tp.ReadLine()
					if err != nil {
						return
					}
					h, _ := tp.ReadMIMEHeader()
					cseq := h.Get("Cseq")
					switch {
					case strings.HasPrefix(line, "OPTIONS"):
						_, _ = c.Write([]byte("RTSP/1.0 200 OK\r\nCSeq: " + cseq + "\r\nServer: " + server + "\r\nPublic: OPTIONS, DESCRIBE\r\n\r\n"))
					case strings.HasPrefix(line, "DESCRIBE") && h.Get("Authorization") == "":
						_, _ = c.Write([]byte("RTSP/1.0 401 Unauthorized\r\nCSeq: " + cseq + "\r\nWWW-Authenticate: Digest realm=\"IP Camera\", nonce=\"abc123\"\r\n\r\n"))
					case strings.HasPrefix(line, "DESCRIBE"):
						a := h.Get("Authorization")
						want := digest(`Digest realm="IP Camera", nonce="abc123"`, "admin", "right", "DESCRIBE", strings.Fields(line)[1])
						if a != want {
							_, _ = c.Write([]byte("RTSP/1.0 401 Unauthorized\r\nCSeq: " + cseq + "\r\n\r\n"))
							continue
						}
						sdp := "v=0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H265/90000\r\n"
						_, _ = c.Write([]byte("RTSP/1.0 200 OK\r\nCSeq: " + cseq + "\r\nContent-Type: application/sdp\r\nContent-Length: " + strconv.Itoa(len(sdp)) + "\r\n\r\n" + sdp))
					}
				}
			}(c)
		}
	}()
	return ln.Addr().String()
}

func TestProbeRTSPDigestAndVendor(t *testing.T) {
	addr := fakeRTSP(t, "Hikvision-Webs RTSP")
	host, port, _ := net.SplitHostPort(addr)
	p := &Prober{Timeout: 2 * time.Second}
	pi, _ := strconv.Atoi(port)
	r := p.Probe(context.Background(), host, pi, "/Streaming/Channels/101", "", "")
	if !r.Reachable || r.RTSPStatus != 200 || r.VendorHint != "hikvision" {
		t.Fatalf("options: %+v", r)
	}
	r = p.Probe(context.Background(), host, pi, "/Streaming/Channels/101", "admin", "right")
	if r.AuthOK == nil || !*r.AuthOK || r.AuthScheme != "digest" || r.Codec != "H265" {
		t.Fatalf("digest ok: %+v", r)
	}
	r = p.Probe(context.Background(), host, pi, "/", "admin", "wrong")
	if r.AuthOK == nil || *r.AuthOK || r.Error != "authentication failed" {
		t.Fatalf("digest wrong: %+v", r)
	}
}

func TestProbeUnreachable(t *testing.T) {
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().(*net.TCPAddr)
	_ = ln.Close()
	r := (&Prober{Timeout: time.Second}).Probe(context.Background(), "127.0.0.1", addr.Port, "/", "", "")
	if r.Reachable || r.Error == "" {
		t.Fatalf("%+v", r)
	}
}
