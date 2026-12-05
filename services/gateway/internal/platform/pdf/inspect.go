package pdf

import (
	"bytes"
	"compress/zlib"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
)

// Inspection is the result of parsing a PDF produced by this package (or any
// simple PDF with an uncompressed cross-reference table).
type Inspection struct {
	Version string
	Pages   int
	// Text is the concatenated text of all Tj operators (WinAnsi decoded).
	Text string
	// Info holds the document information dictionary (UTF-16BE decoded).
	Info map[string]string
}

var (
	reStartXref = regexp.MustCompile(`startxref\s+(\d+)\s+%%EOF\s*$`)
	reObjHead   = regexp.MustCompile(`^(\d+) 0 obj`)
	reLength    = regexp.MustCompile(`/Length (\d+)`)
	reCount     = regexp.MustCompile(`/Type /Pages[^>]*/Count (\d+)`)
	reInfoEntry = regexp.MustCompile(`/(Title|Author|Subject|Keywords|Creator|Producer|CreationDate) (<[0-9A-Fa-f]+>|\([^)]*\))`)
)

// Inspect validates the file structure (header, xref offsets, trailer) and
// extracts text and metadata. It is used by tests and by the gateway to
// self-check generated documents before storing them.
func Inspect(b []byte) (*Inspection, error) {
	if !bytes.HasPrefix(b, []byte("%PDF-1.")) {
		return nil, errors.New("pdf: missing %PDF header")
	}
	out := &Inspection{Version: string(b[5:8]), Info: map[string]string{}}
	m := reStartXref.FindSubmatch(b)
	if m == nil {
		return nil, errors.New("pdf: missing startxref/%%EOF")
	}
	xref, _ := strconv.Atoi(string(m[1]))
	if xref <= 0 || xref >= len(b) || !bytes.HasPrefix(b[xref:], []byte("xref")) {
		return nil, errors.New("pdf: startxref does not point at the xref table")
	}
	lines := strings.Split(string(b[xref:]), "\n")
	if len(lines) < 3 {
		return nil, errors.New("pdf: truncated xref")
	}
	hdr := strings.Fields(lines[1])
	if len(hdr) != 2 {
		return nil, errors.New("pdf: bad xref subsection header")
	}
	count, _ := strconv.Atoi(hdr[1])
	if count < 2 || len(lines) < 2+count {
		return nil, errors.New("pdf: bad xref size")
	}
	trailer := strings.Join(lines[2+count:], "\n")
	if !strings.HasPrefix(trailer, "trailer") || !strings.Contains(trailer, "/Root ") || !strings.Contains(trailer, fmt.Sprintf("/Size %d", count)) {
		return nil, errors.New("pdf: bad trailer")
	}
	for id := 1; id < count; id++ {
		f := strings.Fields(lines[2+id])
		if len(f) != 3 || f[2] != "n" {
			return nil, fmt.Errorf("pdf: xref entry %d malformed", id)
		}
		off, err := strconv.Atoi(f[0])
		if err != nil || off <= 0 || off >= xref {
			return nil, fmt.Errorf("pdf: xref entry %d offset out of range", id)
		}
		mm := reObjHead.FindSubmatch(b[off:min(off+32, len(b))])
		if mm == nil || string(mm[1]) != strconv.Itoa(id) {
			return nil, fmt.Errorf("pdf: xref entry %d does not point at object %d", id, id)
		}
		end := bytes.Index(b[off:], []byte("endobj"))
		if end < 0 {
			return nil, fmt.Errorf("pdf: object %d not terminated", id)
		}
		body := b[off : off+end]
		if c := reCount.FindSubmatch(body); c != nil {
			out.Pages, _ = strconv.Atoi(string(c[1]))
		}
		if bytes.Contains(body, []byte("/Producer")) {
			for _, e := range reInfoEntry.FindAllSubmatch(body, -1) {
				out.Info[string(e[1])] = decodeInfoString(string(e[2]))
			}
		}
		si := bytes.Index(body, []byte("stream\n"))
		if si < 0 {
			continue
		}
		lm := reLength.FindSubmatch(body[:si])
		if lm == nil {
			return nil, fmt.Errorf("pdf: stream %d without /Length", id)
		}
		n, _ := strconv.Atoi(string(lm[1]))
		start := si + len("stream\n")
		if start+n > len(body) {
			return nil, fmt.Errorf("pdf: stream %d /Length overruns object", id)
		}
		data := body[start : start+n]
		if bytes.Contains(body[:si], []byte("/Length1")) {
			continue // embedded font program
		}
		if bytes.Contains(body[:si], []byte("/FlateDecode")) {
			zr, err := zlib.NewReader(bytes.NewReader(data))
			if err != nil {
				return nil, fmt.Errorf("pdf: stream %d: %w", id, err)
			}
			if data, err = io.ReadAll(io.LimitReader(zr, 64<<20)); err != nil {
				return nil, fmt.Errorf("pdf: stream %d: %w", id, err)
			}
		}
		if bytes.Contains(data, []byte("begincmap")) {
			continue // ToUnicode CMap
		}
		out.Text += extractText(data)
	}
	if out.Pages == 0 {
		return nil, errors.New("pdf: no page tree")
	}
	return out, nil
}

