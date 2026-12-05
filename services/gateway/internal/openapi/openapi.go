// Package openapi generates contracts/openapi.yaml (OpenAPI 3.1) from the
// gateway's route table and resource registry, so the published contract and
// the request validation share one source.
package openapi

import (
	"bytes"
	"io"
	"log/slog"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/watchman/gateway/internal/adapters/httpapi"
	"github.com/watchman/gateway/internal/adapters/memory"
	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/platform/clock"
	"github.com/watchman/gateway/internal/platform/telemetry"
	"github.com/watchman/gateway/internal/ports"
)

type m = map[string]any

func colSchema(c ports.Col) m {
	switch c.Type {
	case ports.TUUID:
		return m{"type": []any{"string", "null"}, "format": "uuid"}
	case ports.TTime:
		return m{"type": []any{"string", "null"}, "format": "date-time"}
	case ports.TDate:
		return m{"type": []any{"string", "null"}, "format": "date"}
	case ports.TInt, ports.TBigInt:
		return m{"type": []any{"integer", "null"}}
	case ports.TFloat:
		return m{"type": []any{"number", "null"}}
	case ports.TBool:
		return m{"type": []any{"boolean", "null"}}
	case ports.TJSON:
		return m{"type": []any{"object", "array", "string", "number", "boolean", "null"}, "description": "JSON value"}
	case ports.TUUIDArr, ports.TTextArr, ports.TEnumArr:
		return m{"type": []any{"array", "null"}, "items": m{"type": "string"}}
	}
	return m{"type": []any{"string", "null"}}
}

func rowSchema(r *app.Resource) m {
	props := m{}
	hidden := map[string]bool{"credential_secret_id": true, "key_hash": true, "template_ciphertext": true, "nonce": true}
	for _, h := range r.Hidden {
		hidden[h] = true
	}
	for _, c := range r.Table.Cols {
		if !hidden[c.Name] {
			props[c.Name] = colSchema(c)
		}
	}
	if r.Table.Has("credential_secret_id") {
		props["has_credentials"] = m{"type": "boolean", "description": "Credentials are write-only; only their presence is exposed."}
	}
	return m{"type": "object", "properties": props, "description": "Row of " + r.Table.Name}
}

var pathParam = regexp.MustCompile(`\{([a-z_]+)\}`)

func schemaName(res string) string {
	parts := strings.Split(res, "-")
	for i, p := range parts {
		parts[i] = strings.ToUpper(p[:1]) + p[1:]
	}
	return strings.Join(parts, "")
}

