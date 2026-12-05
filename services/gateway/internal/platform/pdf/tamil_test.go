package pdf

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const tamilSample = "சான்றிதழ் — கடை எண் 12, ஸ்ரீ லக்ஷ்மி நகைக்கடை"

func tamilDoc(t *testing.T) []byte {
	t.Helper()
	d := New(Meta{Title: "Tamil", Created: time.Date(2026, 12, 1, 13, 0, 0, 0, time.UTC)})
	d.Text(40, 80, 14, Bold, "எச்சரிக்கை அறிக்கை")
	d.Text(40, 110, 11, Regular, tamilSample)
	d.Text(40, 140, 11, Regular, "Invoice WM/2026-27/000001 – பணம் செலுத்தப்பட்டது")
	b, err := d.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestSplitRuns(t *testing.T) {
	got := splitRuns("Invoice 12 – பணம் செலுத்தப்பட்டது ok")
	if len(got) != 3 || got[0].tamil || !got[1].tamil || got[2].tamil || got[1].text != "பணம் செலுத்தப்பட்டது" {
		t.Fatalf("%+v", got)
	}
}

func TestTamilShapingUsesConjunctsAndReordering(t *testing.T) {
	tf, _ := tamilFor(Regular)
	if tf == nil {
		t.Fatal("Tamil font not loaded")
	}
	// க்ஷ (ksha) forms one conjunct glyph; கொ (ko) is split around the base.
	if n := len(tf.shape("க்ஷ").glyphs); n != 1 {
		t.Fatalf("க்ஷ shaped into %d glyphs, want a single conjunct", n)
	}
	ko := tf.shape("கொ")
	if len(ko.glyphs) < 2 {
		t.Fatalf("கொ shaped into %d glyphs", len(ko.glyphs))
	}
	base, _ := tf.face.NominalGlyph('க')
	if ko.glyphs[0].gid == base {
		t.Fatal("the pre-base vowel sign of கொ must be drawn before the consonant")
	}
	if w := Width("தமிழ்", 10, Regular); w <= 0 || w > 60 {
		t.Fatalf("width %v", w)
	}
}

func TestTamilPDFEmbedsFontAndInspects(t *testing.T) {
	b := tamilDoc(t)
	for _, want := range []string{"/FontFile2", "/Identity-H", "/ToUnicode", "/NotoSansTamil-Regular", "/NotoSansTamil-Bold"} {
		if !bytes.Contains(b, []byte(want)) {
			t.Errorf("missing %s", want)
		}
	}
	in, err := Inspect(b)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"எச்சரிக்கை அறிக்கை", "சான்றிதழ்", "ஸ்ரீ லக்ஷ்மி நகைக்கடை", "Invoice WM/2026-27/000001", "பணம் செலுத்தப்பட்டது"} {
		if !strings.Contains(in.Text, want) {
			t.Errorf("inspect text lacks %q:\n%s", want, in.Text)
		}
	}
	// English-only documents stay small: nothing embedded
	d := New(Meta{Title: "en"})
	d.Text(40, 80, 10, Regular, "English only")
	eb, _ := d.Bytes()
	if bytes.Contains(eb, []byte("FontFile2")) {
		t.Fatal("English-only PDF must not embed the Tamil font")
	}
}

// pdftotext (poppler) extracts the logical Tamil text.
func TestTamilPDFExtractsWithPdftotext(t *testing.T) {
	bin, err := exec.LookPath("pdftotext")
	if err != nil {
		t.Skip("pdftotext not installed")
	}
	p := filepath.Join(t.TempDir(), "ta.pdf")
	if err := os.WriteFile(p, tamilDoc(t), 0o600); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command(bin, "-enc", "UTF-8", p, "-").CombinedOutput()
	if err != nil {
		t.Fatalf("pdftotext: %v\n%s", err, out)
	}
	text := string(out)
	for _, want := range []string{"எச்சரிக்கை அறிக்கை", "சான்றிதழ்", "லக்ஷ்மி", "நகைக்கடை", "பணம் செலுத்தப்பட்டது", "WM/2026-27/000001"} {
		if !strings.Contains(text, want) {
			t.Errorf("pdftotext lacks %q:\n%s", want, text)
		}
	}
}
