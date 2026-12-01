package app

import (
	"encoding/json"
	"errors"

	"github.com/watchman/gateway/internal/ports"
)

func jsonString(v any) (string, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func asConstraint(err error, target **ports.ConstraintError) bool {
	return errors.As(err, target) && errors.Is(err, ports.ErrConstraint)
}

func jsonMarshal(v any) ([]byte, error)   { return json.Marshal(v) }
func jsonUnmarshal(b []byte, v any) error { return json.Unmarshal(b, v) }
