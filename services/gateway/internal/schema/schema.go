// Package schema builds JSON Schema (2020-12) documents in Go and validates
// request bodies with santhosh-tekuri/jsonschema. The same documents are
// emitted into contracts/openapi.yaml, so request validation and the published
// contract cannot drift.
package schema

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync/atomic"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"golang.org/x/text/language"
	"golang.org/x/text/message"

	"github.com/watchman/gateway/internal/platform/problem"
)

// S is a JSON Schema node.
type S = map[string]any

// Obj builds an object schema; required lists required props.
func Obj(props S, required ...string) S {
	s := S{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		sort.Strings(required)
		s["required"] = required
	}
	return s
}

// OpenObj is an object allowing extra properties.
func OpenObj() S { return S{"type": "object"} }

// Str is a string with max length.
func Str(max int) S { return S{"type": "string", "maxLength": max} }

// StrMin is a string with min and max length.
func StrMin(min, max int) S { return S{"type": "string", "minLength": min, "maxLength": max} }

// Pattern is a string matching re.
func Pattern(re string) S { return S{"type": "string", "pattern": re} }

// UUID is a uuid string.
func UUID() S {
	return S{"type": "string", "format": "uuid", "pattern": "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"}
}

// Time is an RFC3339 timestamp.
func Time() S { return S{"type": "string", "format": "date-time"} }

// Date is an ISO date.
func Date() S { return S{"type": "string", "format": "date"} }

// Enum is a string enum.
func Enum(vals ...string) S { return S{"type": "string", "enum": vals} }

// Int is an integer range.
func Int(min, max int64) S { return S{"type": "integer", "minimum": min, "maximum": max} }

// Num is a number range.
func Num(min, max float64) S { return S{"type": "number", "minimum": min, "maximum": max} }

// Bool is a boolean.
func Bool() S { return S{"type": "boolean"} }

// Arr is an array of items.
func Arr(items S, max int) S { return S{"type": "array", "items": items, "maxItems": max} }

// Nullable allows null in addition to s.
func Nullable(s S) S { return S{"oneOf": []any{s, S{"type": "null"}}} }

// I18n is {en, ta}.
func I18n(max int) S { return Obj(S{"en": StrMin(1, max), "ta": Str(max)}, "en") }

// Phone is an E.164 phone.
func Phone() S { return Pattern(`^\+[1-9][0-9]{7,14}$`) }

// Email is an email.
func Email() S { return S{"type": "string", "format": "email", "maxLength": 254} }

// Partial makes every property optional and allows null for nullable updates.
func Partial(s S) S {
	out := S{}
	for k, v := range s {
		if k != "required" {
			out[k] = v
		}
	}
	out["minProperties"] = 1
	return out
}

// Validator validates documents against one compiled schema.
type Validator struct {
	sch *jsonschema.Schema
	Doc S
}

var (
	seq     atomic.Int64
	printer = message.NewPrinter(language.English)
)

// Compile compiles a schema document.
func Compile(doc S) (*Validator, error) {
	b, err := json.Marshal(doc)
	if err != nil {
		return nil, err
	}
	v, err := jsonschema.UnmarshalJSON(bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	c := jsonschema.NewCompiler()
	c.AssertFormat()
	url := fmt.Sprintf("mem://schema/%d.json", seq.Add(1))
	if err := c.AddResource(url, v); err != nil {
		return nil, err
	}
	sch, err := c.Compile(url)
	if err != nil {
		return nil, err
	}
	return &Validator{sch: sch, Doc: doc}, nil
}

// MustCompile panics on invalid schemas (programming error; covered by tests).
func MustCompile(doc S) *Validator {
	v, err := Compile(doc)
	if err != nil {
		panic(err)
	}
	return v
}

// ValidateJSON validates raw JSON bytes and decodes them into a generic map.
func (v *Validator) ValidateJSON(raw []byte) (map[string]any, error) {
	inst, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return nil, problem.Validation("invalid_json", "request body is not valid JSON")
	}
	if err := v.sch.Validate(inst); err != nil {
		return nil, toProblem(err)
	}
	m, ok := inst.(map[string]any)
	if !ok {
		return nil, problem.Validation("invalid_body", "request body must be a JSON object")
	}
	return normalizeNumbers(m).(map[string]any), nil
}

// ValidateValue validates an already-decoded value.
func (v *Validator) ValidateValue(val any) error {
	b, err := json.Marshal(val)
	if err != nil {
		return problem.Validation("invalid_body", err.Error())
	}
	inst, err := jsonschema.UnmarshalJSON(bytes.NewReader(b))
	if err != nil {
		return problem.Validation("invalid_body", err.Error())
	}
	if err := v.sch.Validate(inst); err != nil {
		return toProblem(err)
	}
	return nil
}

func normalizeNumbers(v any) any {
	switch x := v.(type) {
	case json.Number:
		if i, err := x.Int64(); err == nil {
			return float64(i)
		}
		f, _ := x.Float64()
		return f
	case map[string]any:
		for k, e := range x {
			x[k] = normalizeNumbers(e)
		}
		return x
	case []any:
		for i, e := range x {
			x[i] = normalizeNumbers(e)
		}
		return x
	}
	return v
}

func toProblem(err error) error {
	var ve *jsonschema.ValidationError
	if !errors.As(err, &ve) {
		return problem.Validation("invalid_body", "request body failed validation")
	}
	var fields []problem.FieldError
	var walk func(e *jsonschema.ValidationError)
	walk = func(e *jsonschema.ValidationError) {
		if len(e.Causes) == 0 {
			loc := strings.Join(e.InstanceLocation, ".")
			if loc == "" {
				loc = "(body)"
			}
			msg := e.ErrorKind.LocalizedString(printer)
			fields = append(fields, problem.FieldError{Field: loc, Message: msg})
			return
		}
		for _, c := range e.Causes {
			walk(c)
		}
	}
	walk(ve)
	if len(fields) > 20 {
		fields = fields[:20]
	}
	return problem.Validation("invalid_body", "request body failed validation", fields...)
}
