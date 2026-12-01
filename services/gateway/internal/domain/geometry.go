package domain

import (
	"fmt"
	"math"
)

// Point is a normalised (0..1) frame coordinate.
type Point [2]float64

// Zone polygon limits.
const (
	MinPolygonPoints = 3
	MaxPolygonPoints = 64
	MinPolygonArea   = 0.0005 // 0.05% of frame — smaller zones are almost always drawing mistakes
)

// ValidatePolygon checks a zone polygon: 3..64 points, each coordinate finite
// and within [0,1], no duplicate consecutive points, non-zero area and no
// self-intersection (simple polygon).
func ValidatePolygon(pts []Point) error {
	n := len(pts)
	if n > 1 && pts[0] == pts[n-1] {
		pts = pts[:n-1] // tolerate explicitly closed rings
		n--
	}
	if n < MinPolygonPoints {
		return fmt.Errorf("polygon needs at least %d points", MinPolygonPoints)
	}
	if n > MaxPolygonPoints {
		return fmt.Errorf("polygon has more than %d points", MaxPolygonPoints)
	}
	for i, p := range pts {
		for _, c := range p {
			if math.IsNaN(c) || math.IsInf(c, 0) || c < 0 || c > 1 {
				return fmt.Errorf("point %d out of range: coordinates must be normalised 0..1", i)
			}
		}
		if p == pts[(i+1)%n] {
			return fmt.Errorf("point %d duplicates the next point", i)
		}
	}
	if a := math.Abs(PolygonArea(pts)); a < MinPolygonArea {
		return fmt.Errorf("polygon area %.5f is too small", a)
	}
	for i := 0; i < n; i++ {
		a1, a2 := pts[i], pts[(i+1)%n]
		for j := i + 1; j < n; j++ {
			// skip adjacent edges (share a vertex)
			if j == i || (j+1)%n == i || (i+1)%n == j {
				continue
			}
			b1, b2 := pts[j], pts[(j+1)%n]
			if segmentsIntersect(a1, a2, b1, b2) {
				return fmt.Errorf("polygon edges %d and %d intersect", i, j)
			}
		}
	}
	return nil
}

// PolygonArea returns the signed shoelace area.
func PolygonArea(pts []Point) float64 {
	var s float64
	for i := range pts {
		j := (i + 1) % len(pts)
		s += pts[i][0]*pts[j][1] - pts[j][0]*pts[i][1]
	}
	return s / 2
}

func orient(a, b, c Point) float64 {
	return (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0])
}

func onSegment(a, b, p Point) bool {
	return math.Min(a[0], b[0]) <= p[0] && p[0] <= math.Max(a[0], b[0]) &&
		math.Min(a[1], b[1]) <= p[1] && p[1] <= math.Max(a[1], b[1])
}

func segmentsIntersect(p1, p2, q1, q2 Point) bool {
	const eps = 1e-12
	d1, d2 := orient(q1, q2, p1), orient(q1, q2, p2)
	d3, d4 := orient(p1, p2, q1), orient(p1, p2, q2)
	if ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps)) {
		return true
	}
	if math.Abs(d1) <= eps && onSegment(q1, q2, p1) {
		return true
	}
	if math.Abs(d2) <= eps && onSegment(q1, q2, p2) {
		return true
	}
	if math.Abs(d3) <= eps && onSegment(p1, p2, q1) {
		return true
	}
	if math.Abs(d4) <= eps && onSegment(p1, p2, q2) {
		return true
	}
	return false
}

// ValidateLine checks a counting line (2 points, normalised, distinct).
func ValidateLine(pts []Point) error {
	if len(pts) != 2 {
		return fmt.Errorf("line needs exactly 2 points")
	}
	for i, p := range pts {
		for _, c := range p {
			if math.IsNaN(c) || c < 0 || c > 1 {
				return fmt.Errorf("point %d out of range", i)
			}
		}
	}
	if pts[0] == pts[1] {
		return fmt.Errorf("line points must differ")
	}
	return nil
}
