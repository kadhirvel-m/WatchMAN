// Package problem implements RFC 9457 problem+json errors and typed app errors.
package problem

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
)

// Kind classifies application errors and maps them to HTTP status.
type Kind int

// Error kinds.
const (
	KindInternal Kind = iota
	KindValidation
	KindNotFound
	KindConflict
	KindUnauthorized
	KindForbidden
	KindRateLimited
	KindUnavailable
	KindPaymentRequired
	KindTooLarge
	KindPrecondition
	// KindNotImplemented marks an operation that is in the contract but not implemented yet (501).
	KindNotImplemented
)

// FieldError describes a single invalid field.
type FieldError struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// Error is the typed error returned from use cases.
type Error struct {
	Kind   Kind
	Code   string // machine code, e.g. "camera.invalid_rtsp"
	Detail string
	Fields []FieldError
	Err    error
}

func (e *Error) Error() string {
	if e.Err != nil {
		return fmt.Sprintf("%s: %s: %v", e.Code, e.Detail, e.Err)
	}
	return e.Code + ": " + e.Detail
}

// Unwrap returns the wrapped error.
func (e *Error) Unwrap() error { return e.Err }

// Constructors.
func Validation(code, detail string, fields ...FieldError) *Error {
	return &Error{Kind: KindValidation, Code: code, Detail: detail, Fields: fields}
}
func NotFound(what string) *Error {
	return &Error{Kind: KindNotFound, Code: "not_found", Detail: what + " not found"}
}
func Conflict(code, detail string) *Error {
	return &Error{Kind: KindConflict, Code: code, Detail: detail}
}
func Forbidden(detail string) *Error {
	return &Error{Kind: KindForbidden, Code: "forbidden", Detail: detail}
}
func Unauthorized(detail string) *Error {
	return &Error{Kind: KindUnauthorized, Code: "unauthorized", Detail: detail}
}
func Unavailable(detail string, err error) *Error {
	return &Error{Kind: KindUnavailable, Code: "unavailable", Detail: detail, Err: err}
}
func PaymentRequired(detail string) *Error {
	return &Error{Kind: KindPaymentRequired, Code: "subscription.read_only", Detail: detail}
}

// NotImplemented is returned by contract-first stubs (operation specified, backend pending).
func NotImplemented(op string) *Error {
	return &Error{Kind: KindNotImplemented, Code: "not_implemented", Detail: op + " is specified in contracts/openapi.yaml but not implemented yet"}
}

func Internal(err error) *Error {
	return &Error{Kind: KindInternal, Code: "internal", Detail: "internal error", Err: err}
}

// Status maps a kind to an HTTP status code.
func (k Kind) Status() int {
	switch k {
	case KindValidation:
		return http.StatusUnprocessableEntity
	case KindNotFound:
		return http.StatusNotFound
	case KindConflict:
		return http.StatusConflict
	case KindUnauthorized:
		return http.StatusUnauthorized
	case KindForbidden:
		return http.StatusForbidden
	case KindRateLimited:
		return http.StatusTooManyRequests
	case KindUnavailable:
		return http.StatusServiceUnavailable
	case KindPaymentRequired:
		return http.StatusPaymentRequired
	case KindTooLarge:
		return http.StatusRequestEntityTooLarge
	case KindPrecondition:
		return http.StatusPreconditionFailed
	case KindNotImplemented:
		return http.StatusNotImplemented
	default:
		return http.StatusInternalServerError
	}
}

// Problem is the RFC 9457 body.
type Problem struct {
	Type     string       `json:"type"`
	Title    string       `json:"title"`
	Status   int          `json:"status"`
	Detail   string       `json:"detail,omitempty"`
	Instance string       `json:"instance,omitempty"`
	Code     string       `json:"code,omitempty"`
	TraceID  string       `json:"trace_id,omitempty"`
	Errors   []FieldError `json:"errors,omitempty"`
}

// From converts any error into a Problem. Internal details are never exposed.
func From(err error, instance, traceID string) Problem {
	var e *Error
	if !errors.As(err, &e) {
		e = Internal(err)
	}
	st := e.Kind.Status()
	p := Problem{
		Type:     "https://docs.watchman.in/problems/" + e.Code,
		Title:    http.StatusText(st),
		Status:   st,
		Detail:   e.Detail,
		Instance: instance,
		Code:     e.Code,
		TraceID:  traceID,
		Errors:   e.Fields,
	}
	if e.Kind == KindInternal {
		p.Detail = "an unexpected error occurred"
	}
	return p
}

// Write writes the problem as application/problem+json.
func Write(w http.ResponseWriter, p Problem) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(p.Status)
	_ = json.NewEncoder(w).Encode(p)
}
