package pdf

import (
	"bytes"
	"compress/zlib"
	_ "embed"
	"fmt"
	"sort"
	"strings"
	"sync"
	"unicode/utf16"

	"github.com/go-text/typesetting/di"
	"github.com/go-text/typesetting/font"
	"github.com/go-text/typesetting/language"
	"github.com/go-text/typesetting/shaping"
	"golang.org/x/image/math/fixed"
)

// Tamil (and any text in the Tamil block) is drawn with an embedded Noto Sans
// Tamil face (SIL OFL 1.1, fonts/OFL.txt) as a CIDFontType2 / Identity-H
// font. Runs are shaped with go-text/typesetting's HarfBuzz port (GSUB
// conjuncts, pre-base vowel reordering, GPOS mark placement), so the glyph
// order in the content stream is visual. Copy/paste and search still yield
// the logical Unicode text because every Tamil run is wrapped in a
// /Span << /ActualText (UTF-16BE) >> marked-content sequence and the font has
// a ToUnicode CMap (cluster text on the first glyph of each cluster).

//go:embed fonts/NotoSansTamil-Regular.ttf
var tamilRegularTTF []byte

//go:embed fonts/NotoSansTamil-Bold.ttf
var tamilBoldTTF []byte

type tamilFace struct {
	name string
	data []byte
	face *font.Face
	upem float64
	asc  float64
	desc float64
	mu   sync.Mutex // HarfbuzzShaper keeps internal buffers
	sh   shaping.HarfbuzzShaper
}

var (
	tamilOnce  sync.Once
	tamilFaces [2]*tamilFace // 0 regular, 1 bold
	tamilErr   error
)

func loadTamil() error {
	tamilOnce.Do(func() {
		for i, src := range []struct {
			name string
			data []byte
		}{{"NotoSansTamil-Regular", tamilRegularTTF}, {"NotoSansTamil-Bold", tamilBoldTTF}} {
			f, err := font.ParseTTF(bytes.NewReader(src.data))
			if err != nil {
				tamilErr = fmt.Errorf("pdf: parse %s: %w", src.name, err)
				return
			}
			tf := &tamilFace{name: src.name, data: src.data, face: f, upem: float64(f.Upem()), asc: 1069, desc: -293}
			if ext, ok := f.FontHExtents(); ok {
				tf.asc, tf.desc = float64(ext.Ascender), float64(ext.Descender)
			}
			tamilFaces[i] = tf
		}
	})
	return tamilErr
}

func tamilFor(f Font) (*tamilFace, int) {
	if loadTamil() != nil {
		return nil, 0
	}
	if f == Bold {
		return tamilFaces[1], 1
	}
	return tamilFaces[0], 0
}

// isTamil reports runes drawn with the Tamil face: the Tamil block plus the
// joiners used inside Tamil words.
func isTamil(r rune) bool {
	return (r >= 0x0B80 && r <= 0x0BFF) || r == 0x200C || r == 0x200D || r == 0x25CC
}

// hasTamil reports whether s needs the Tamil face.
func hasTamil(s string) bool {
	for _, r := range s {
		if isTamil(r) {
			return true
		}
	}
	return false
}

// run is a maximal substring drawn with one font.
type run struct {
	text  string
	tamil bool
}

// splitRuns splits s into Latin (WinAnsi) and Tamil runs. Spaces between two
// Tamil words stay inside the Tamil run so the word gap uses Tamil metrics.
func splitRuns(s string) []run {
	rs := []rune(s)
	var out []run
	start := 0
	cls := func(i int) bool {
		if isTamil(rs[i]) {
			return true
		}
		if rs[i] == ' ' {
			// a space joins a Tamil run only when Tamil follows and precedes
			prev, next := false, false
			for j := i - 1; j >= 0 && !prev; j-- {
				if rs[j] != ' ' {
					prev = isTamil(rs[j])
					break
				}
			}
			for j := i + 1; j < len(rs); j++ {
				if rs[j] != ' ' {
					next = isTamil(rs[j])
					break
				}
			}
			return prev && next
		}
		return false
	}
	for i := 1; i <= len(rs); i++ {
		if i == len(rs) || cls(i) != cls(start) {
			out = append(out, run{text: string(rs[start:i]), tamil: cls(start)})
			start = i
		}
	}
	return out
}

