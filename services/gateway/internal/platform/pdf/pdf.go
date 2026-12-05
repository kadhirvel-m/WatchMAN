// Package pdf is a minimal, dependency-free PDF 1.4 writer for the gateway's
// generated documents (GST tax invoices, evidence-pack reports, DPDP erasure
// certificates).
//
// Design choices:
//   - Latin text uses the standard fonts (Helvetica, Helvetica-Bold, Courier)
//     with WinAnsiEncoding: nothing is embedded for English-only documents.
//   - Tamil text is shaped with HarfBuzz (go-text/typesetting) and drawn with
//     an embedded Noto Sans Tamil face (SIL OFL 1.1, see fonts/OFL.txt), with
//     ActualText spans and a ToUnicode CMap so it extracts as logical Unicode
//     (see tamil.go). The font is embedded only when a document uses it.
//   - Other characters outside WinAnsi are rendered as "?" in the page
//     content; the complete UTF-8 title/subject/keywords are kept in the
//     document information dictionary as UTF-16BE.
//   - Deterministic: the same input (including Meta.Created) produces byte-
//     identical output, which lets callers store documents content-addressed
//     and retry uploads idempotently.
//
// Coordinates passed to the drawing methods are in points with the origin at
// the top-left corner of an A4 page.
package pdf

import (
	"bytes"
	"compress/zlib"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/go-text/typesetting/font"
)

// Page size (A4) in points.
const (
	PageWidth  = 595.28
	PageHeight = 841.89
)

// Font selects one of the standard fonts.
type Font int

// Available fonts.
const (
	Regular Font = iota
	Bold
	Mono
)

func (f Font) resource() string {
	switch f {
	case Bold:
		return "F2"
	case Mono:
		return "F3"
	}
	return "F1"
}

// Meta is the document information dictionary.
type Meta struct {
	Title    string
	Author   string
	Subject  string
	Keywords string
	Creator  string
	// Created is written as CreationDate/ModDate; use a value derived from the
	// source record (not time.Now) to keep documents reproducible.
	Created time.Time
}

// Doc is a document under construction.
type Doc struct {
	meta  Meta
	pages []*bytes.Buffer
	cur   *bytes.Buffer
	// tamilUsed records the Tamil glyphs used per face (0 regular, 1 bold).
	tamilUsed [2]map[font.GID]usedGlyph
}

// New starts a document with one empty page.
func New(m Meta) *Doc {
	d := &Doc{meta: m}
	d.AddPage()
	return d
}

// AddPage starts a new page and makes it current.
func (d *Doc) AddPage() {
	d.cur = &bytes.Buffer{}
	d.pages = append(d.pages, d.cur)
}

// PageCount returns the number of pages so far.
func (d *Doc) PageCount() int { return len(d.pages) }

func num(f float64) string {
	s := strconv.FormatFloat(f, 'f', 2, 64)
	s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	if s == "" || s == "-" {
		return "0"
	}
	return s
}

// Text draws s with its baseline at (x, y) from the top-left corner.
func (d *Doc) Text(x, y, size float64, f Font, s string) {
	if s == "" {
		return
	}
	if !hasTamil(s) {
		fmt.Fprintf(d.cur, "BT /%s %s Tf %s %s Td (%s) Tj ET\n", f.resource(), num(size), num(x), num(PageHeight-y), escape(Encode(s)))
		return
	}
	for _, r := range splitRuns(s) {
		if r.tamil {
			x += d.drawTamil(x, PageHeight-y, size, f, r.text)
			continue
		}
		fmt.Fprintf(d.cur, "BT /%s %s Tf %s %s Td (%s) Tj ET\n", f.resource(), num(size), num(x), num(PageHeight-y), escape(Encode(r.text)))
		x += latinWidth(r.text, size, f)
	}
}

// TextRight draws s right-aligned so that it ends at x.
func (d *Doc) TextRight(x, y, size float64, f Font, s string) {
	d.Text(x-Width(s, size, f), y, size, f, s)
}

// Line draws a straight line.
func (d *Doc) Line(x1, y1, x2, y2, width float64) {
	fmt.Fprintf(d.cur, "%s w %s %s m %s %s l S\n", num(width), num(x1), num(PageHeight-y1), num(x2), num(PageHeight-y2))
}

