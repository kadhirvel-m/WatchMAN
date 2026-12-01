// Package ids generates RFC 9562 UUIDs (v4 and time-ordered v7) without external deps.
package ids

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"regexp"
	"strings"
	"sync"
	"time"
)

var uuidRe = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// Valid reports whether s is a canonical textual UUID.
func Valid(s string) bool { return uuidRe.MatchString(s) }

// ErrInvalid is returned by Parse for malformed UUIDs.
var ErrInvalid = errors.New("invalid uuid")

// Normalize lower-cases a UUID after validating it.
func Normalize(s string) (string, error) {
	if !Valid(s) {
		return "", ErrInvalid
	}
	return strings.ToLower(s), nil
}

func format(b [16]byte) string {
	var buf [36]byte
	hex.Encode(buf[0:8], b[0:4])
	buf[8] = '-'
	hex.Encode(buf[9:13], b[4:6])
	buf[13] = '-'
	hex.Encode(buf[14:18], b[6:8])
	buf[18] = '-'
	hex.Encode(buf[19:23], b[8:10])
	buf[23] = '-'
	hex.Encode(buf[24:], b[10:])
	return string(buf[:])
}

// NewV4 returns a random UUIDv4.
func NewV4() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("ids: crypto/rand failed: " + err.Error())
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return format(b)
}

var (
	v7mu   sync.Mutex
	v7last int64
	v7seq  uint16
)

// NewV7 returns a time-ordered UUIDv7 (monotonic within the process).
func NewV7() string { return NewV7At(time.Now()) }

// NewV7At returns a UUIDv7 for the given time.
func NewV7At(t time.Time) string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("ids: crypto/rand failed: " + err.Error())
	}
	ms := t.UnixMilli()
	v7mu.Lock()
	if ms <= v7last {
		ms = v7last
		v7seq++
		if v7seq > 0x0fff {
			ms++
			v7seq = 0
		}
	} else {
		v7seq = uint16(b[6])<<4 | uint16(b[7]>>4)
		v7seq &= 0x07ff
	}
	v7last = ms
	seq := v7seq
	v7mu.Unlock()
	b[0] = byte(ms >> 40)
	b[1] = byte(ms >> 32)
	b[2] = byte(ms >> 24)
	b[3] = byte(ms >> 16)
	b[4] = byte(ms >> 8)
	b[5] = byte(ms)
	b[6] = 0x70 | byte(seq>>8)
	b[7] = byte(seq)
	b[8] = (b[8] & 0x3f) | 0x80
	return format(b)
}