type shapedGlyph struct {
	gid          font.GID
	x, dx, dy    float64 // pen position and offsets, font units
	clusterStart int
}

type shaped struct {
	glyphs  []shapedGlyph
	advance float64 // font units
	runes   []rune
	// clusters maps a glyph index to the logical text of its cluster (first
	// glyph of the cluster only).
	clusters map[int]string
}

func (tf *tamilFace) shape(s string) shaped {
	rs := []rune(s)
	tf.mu.Lock()
	out := tf.sh.Shape(shaping.Input{Text: rs, RunStart: 0, RunEnd: len(rs), Direction: di.DirectionLTR, Face: tf.face,
		Size: fixed.I(int(tf.upem)), Script: language.Tamil, Language: language.NewLanguage("ta")})
	tf.mu.Unlock()
	res := shaped{runes: rs, clusters: map[int]string{}}
	pen := 0.0
	starts := make([]int, 0, len(out.Glyphs))
	for _, g := range out.Glyphs {
		starts = append(starts, g.ClusterIndex)
	}
	uniq := append([]int(nil), starts...)
	sort.Ints(uniq)
	next := func(c int) int {
		for _, u := range uniq {
			if u > c {
				return u
			}
		}
		return len(rs)
	}
	seen := map[int]bool{}
	for i, g := range out.Glyphs {
		res.glyphs = append(res.glyphs, shapedGlyph{gid: g.GlyphID, x: pen, dx: f26(g.XOffset), dy: f26(g.YOffset), clusterStart: g.ClusterIndex})
		if !seen[g.ClusterIndex] && g.ClusterIndex < len(rs) {
			seen[g.ClusterIndex] = true
			res.clusters[i] = string(rs[g.ClusterIndex:next(g.ClusterIndex)])
		}
		pen += f26(g.XAdvance)
	}
	res.advance = pen
	return res
}

func f26(v fixed.Int26_6) float64 { return float64(v) / 64 }

// tamilWidth is the advance of a Tamil run in points.
func tamilWidth(s string, size float64, f Font) float64 {
	tf, _ := tamilFor(f)
	if tf == nil {
		return float64(len([]rune(s))) * 556 * size / 1000
	}
	return tf.shape(s).advance * size / tf.upem
}

// usedGlyph is a glyph referenced by a document (W array and ToUnicode).
type usedGlyph struct {
	width float64 // font units
	text  string
}

// drawTamil emits a shaped Tamil run at (x, y) (PDF coordinates, baseline)
// and returns its advance in points.
func (d *Doc) drawTamil(x, y, size float64, f Font, s string) float64 {
	tf, idx := tamilFor(f)
	if tf == nil {
		// fonts unavailable: keep the old '?' fallback
		fmt.Fprintf(d.cur, "BT /%s %s Tf %s %s Td (%s) Tj ET\n", f.resource(), num(size), num(x), num(y), escape(Encode(s)))
		return Width(s, size, f)
	}
	if d.tamilUsed[idx] == nil {
		d.tamilUsed[idx] = map[font.GID]usedGlyph{}
	}
	used := d.tamilUsed[idx]
	sh := tf.shape(s)
	scale := size / tf.upem
	res := "T1"
	if idx == 1 {
		res = "T2"
	}
	fmt.Fprintf(d.cur, "/Span << /ActualText %s >> BDC BT /%s %s Tf\n", utf16Hex(s), res, num(size))
	for i, g := range sh.glyphs {
		u, ok := used[g.gid]
		if !ok {
			u = usedGlyph{width: float64(tf.face.HorizontalAdvance(g.gid))}
		}
		if t, has := sh.clusters[i]; has && u.text == "" {
			u.text = t
		}
		used[g.gid] = u
		gx := x + (g.x+g.dx)*scale
		gy := y + g.dy*scale
		fmt.Fprintf(d.cur, "1 0 0 1 %s %s Tm <%04X> Tj\n", num3(gx), num3(gy), uint16(g.gid))
	}
	d.cur.WriteString("ET EMC\n")
	return sh.advance * scale
}