// Rect fills a rectangle with a grey level (0 = black, 1 = white); top-left origin.
func (d *Doc) Rect(x, y, w, h, gray float64) {
	fmt.Fprintf(d.cur, "q %s g %s %s %s %s re f Q\n", num(gray), num(x), num(PageHeight-y-h), num(w), num(h))
}

// Box strokes a rectangle outline.
func (d *Doc) Box(x, y, w, h, width float64) {
	fmt.Fprintf(d.cur, "%s w %s %s %s %s re S\n", num(width), num(x), num(PageHeight-y-h), num(w), num(h))
}

// Encode maps a UTF-8 string to WinAnsi (CP-1252) bytes. Runes without a
// WinAnsi code point become '?' (the rupee sign becomes "Rs."), control
// characters become spaces.
func Encode(s string) []byte {
	out := make([]byte, 0, len(s))
	for _, r := range s {
		switch {
		case r == '\t' || r == '\n' || r == '\r':
			out = append(out, ' ')
		case r < 0x20 || r == 0x7f:
			out = append(out, ' ')
		case r < 0x80:
			out = append(out, byte(r))
		case r >= 0xA0 && r <= 0xFF:
			out = append(out, byte(r))
		case r == '₹':
			out = append(out, 'R', 's', '.')
		default:
			if b, ok := cp1252[r]; ok {
				out = append(out, b)
			} else {
				out = append(out, '?')
			}
		}
	}
	return out
}

var cp1252 = map[rune]byte{
	'€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8A,
	'‹': 0x8B, 'Œ': 0x8C, 'Ž': 0x8E, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
	'˜': 0x98, '™': 0x99, 'š': 0x9A, '›': 0x9B, 'œ': 0x9C, 'ž': 0x9E, 'Ÿ': 0x9F,
}

func escape(b []byte) string {
	var sb strings.Builder
	for _, c := range b {
		switch c {
		case '(', ')', '\\':
			sb.WriteByte('\\')
			sb.WriteByte(c)
		default:
			if c >= 0x80 {
				fmt.Fprintf(&sb, "\\%03o", c)
			} else {
				sb.WriteByte(c)
			}
		}
	}
	return sb.String()
}

// Width returns the rendered width of s in points (AFM metrics for ASCII,
// an average glyph width otherwise).
func Width(s string, size float64, f Font) float64 {
	if !hasTamil(s) {
		return latinWidth(s, size, f)
	}
	var w float64
	for _, r := range splitRuns(s) {
		if r.tamil {
			w += tamilWidth(r.text, size, f)
		} else {
			w += latinWidth(r.text, size, f)
		}
	}
	return w
}

func latinWidth(s string, size float64, f Font) float64 {
	var units int
	for _, c := range Encode(s) {
		units += glyphWidth(c, f)
	}
	return float64(units) * size / 1000
}

func glyphWidth(c byte, f Font) int {
	if f == Mono {
		return 600
	}
	if c < 32 || c > 126 {
		switch c {
		case 0x97, 0x85, 0x89: // em dash, ellipsis, per mille
			return 1000
		case 0x95: // bullet
			return 350
		case 0x91, 0x92, 0x82: // single quotes
			return 222
		case 0x93, 0x94, 0x84: // double quotes
			return 333
		}
		return 556
	}
	if f == Bold {
		return helvBold[c-32]
	}
	return helv[c-32]
}

var helv = [95]int{
	278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, // space..'/'
	556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, // 0..?
	1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, // @..O
	667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, // P.._
	333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, // `..o
	556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, // p..~
}

var helvBold = [95]int{
	278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
	556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
	975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
	667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
	333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
	611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
}

// Wrap splits s into lines no wider than width.
func Wrap(s string, width, size float64, f Font) []string {
	var lines []string
	for _, para := range strings.Split(s, "\n") {
		words := strings.Fields(para)
		if len(words) == 0 {
			lines = append(lines, "")
			continue
		}
		cur := ""
		for _, w := range words {
			for Width(w, size, f) > width && len([]rune(w)) > 1 {
				// hard-break very long tokens (hashes, URLs)
				rs := []rune(w)
				n := len(rs)
				for n > 1 && Width(string(rs[:n]), size, f) > width {
					n--
				}
				if cur != "" {
					lines = append(lines, cur)
					cur = ""
				}
				lines = append(lines, string(rs[:n]))
				w = string(rs[n:])
			}
			switch {
			case cur == "":
				cur = w
			case Width(cur+" "+w, size, f) <= width:
				cur += " " + w
			default:
				lines = append(lines, cur)
				cur = w
			}
		}
		if cur != "" {
			lines = append(lines, cur)
		}
	}
	return lines
}

