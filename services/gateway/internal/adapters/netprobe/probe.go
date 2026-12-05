// Package netprobe probes DVR/NVR RTSP endpoints for the recorder test and
// discovery endpoints (contract v1.1 R7): TCP connect, RTSP OPTIONS and, when
// credentials are given, DESCRIBE with Basic or Digest authentication.
// Credentials are used only for the probe and never logged.
package netprobe

import (
	"bufio"
	"context"
	"crypto/md5" //nolint:gosec // RTSP Digest auth (RFC 2617) mandates MD5
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net"
	"net/textproto"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/ports"
)

// Prober implements ports.RecorderProber.
type Prober struct {
	Timeout time.Duration
	Dial    func(ctx context.Context, network, addr string) (net.Conn, error)
}

// New returns a prober with a 3 s per-step timeout.
func New() *Prober { return &Prober{Timeout: 3 * time.Second} }

var vendorHints = []struct{ needle, vendor string }{
	{"hikvision", "hikvision"}, {"dahua", "dahua"}, {"xmeye", "xmeye"}, {"h264dvr", "xmeye"}, {"cp plus", "cpplus"}, {"cpplus", "cpplus"},
	{"uniview", "uniview"}, {"prama", "prama"}, {"onvif", "onvif"}, {"gstreamer", "generic"}, {"live555", "generic"},
}

type rtspResp struct {
	status int
	header textproto.MIMEHeader
	body   []byte
}

// Probe implements ports.RecorderProber.
func (p *Prober) Probe(ctx context.Context, host string, port int, path, username, password string) ports.ProbeResult {
	res := ports.ProbeResult{Host: host, Port: port}
	to := p.Timeout
	if to <= 0 {
		to = 3 * time.Second
	}
	dial := p.Dial
	if dial == nil {
		d := &net.Dialer{Timeout: to}
		dial = d.DialContext
	}
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	start := time.Now()
	dctx, cancel := context.WithTimeout(ctx, to)
	defer cancel()
	conn, err := dial(dctx, "tcp", addr)
	if err != nil {
		res.Error = "connect failed"
		if ne, ok := err.(net.Error); ok && ne.Timeout() {
			res.Error = "connect timeout"
		}
		return res
	}
	defer func() { _ = conn.Close() }()
	res.Reachable, res.LatencyMS = true, time.Since(start).Milliseconds()
	if path == "" {
		path = "/"
	}
	uri := "rtsp://" + addr + path
	rd := bufio.NewReader(conn)
	cseq := 0
	do := func(method, auth string) (*rtspResp, error) {
		cseq++
		_ = conn.SetDeadline(time.Now().Add(to))
		var b strings.Builder
		fmt.Fprintf(&b, "%s %s RTSP/1.0\r\nCSeq: %d\r\nUser-Agent: WatchMAN-probe/1.0\r\n", method, uri, cseq)
		if method == "DESCRIBE" {
			b.WriteString("Accept: application/sdp\r\n")
		}
		if auth != "" {
			b.WriteString("Authorization: " + auth + "\r\n")
		}
		b.WriteString("\r\n")
		if _, err := conn.Write([]byte(b.String())); err != nil {
			return nil, err
		}
		tp := textproto.NewReader(rd)
		line, err := tp.ReadLine()
		if err != nil {
			return nil, err
		}
		f := strings.Fields(line)
		if len(f) < 2 || !strings.HasPrefix(f[0], "RTSP/") {
			return nil, fmt.Errorf("not an RTSP server")
		}
		st, err := strconv.Atoi(f[1])
		if err != nil {
			return nil, fmt.Errorf("bad RTSP status")
		}
		h, err := tp.ReadMIMEHeader()
		if err != nil && len(h) == 0 {
			return nil, err
		}
		var body []byte
		if n, _ := strconv.Atoi(h.Get("Content-Length")); n > 0 && n < 1<<16 {
			body = make([]byte, n)
			m, _ := ioReadFull(rd, body)
			body = body[:m]
		}
		return &rtspResp{status: st, header: h, body: body}, nil
	}
	r, err := do("OPTIONS", "")
	if err != nil {
		res.Error = "no RTSP response"
		return res
	}
	res.RTSPStatus, res.Server = r.status, truncate(r.header.Get("Server"), 120)
	low := strings.ToLower(res.Server)
	for _, v := range vendorHints {
		if strings.Contains(low, v.needle) {
			res.VendorHint = v.vendor
			break
		}
	}
	if username == "" {
		return res
	}
	r, err = do("DESCRIBE", "")
	if err != nil {
		res.Error = "DESCRIBE failed"
		return res
	}
	if r.status == 401 {
		chal := r.header.Get("WWW-Authenticate")
		auth := ""
		switch {
		case strings.HasPrefix(strings.ToLower(chal), "digest"):
			res.AuthScheme = "digest"
			auth = digest(chal, username, password, "DESCRIBE", uri)
		default:
			res.AuthScheme = "basic"
			auth = "Basic " + base64.StdEncoding.EncodeToString([]byte(username+":"+password))
		}
		if r, err = do("DESCRIBE", auth); err != nil {
			res.Error = "DESCRIBE failed"
			return res
		}
	}
	ok := r.status >= 200 && r.status < 300
	res.AuthOK, res.RTSPStatus = &ok, r.status
	if ok {
		res.Codec = sdpCodec(string(r.body))
	}
	if !ok && r.status == 401 {
		res.Error = "authentication failed"
	}
	return res
}

