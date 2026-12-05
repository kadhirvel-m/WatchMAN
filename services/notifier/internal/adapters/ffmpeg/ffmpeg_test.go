package ffmpeg

import (
	"context"
	"strings"
	"testing"
)

func TestBitrateFitsCap(t *testing.T) {
	if b := Bitrate(16<<20, 60); b < 1500 || b > 2500 {
		t.Fatalf("60 s in 16 MB: %d kbps", b)
	}
	if b := Bitrate(1<<20, 600); b != 200 {
		t.Fatalf("floor: %d", b)
	}
	a := strings.Join(Args("in", "out.mp4", 30, 800), " ")
	for _, want := range []string{"-t 30", "libx264", "baseline", "+faststart", "-b:v 800k", "aac"} {
		if !strings.Contains(a, want) {
			t.Fatalf("args missing %q: %s", want, a)
		}
	}
}

func TestMissingBinaryErrors(t *testing.T) {
	tc := &Transcoder{Path: "/nonexistent/ffmpeg"}
	if _, _, err := tc.Transcode(context.Background(), []byte("x"), "video/x-matroska", 1<<20); err == nil {
		t.Fatal("expected an error")
	}
}