func utf16Hex(s string) string {
	var sb strings.Builder
	sb.WriteString("<FEFF")
	for _, u := range utf16.Encode([]rune(s)) {
		fmt.Fprintf(&sb, "%04X", u)
	}
	sb.WriteString(">")
	return sb.String()
}

func pdfDate(t time.Time) string {
	if t.IsZero() {
		t = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	}
	return "(D:" + t.UTC().Format("20060102150405") + "Z)"
}

// Bytes serialises the document.
func (d *Doc) Bytes() ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteString("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")
	n := len(d.pages)
	// object numbers: 1 catalog, 2 pages, 3-5 fonts, 6 info, then page/content
	// pairs, then 5 objects per embedded Tamil face
	total := 6 + 2*n
	tamilRes := ""
	var extra []pdfObject
	for idx, used := range d.tamilUsed {
		if len(used) == 0 {
			continue
		}
		objs, err := tamilObjects(idx, used, total+1)
		if err != nil {
			return nil, err
		}
		tamilRes += fmt.Sprintf(" /T%d %d 0 R", idx+1, total+1)
		total += len(objs)
		extra = append(extra, objs...)
	}
	offsets := make([]int, total+1)
	obj := func(id int, body string) {
		offsets[id] = buf.Len()
		fmt.Fprintf(&buf, "%d 0 obj\n%s\nendobj\n", id, body)
	}
	obj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	kids := make([]string, n)
	for i := range d.pages {
		kids[i] = fmt.Sprintf("%d 0 R", 7+2*i)
	}
	obj(2, fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", strings.Join(kids, " "), n))
	obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
	obj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
	obj(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>")
	creator := d.meta.Creator
	if creator == "" {
		creator = "WatchMAN gateway"
	}
	info := fmt.Sprintf("<< /Title %s /Author %s /Subject %s /Keywords %s /Creator %s /Producer (WatchMAN pdf 1.0) /CreationDate %s /ModDate %s >>",
		utf16Hex(d.meta.Title), utf16Hex(d.meta.Author), utf16Hex(d.meta.Subject), utf16Hex(d.meta.Keywords), utf16Hex(creator),
		pdfDate(d.meta.Created), pdfDate(d.meta.Created))
	obj(6, info)
	for i, p := range d.pages {
		pageID, contentID := 7+2*i, 8+2*i
		obj(pageID, fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %s %s] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R%s >> >> /Contents %d 0 R >>",
			num(PageWidth), num(PageHeight), tamilRes, contentID))
		var z bytes.Buffer
		zw, err := zlib.NewWriterLevel(&z, zlib.BestCompression)
		if err != nil {
			return nil, err
		}
		if _, err := zw.Write(p.Bytes()); err != nil {
			return nil, err
		}
		if err := zw.Close(); err != nil {
			return nil, err
		}
		offsets[contentID] = buf.Len()
		fmt.Fprintf(&buf, "%d 0 obj\n<< /Length %d /Filter /FlateDecode >>\nstream\n", contentID, z.Len())
		buf.Write(z.Bytes())
		buf.WriteString("\nendstream\nendobj\n")
	}
	for _, o := range extra {
		if o.stream == nil {
			obj(o.id, o.body)
			continue
		}
		offsets[o.id] = buf.Len()
		fmt.Fprintf(&buf, "%d 0 obj\n<< /Length %d /Filter /FlateDecode", o.id, len(o.stream))
		if o.dict != "" {
			buf.WriteString(" " + o.dict)
		}
		buf.WriteString(" >>\nstream\n")
		buf.Write(o.stream)
		buf.WriteString("\nendstream\nendobj\n")
	}
	xref := buf.Len()
	fmt.Fprintf(&buf, "xref\n0 %d\n0000000000 65535 f \n", total+1)
	for id := 1; id <= total; id++ {
		fmt.Fprintf(&buf, "%010d 00000 n \n", offsets[id])
	}
	sum := sha256.Sum256(buf.Bytes())
	fid := hex.EncodeToString(sum[:16])
	fmt.Fprintf(&buf, "trailer\n<< /Size %d /Root 1 0 R /Info 6 0 R /ID [<%s> <%s>] >>\nstartxref\n%d\n%%%%EOF\n", total+1, fid, fid, xref)
	return buf.Bytes(), nil
}