// Build returns the OpenAPI document.
func Build() m {
	a := app.New(memory.New(), memory.New(), memory.NewBus(), memory.Signer{}, clock.Real{}, slog.New(slog.NewTextHandler(io.Discard, nil)), telemetry.NewMetrics("wm_openapi"), app.Config{})
	reg := app.NewRegistry()
	srv := httpapi.New(a, reg, &httpapi.JWTVerifier{}, httpapi.Options{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	schemas := m{
		"Problem": m{"type": "object", "description": "RFC 9457 problem details", "required": []any{"type", "title", "status"}, "properties": m{
			"type": m{"type": "string", "format": "uri"}, "title": m{"type": "string"}, "status": m{"type": "integer"}, "detail": m{"type": "string"},
			"instance": m{"type": "string"}, "code": m{"type": "string", "description": "Stable machine-readable error code"}, "trace_id": m{"type": "string"},
			"errors": m{"type": "array", "items": m{"type": "object", "properties": m{"field": m{"type": "string"}, "message": m{"type": "string"}}}}}},
	}
	for _, name := range reg.Names() {
		r := reg.Get(name)
		sn := schemaName(name)
		schemas[sn] = rowSchema(r)
		schemas[sn+"Page"] = m{"type": "object", "required": []any{"items"}, "properties": m{"items": m{"type": "array", "items": m{"$ref": "#/components/schemas/" + sn}},
			"next_cursor": m{"type": "string", "description": "Opaque keyset cursor; absent on the last page"}}}
	}
	errResp := func(desc string) m {
		return m{"description": desc, "content": m{"application/problem+json": m{"schema": m{"$ref": "#/components/schemas/Problem"}}}}
	}
	paths := m{}
	routes := srv.AllRoutes()
	seen := map[string]bool{}
	for _, rt := range routes {
		key := rt.Method + " " + rt.Path
		if seen[key] {
			continue
		}
		seen[key] = true
		p := rt.Path
		if !rt.Public && !rt.Internal {
			p = "/api/v1" + p
		}
		op := m{"operationId": rt.OpID, "summary": rt.Summary, "tags": []any{rt.Tag}}
		if rt.Perm != "" {
			op["description"] = "Requires permission `" + rt.Perm + "` at the target scope."
			op["x-permission"] = rt.Perm
		}
		var params []any
		for _, pm := range pathParam.FindAllStringSubmatch(rt.Path, -1) {
			params = append(params, m{"name": pm[1], "in": "path", "required": true, "schema": m{"type": "string"}})
		}
		qs := append([]string(nil), rt.Query...)
		sort.Strings(qs)
		for _, q := range qs {
			sch := m{"type": "string"}
			if q == "limit" {
				sch = m{"type": "integer", "minimum": 1, "maximum": 200, "default": 50}
			}
			params = append(params, m{"name": q, "in": "query", "required": false, "schema": sch})
		}
		if !rt.Public && !rt.Internal {
			params = append(params, m{"name": "X-WM-Tenant-Id", "in": "header", "required": false, "schema": m{"type": "string", "format": "uuid"},
				"description": "Active tenant (contract v1.1 R7). Becomes the tenant_id filter; a conflicting tenant_id query is 422."})
			if rt.Method == "GET" {
				params = append(params, m{"name": "X-WM-View-As", "in": "header", "required": false, "schema": m{"type": "string"},
					"description": "Support view-as token from POST /admin/impersonations (read-only; staff with platform:impersonate)."})
			}
		}
		if rt.Internal {
			params = append(params, m{"name": "X-WM-Tenant-Id", "in": "header", "required": true, "schema": m{"type": "string", "format": "uuid"}})
			op["security"] = []any{m{"internalBearer": []any{}}}
		}
		if !rt.Public && !rt.Internal && rt.Method == "POST" {
			params = append(params, m{"name": "Idempotency-Key", "in": "header", "required": false, "schema": m{"type": "string", "minLength": 8, "maxLength": 255},
				"description": "Replays the original response for 24 h; 422 if reused with a different body."})
		}
		if rt.Method == "PATCH" {
			params = append(params, m{"name": "If-Match", "in": "header", "required": false, "schema": m{"type": "string"}, "description": "Expected version (ETag) for optimistic concurrency; 412 on mismatch."})
		}
		if rt.Public {
			switch {
			case strings.Contains(rt.Path, "whatsapp") && rt.Method == "POST":
				params = append(params, m{"name": "X-Hub-Signature-256", "in": "header", "required": true, "schema": m{"type": "string"}})
			case strings.Contains(rt.Path, "razorpay"):
				params = append(params, m{"name": "X-Razorpay-Signature", "in": "header", "required": true, "schema": m{"type": "string"}})
			case strings.Contains(rt.Path, "integrations"):
				params = append(params, m{"name": "X-WM-Signature", "in": "header", "required": true, "schema": m{"type": "string"}, "description": "sha256=<hex HMAC-SHA256 of the body>"})
			}
			op["security"] = []any{}
		}
		if len(params) > 0 {
			op["parameters"] = params
		}
		if rt.Request != nil {
			op["requestBody"] = m{"required": true, "content": m{"application/json": m{"schema": rt.Request}}}
		}
		if rt.Upload {
			op["requestBody"] = m{"required": true, "content": m{"text/csv": m{"schema": m{"type": "string"}}}}
		}
		if rt.Multipart != nil {
			content := m{"multipart/form-data": m{"schema": rt.Multipart}}
			if rt.Request != nil {
				content["application/json"] = m{"schema": rt.Request}
			}
			op["requestBody"] = m{"required": true, "content": content}
		}
		status := rt.Status
		if status == 0 {
			status = 200
		}
		var okSchema m
		switch {
		case rt.Resp != nil:
			okSchema = rt.Resp
		case rt.Resource != "" && rt.RespList:
			okSchema = m{"$ref": "#/components/schemas/" + schemaName(rt.Resource) + "Page"}
		case rt.Resource != "":
			okSchema = m{"$ref": "#/components/schemas/" + schemaName(rt.Resource)}
		}
		resps := m{}
		if status == 204 {
			resps["204"] = m{"description": "No content"}
		} else if rt.Path == "/c/{token}" {
			resps["302"] = m{"description": "Redirect to a short-lived signed storage URL"}
			resps["202"] = m{"description": "Clip still processing", "content": m{"application/json": m{"schema": okSchema}}}
		} else if rt.Path == "/webhooks/whatsapp" && rt.Method == "GET" {
			resps["200"] = m{"description": "Echoed hub.challenge", "content": m{"text/plain": m{"schema": m{"type": "string"}}}}
		} else if rt.Binary != "" {
			resps[itoa(status)] = m{"description": "Binary content", "content": m{rt.Binary: m{"schema": m{"type": "string", "format": "binary"}}}}
		} else {
			resps[itoa(status)] = m{"description": "Success", "content": m{"application/json": m{"schema": okSchema}}}
		}
		for code, d := range map[string]string{"401": "Unauthenticated", "403": "Forbidden", "404": "Not found (also returned for other tenants' resources)",
			"409": "Conflict", "413": "Payload too large", "422": "Validation failed", "429": "Rate limited / locked out", "500": "Internal error", "503": "Dependency unavailable"} {
			resps[code] = errResp(d)
		}
		if rt.Method == "PATCH" {
			resps["412"] = errResp("Version mismatch (If-Match)")
		}
		if rt.Stub {
			resps["501"] = errResp("Not implemented yet (contract-first; the gateway enforces auth, permission and tenant scope, then answers 501)")
			op["x-implementation"] = "stub"
			d, _ := op["description"].(string)
			op["description"] = strings.TrimSpace(d + " Contract-first: specified for UI v2, backend pending (answers 501 after authorisation).")
		}
		if rt.Method != "GET" {
			resps["402"] = errResp("Tenant is read-only/paused for non-payment (P11)")
		}
		op["responses"] = resps
		if paths[p] == nil {
			paths[p] = m{}
		}
		paths[p].(m)[strings.ToLower(rt.Method)] = op
	}
	for _, p := range []string{"/healthz", "/readyz", "/metrics"} {
		paths[p] = m{"get": m{"operationId": strings.TrimPrefix(p, "/"), "summary": "Operational endpoint", "tags": []any{"ops"}, "security": []any{},
			"responses": m{"200": m{"description": "OK"}, "503": m{"description": "Not ready"}}}}
	}
	return m{
		"openapi": "3.1.0",
		"info": m{"title": "WatchMAN Gateway API", "version": "1.0.0",
			"description": "Public REST API of WatchMAN (generated from services/gateway; do not edit by hand — run `make openapi`).\n\n" +
				"* Auth: `Authorization: Bearer <Supabase JWT>` (HS256 project secret or JWKS RS256/ES256; aud=authenticated; lifetime ≤ WM_JWT_MAX_TTL; WatchMAN staff require aal2/MFA) or `X-API-Key` (tenant-scoped, hashed, scoped, expiring).\n" +
				"* Errors: RFC 9457 `application/problem+json`. Cross-tenant resources return 404.\n* Pagination: keyset cursor (`cursor`, `limit` ≤ 200).\n" +
				"* Idempotency: `Idempotency-Key` on POST. Optimistic concurrency: `If-Match` with the resource version on PATCH.\n* Time: UTC RFC 3339; reports use Asia/Kolkata periods.",
			"license": m{"name": "Proprietary"}},
		"servers":  []any{m{"url": "https://api.watchman.in", "description": "Production"}, m{"url": "http://localhost:8080", "description": "Local"}},
		"security": []any{m{"bearerAuth": []any{}}, m{"apiKey": []any{}}},
		"tags":     tagList(paths),
		"paths":    paths,
		"components": m{"schemas": schemas, "securitySchemes": m{"bearerAuth": m{"type": "http", "scheme": "bearer", "bearerFormat": "JWT"}, "apiKey": m{"type": "apiKey", "in": "header", "name": "X-API-Key"},
			"internalBearer": m{"type": "http", "scheme": "bearer", "description": "Service-to-service token WM_INTERNAL_API_TOKEN (contract v1.1 R5); /internal/* only, cluster-internal."}}},
	}
}

func tagList(paths m) []any {
	set := map[string]bool{}
	for _, v := range paths {
		for _, op := range v.(m) {
			for _, t := range op.(m)["tags"].([]any) {
				set[t.(string)] = true
			}
		}
	}
	var names []string
	for k := range set {
		names = append(names, k)
	}
	sort.Strings(names)
	out := make([]any, len(names))
	for i, n := range names {
		out[i] = m{"name": n}
	}
	return out
}

func itoa(i int) string { return strconv.Itoa(i) }

// YAML renders the document deterministically.
func YAML() ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteString("# Code generated by services/gateway/cmd/openapi-gen; DO NOT EDIT.\n")
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(Build()); err != nil {
		return nil, err
	}
	return buf.Bytes(), enc.Close()
}
