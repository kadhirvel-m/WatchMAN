// Package envcfg reads WM_* environment variables with validation errors collected.
package envcfg

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

// Reader collects parse errors so all config issues are reported at once.
type Reader struct {
	Lookup func(string) (string, bool)
	errs   []error
}

// New returns a reader backed by os.LookupEnv.
func New() *Reader { return &Reader{Lookup: os.LookupEnv} }

// FromMap returns a reader backed by a map (tests).
func FromMap(m map[string]string) *Reader {
	return &Reader{Lookup: func(k string) (string, bool) { v, ok := m[k]; return v, ok }}
}

func (r *Reader) get(k string) (string, bool) {
	v, ok := r.Lookup(k)
	v = strings.TrimSpace(v)
	return v, ok && v != ""
}

// String returns the value or def.
func (r *Reader) String(k, def string) string {
	if v, ok := r.get(k); ok {
		return v
	}
	return def
}

// Required returns the value or records an error.
func (r *Reader) Required(k string) string {
	v, ok := r.get(k)
	if !ok {
		r.errs = append(r.errs, fmt.Errorf("%s is required", k))
	}
	return v
}

// Int parses an int.
func (r *Reader) Int(k string, def int) int {
	v, ok := r.get(k)
	if !ok {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		r.errs = append(r.errs, fmt.Errorf("%s: invalid int %q", k, v))
		return def
	}
	return n
}

// Float parses a float.
func (r *Reader) Float(k string, def float64) float64 {
	v, ok := r.get(k)
	if !ok {
		return def
	}
	n, err := strconv.ParseFloat(v, 64)
	if err != nil {
		r.errs = append(r.errs, fmt.Errorf("%s: invalid float %q", k, v))
		return def
	}
	return n
}

// Bool parses a bool.
func (r *Reader) Bool(k string, def bool) bool {
	v, ok := r.get(k)
	if !ok {
		return def
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		r.errs = append(r.errs, fmt.Errorf("%s: invalid bool %q", k, v))
		return def
	}
	return b
}

// Duration parses a Go duration.
func (r *Reader) Duration(k string, def time.Duration) time.Duration {
	v, ok := r.get(k)
	if !ok {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		r.errs = append(r.errs, fmt.Errorf("%s: invalid duration %q", k, v))
		return def
	}
	return d
}

// List splits a comma-separated value.
func (r *Reader) List(k string, def []string) []string {
	v, ok := r.get(k)
	if !ok {
		return def
	}
	var out []string
	for _, p := range strings.Split(v, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// Fail records a custom validation error.
func (r *Reader) Fail(format string, a ...any) { r.errs = append(r.errs, fmt.Errorf(format, a...)) }

// Err returns all collected errors joined.
func (r *Reader) Err() error { return errors.Join(r.errs...) }
