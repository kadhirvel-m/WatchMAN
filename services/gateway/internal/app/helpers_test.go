package app_test

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/problem"
)

func statusOf(err error) int {
	var pe *problem.Error
	if errors.As(err, &pe) {
		return pe.Kind.Status()
	}
	return 500
}

func hmacHex(key, body []byte) string {
	m := hmac.New(sha256.New, key)
	m.Write(body)
	return hex.EncodeToString(m.Sum(nil))
}

func domainTarget(tenant string) domain.Target { return domain.Target{TenantID: tenant} }
