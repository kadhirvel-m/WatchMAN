// Package ffmpeg transcodes clips to WhatsApp-compatible MP4 (H.264 baseline
// + AAC, faststart) under a byte cap (BL-03).
package ffmpeg

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

// Transcoder shells out to ffmpeg. It implements ports.Transcoder.
type Transcoder struct {
	Path    string        // ffmpeg binary
	Timeout time.Duration // per transcode
	// MaxSeconds trims long clips (WhatsApp plays up to a few minutes; alerts need ~30 s).
	MaxSeconds int
}

// Args builds the ffmpeg arguments for a target bitrate (exported for tests).
func Args(in, out string, maxSeconds, videoKbps int) []string {
	return []string{"-hide_banner", "-loglevel", "error", "-y", "-i", in, "-t", strconv.Itoa(maxSeconds),
		"-c:v", "libx264", "-profile:v", "baseline", "-level", "3.1", "-pix_fmt", "yuv420p", "-preset", "veryfast",
		"-vf", "scale='min(1280,iw)':-2", "-b:v", strconv.Itoa(videoKbps) + "k", "-maxrate", strconv.Itoa(videoKbps) + "k", "-bufsize", strconv.Itoa(2*videoKbps) + "k",
		"-c:a", "aac", "-b:a", "64k", "-ac", "1", "-movflags", "+faststart", out}
}

// Bitrate picks a video bitrate (kbps) so maxSeconds fit in maxBytes with 10% headroom.
func Bitrate(maxBytes int64, maxSeconds int) int {
	if maxSeconds <= 0 {
		maxSeconds = 30
	}
	kbps := int(float64(maxBytes)*8*0.9/float64(maxSeconds)/1000) - 64
	if kbps > 2500 {
		kbps = 2500
	}
	if kbps < 200 {
		kbps = 200
	}
	return kbps
}

// Transcode writes data to a temp dir, runs ffmpeg and returns the MP4.
func (t *Transcoder) Transcode(ctx context.Context, data []byte, _ string, maxBytes int64) ([]byte, string, error) {
	path := t.Path
	if path == "" {
		path = "ffmpeg"
	}
	secs := t.MaxSeconds
	if secs <= 0 {
		secs = 60
	}
	to := t.Timeout
	if to <= 0 {
		to = 60 * time.Second
	}
	dir, err := os.MkdirTemp("", "wm-clip-")
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	in, out := filepath.Join(dir, "in"), filepath.Join(dir, "out.mp4")
	if err := os.WriteFile(in, data, 0o600); err != nil {
		return nil, "", err
	}
	ctx, cancel := context.WithTimeout(ctx, to)
	defer cancel()
	// nosemgrep: go.lang.security.audit.dangerous-exec-command.dangerous-exec-command -- binary path is operator config; args are our own temp files
	cmd := exec.CommandContext(ctx, path, Args(in, out, secs, Bitrate(maxBytes, secs))...) //nolint:gosec // fixed binary from config, file args from our temp dir
	if msg, err := cmd.CombinedOutput(); err != nil {
		if len(msg) > 300 {
			msg = msg[:300]
		}
		return nil, "", fmt.Errorf("ffmpeg: %w: %s", err, msg)
	}
	b, err := os.ReadFile(out) //nolint:gosec // our temp file
	if err != nil {
		return nil, "", err
	}
	return b, "video/mp4", nil
}
