package pdf

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

func sample(t *testing.T, title string, rows int) []byte {
	t.Helper()
	d := New(Meta{Title: title, Author: "WatchMAN", Subject: "test", Created: time.Date(2026, 12, 1, 13, 0, 0, 0, time.UTC)})
	l := NewLayout(d)
	l.Footer = func(d *Doc, p, n int) { d.Text(40, PageHeight-30, 8, Regular, "page footer") }
	l.Heading("TAX INVOICE", 16)
	l.KV([][2]string{{"GSTIN", "33AAACK1234A1Z5"}, {"SHA-256", strings.Repeat("ab", 32)}}, 90, 10)
	l.Para("Price (incl. ₹ symbol) – “quoted” (parens) \\ backslash", 10, Regular)
	var data [][]string
	for i := 0; i < rows; i++ {
		data = append(data, []string{"Line item with a fairly long description that has to wrap onto another line", "998314", "1,180.00"})
	}
	l.Table([]Column{{Title: "Description", Width: 0.6}, {Title: "SAC", Width: 0.15}, {Title: "Amount", Width: 0.25, Align: AlignRight}}, data, 9)
	l.Finish()
	b, err := d.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestPDFParsesAndContainsText(t *testing.T) {
	b := sample(t, "Invoice WM/2026-27/000001 · லக்ஷ்மி", 3)
	in, err := Inspect(b)
	if err != nil {
		t.Fatalf("inspect: %v", err)
	}
	if in.Pages != 1 || in.Version != "1.4" {
		t.Fatalf("pages=%d version=%s", in.Pages, in.Version)
	}
	for _, want := range []string{"TAX INVOICE", "33AAACK1234A1Z5", "Rs.", "–", "“quoted” (parens) \\ backslash", "998314", "1,180.00", "page footer"} {
		if !strings.Contains(in.Text, want) {
			t.Errorf("text missing %q:\n%s", want, in.Text)
		}
	}
	// Unicode survives in the information dictionary.
	if in.Info["Title"] != "Invoice WM/2026-27/000001 · லக்ஷ்மி" {
		t.Fatalf("title: %q", in.Info["Title"])
	}
}

func TestPDFUnicodeFallbackIsSafe(t *testing.T) {
	enc := Encode("கடை ₹100 é")
	if bytes.ContainsAny(enc, "()\\") || !bytes.Contains(enc, []byte("Rs.100")) || !bytes.Contains(enc, []byte{0xE9}) {
		t.Fatalf("encode: %q", enc)
	}
	if strings.Count(string(enc), "?") != 3 {
		t.Fatalf("Tamil runes must fall back to '?': %q", enc)
	}
}

func TestPDFMultiPageAndDeterministic(t *testing.T) {
	a := sample(t, "Evidence", 120)
	b := sample(t, "Evidence", 120)
	if !bytes.Equal(a, b) {
		t.Fatal("same input must give byte-identical output")
	}
	in, err := Inspect(a)
	if err != nil {
		t.Fatal(err)
	}
	if in.Pages < 3 {
		t.Fatalf("expected page breaks, got %d pages", in.Pages)
	}
	if strings.Count(in.Text, "Description") != in.Pages {
		t.Fatalf("table header must repeat on every page: %d headers, %d pages", strings.Count(in.Text, "Description"), in.Pages)
	}
}

func TestPDFInspectRejectsCorruption(t *testing.T) {
	b := sample(t, "x", 1)
	for name, bad := range map[string][]byte{
		"header":   append([]byte("%XYZ"), b[4:]...),
		"truncate": b[:len(b)-40],
		"xref":     bytes.Replace(b, []byte("0000000015 00000 n"), []byte("0000000016 00000 n"), 1),
	} {
		if _, err := Inspect(bad); err == nil {
			t.Errorf("%s: corrupted PDF accepted", name)
		}
	}
}

func TestWrapHardBreaksLongTokens(t *testing.T) {
	lines := Wrap(strings.Repeat("f", 200), 100, 10, Mono)
	if len(lines) < 10 {
		t.Fatalf("lines: %d", len(lines))
	}
	for _, l := range lines {
		if Width(l, 10, Mono) > 100 {
			t.Fatalf("line too wide: %q", l)
		}
	}
}