func num3(f float64) string {
	s := fmt.Sprintf("%.3f", f)
	s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	if s == "" || s == "-" || s == "-0" {
		return "0"
	}
	return s
}

// tamilObjects returns the five PDF objects of an embedded Tamil font
// (Type0, CIDFontType2, FontDescriptor, FontFile2, ToUnicode) numbered from
// first. The Type0 font is object first.
func tamilObjects(idx int, used map[font.GID]usedGlyph, first int) ([]pdfObject, error) {
	tf := tamilFaces[idx]
	scale := 1000 / tf.upem
	gids := make([]int, 0, len(used))
	for g := range used {
		gids = append(gids, int(g))
	}
	sort.Ints(gids)
	var w strings.Builder
	for _, g := range gids {
		fmt.Fprintf(&w, "%d [%s] ", g, num(used[font.GID(g)].width*scale))
	}
	cidFont, desc, file, cmap := first+1, first+2, first+3, first+4
	objs := []pdfObject{
		{id: first, body: fmt.Sprintf("<< /Type /Font /Subtype /Type0 /BaseFont /%s /Encoding /Identity-H /DescendantFonts [%d 0 R] /ToUnicode %d 0 R >>", tf.name, cidFont, cmap)},
		{id: cidFont, body: fmt.Sprintf("<< /Type /Font /Subtype /CIDFontType2 /BaseFont /%s /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor %d 0 R /DW 600 /W [%s] /CIDToGIDMap /Identity >>",
			tf.name, desc, strings.TrimSpace(w.String()))},
		{id: desc, body: fmt.Sprintf("<< /Type /FontDescriptor /FontName /%s /Flags 32 /FontBBox [-600 %s 2200 %s] /ItalicAngle 0 /Ascent %s /Descent %s /CapHeight %s /StemV 80 /FontFile2 %d 0 R >>",
			tf.name, num(tf.desc*scale-200), num(tf.asc*scale+200), num(tf.asc*scale), num(tf.desc*scale), num(tf.asc*scale*0.7), file)},
	}
	z, err := deflate(tf.data)
	if err != nil {
		return nil, err
	}
	objs = append(objs, pdfObject{id: file, dict: fmt.Sprintf("/Length1 %d", len(tf.data)), stream: z})
	cm, err := deflate([]byte(toUnicodeCMap(used, gids)))
	if err != nil {
		return nil, err
	}
	objs = append(objs, pdfObject{id: cmap, stream: cm})
	return objs, nil
}

func toUnicodeCMap(used map[font.GID]usedGlyph, gids []int) string {
	var entries []string
	for _, g := range gids {
		t := used[font.GID(g)].text
		if t == "" {
			continue
		}
		var hx strings.Builder
		for _, u := range utf16.Encode([]rune(t)) {
			fmt.Fprintf(&hx, "%04X", u)
		}
		entries = append(entries, fmt.Sprintf("<%04X> <%s>", g, hx.String()))
	}
	var sb strings.Builder
	sb.WriteString("/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n")
	for i := 0; i < len(entries); i += 100 {
		end := min(i+100, len(entries))
		fmt.Fprintf(&sb, "%d beginbfchar\n%s\nendbfchar\n", end-i, strings.Join(entries[i:end], "\n"))
	}
	sb.WriteString("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n")
	return sb.String()
}

type pdfObject struct {
	id     int
	body   string // non-stream object
	dict   string // extra stream dictionary entries
	stream []byte // deflated stream data
}

func deflate(b []byte) ([]byte, error) {
	var z bytes.Buffer
	zw, err := zlib.NewWriterLevel(&z, zlib.BestCompression)
	if err != nil {
		return nil, err
	}
	if _, err := zw.Write(b); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return z.Bytes(), nil
}
