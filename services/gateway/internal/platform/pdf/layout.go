package pdf

// Layout is a simple top-to-bottom flow on A4 pages with automatic page breaks.
type Layout struct {
	D      *Doc
	Left   float64
	Right  float64
	Top    float64
	Bottom float64
	Y      float64
	// Footer is drawn on every page when the layout is finished (page, total).
	Footer func(d *Doc, page, total int)
	pageAt []int
}

// Align is a table column alignment.
type Align int

// Alignments.
const (
	AlignLeft Align = iota
	AlignRight
)

// Column describes one table column; Width is a fraction of the usable width.
type Column struct {
	Title string
	Width float64
	Align Align
	Font  Font
}

// NewLayout returns a layout with 40 pt margins.
func NewLayout(d *Doc) *Layout {
	return &Layout{D: d, Left: 40, Right: PageWidth - 40, Top: 48, Bottom: PageHeight - 56, Y: 48}
}

// Width is the usable line width.
func (l *Layout) Width() float64 { return l.Right - l.Left }

// Ensure starts a new page unless h points still fit.
func (l *Layout) Ensure(h float64) bool {
	if l.Y+h <= l.Bottom {
		return false
	}
	l.D.AddPage()
	l.Y = l.Top
	return true
}

// Gap adds vertical space.
func (l *Layout) Gap(h float64) { l.Y += h }

// Rule draws a horizontal line across the usable width.
func (l *Layout) Rule() {
	l.Ensure(8)
	l.D.Line(l.Left, l.Y, l.Right, l.Y, 0.6)
	l.Y += 8
}

// Heading draws a bold line of text.
func (l *Layout) Heading(s string, size float64) {
	l.Para(s, size, Bold)
	l.Y += size * 0.3
}

// Para draws wrapped text.
func (l *Layout) Para(s string, size float64, f Font) {
	lh := size * 1.35
	for _, line := range Wrap(s, l.Width(), size, f) {
		l.Ensure(lh)
		l.Y += size
		l.D.Text(l.Left, l.Y, size, f, line)
		l.Y += lh - size
	}
}

// KV draws label/value pairs (label in bold, value wrapped in the remaining width).
func (l *Layout) KV(pairs [][2]string, labelWidth, size float64) {
	lh := size * 1.35
	for _, p := range pairs {
		lines := Wrap(p[1], l.Width()-labelWidth, size, valueFont(p[1]))
		if len(lines) == 0 {
			lines = []string{""}
		}
		l.Ensure(lh * float64(len(lines)))
		l.Y += size
		l.D.Text(l.Left, l.Y, size, Bold, p[0])
		for i, line := range lines {
			if i > 0 {
				l.Y += lh
			}
			l.D.Text(l.Left+labelWidth, l.Y, size, valueFont(p[1]), line)
		}
		l.Y += lh - size
	}
}

// valueFont renders hex digests in the monospace font.
func valueFont(s string) Font {
	if len(s) >= 40 && isHexish(s) {
		return Mono
	}
	return Regular
}

func isHexish(s string) bool {
	for _, c := range s {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F' || c == ':' || c == '-') {
			return false
		}
	}
	return true
}

// Table draws a bordered table; the header row repeats after a page break.
func (l *Layout) Table(cols []Column, rows [][]string, size float64) {
	lh := size * 1.3
	pad := 3.0
	widths := make([]float64, len(cols))
	for i, c := range cols {
		widths[i] = c.Width * l.Width()
	}
	header := func() {
		h := lh + 2*pad
		l.Ensure(h)
		l.D.Rect(l.Left, l.Y, l.Width(), h, 0.9)
		x := l.Left
		for i, c := range cols {
			l.cell(x, l.Y+pad+size, widths[i], c.Align, Bold, size, c.Title)
			x += widths[i]
		}
		l.Y += h
		l.D.Line(l.Left, l.Y, l.Right, l.Y, 0.5)
	}
	header()
	for _, r := range rows {
		cellLines := make([][]string, len(cols))
		maxLines := 1
		for i := range cols {
			v := ""
			if i < len(r) {
				v = r[i]
			}
			cellLines[i] = Wrap(v, widths[i]-2*pad, size, cols[i].Font)
			if len(cellLines[i]) > maxLines {
				maxLines = len(cellLines[i])
			}
		}
		h := float64(maxLines)*lh + 2*pad
		if l.Ensure(h) {
			header()
		}
		x := l.Left
		for i, c := range cols {
			for j, line := range cellLines[i] {
				l.cell(x, l.Y+pad+size+float64(j)*lh, widths[i], c.Align, c.Font, size, line)
			}
			x += widths[i]
		}
		l.Y += h
		l.D.Line(l.Left, l.Y, l.Right, l.Y, 0.3)
	}
	l.Y += 6
}

func (l *Layout) cell(x, y, w float64, a Align, f Font, size float64, s string) {
	if a == AlignRight {
		l.D.TextRight(x+w-3, y, size, f, s)
		return
	}
	l.D.Text(x+3, y, size, f, s)
}

// Finish draws footers on every page.
func (l *Layout) Finish() {
	if l.Footer == nil {
		return
	}
	pages := l.D.pages
	cur := l.D.cur
	for i, p := range pages {
		l.D.cur = p
		l.Footer(l.D, i+1, len(pages))
	}
	l.D.cur = cur
}