// extractText returns the strings shown with Tj, one line per operator, and
// the ActualText of marked-content spans (shaped Tamil runs), one line each.
func extractText(content []byte) string {
	var sb strings.Builder
	for i := 0; i < len(content); i++ {
		if bytes.HasPrefix(content[i:], []byte("/ActualText <")) {
			end := bytes.IndexByte(content[i+13:], '>')
			if end >= 0 {
				sb.WriteString(decodeInfoString(string(content[i+12 : i+13+end+1])))
				sb.WriteByte('\n')
				i += 13 + end
			}
			continue
		}
		if content[i] != '(' {
			continue
		}
		var cur []byte
		depth := 1
		j := i + 1
		for ; j < len(content) && depth > 0; j++ {
			c := content[j]
			switch {
			case c == '\\' && j+1 < len(content):
				j++
				n := content[j]
				switch {
				case n >= '0' && n <= '7':
					k := j
					for k < len(content) && k < j+3 && content[k] >= '0' && content[k] <= '7' {
						k++
					}
					v, _ := strconv.ParseUint(string(content[j:k]), 8, 8)
					cur = append(cur, byte(v))
					j = k - 1
				case n == 'n':
					cur = append(cur, '\n')
				default:
					cur = append(cur, n)
				}
			case c == '(':
				depth++
				cur = append(cur, c)
			case c == ')':
				depth--
				if depth > 0 {
					cur = append(cur, c)
				}
			default:
				cur = append(cur, c)
			}
		}
		rest := bytes.TrimLeft(content[j:], " ")
		if bytes.HasPrefix(rest, []byte("Tj")) {
			sb.WriteString(decodeWinAnsi(cur))
			sb.WriteByte('\n')
		}
		i = j - 1
	}
	return sb.String()
}

func decodeWinAnsi(b []byte) string {
	rev := map[byte]rune{}
	for r, c := range cp1252 {
		rev[c] = r
	}
	var sb strings.Builder
	for _, c := range b {
		if r, ok := rev[c]; ok {
			sb.WriteRune(r)
		} else {
			sb.WriteRune(rune(c))
		}
	}
	return sb.String()
}

func decodeInfoString(s string) string {
	if strings.HasPrefix(s, "(") {
		return strings.TrimSuffix(strings.TrimPrefix(s, "("), ")")
	}
	raw, err := hex.DecodeString(strings.Trim(s, "<>"))
	if err != nil || len(raw) < 2 || raw[0] != 0xFE || raw[1] != 0xFF {
		return string(raw)
	}
	u := make([]uint16, 0, len(raw)/2)
	for i := 2; i+1 < len(raw); i += 2 {
		u = append(u, uint16(raw[i])<<8|uint16(raw[i+1]))
	}
	return string(utf16.Decode(u))
}