func ioReadFull(r *bufio.Reader, b []byte) (int, error) {
	n := 0
	for n < len(b) {
		m, err := r.Read(b[n:])
		n += m
		if err != nil {
			return n, err
		}
	}
	return n, nil
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func md5hex(s string) string {
	h := md5.Sum([]byte(s)) //nolint:gosec // RFC 2617
	return hex.EncodeToString(h[:])
}

// digest builds an RFC 2617 Digest Authorization header (qop=auth when offered).
func digest(chal, user, pass, method, uri string) string {
	params := map[string]string{}
	for _, part := range splitParams(strings.TrimSpace(chal[len("Digest"):])) {
		if k, v, ok := strings.Cut(part, "="); ok {
			params[strings.ToLower(strings.TrimSpace(k))] = strings.Trim(strings.TrimSpace(v), `"`)
		}
	}
	realm, nonce := params["realm"], params["nonce"]
	ha1 := md5hex(user + ":" + realm + ":" + pass)
	ha2 := md5hex(method + ":" + uri)
	if strings.Contains(params["qop"], "auth") {
		b := make([]byte, 8)
		_, _ = rand.Read(b)
		cnonce, nc := hex.EncodeToString(b), "00000001"
		resp := md5hex(ha1 + ":" + nonce + ":" + nc + ":" + cnonce + ":auth:" + ha2)
		return fmt.Sprintf(`Digest username="%s", realm="%s", nonce="%s", uri="%s", qop=auth, nc=%s, cnonce="%s", response="%s"`, user, realm, nonce, uri, nc, cnonce, resp)
	}
	resp := md5hex(ha1 + ":" + nonce + ":" + ha2)
	return fmt.Sprintf(`Digest username="%s", realm="%s", nonce="%s", uri="%s", response="%s"`, user, realm, nonce, uri, resp)
}

func splitParams(s string) []string {
	var out []string
	var cur strings.Builder
	inQ := false
	for _, r := range s {
		switch {
		case r == '"':
			inQ = !inQ
			cur.WriteRune(r)
		case r == ',' && !inQ:
			out = append(out, cur.String())
			cur.Reset()
		default:
			cur.WriteRune(r)
		}
	}
	if cur.Len() > 0 {
		out = append(out, cur.String())
	}
	return out
}

// sdpCodec extracts the first video codec name from an SDP body (a=rtpmap).
func sdpCodec(sdp string) string {
	inVideo := false
	for _, line := range strings.Split(sdp, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "m=") {
			inVideo = strings.HasPrefix(line, "m=video")
		}
		if inVideo && strings.HasPrefix(line, "a=rtpmap:") {
			if f := strings.Fields(line); len(f) == 2 {
				if name, _, ok := strings.Cut(f[1], "/"); ok {
					return strings.ToUpper(name)
				}
			}
		}
	}
	return ""
}
