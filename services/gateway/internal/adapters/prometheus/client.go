// Package prometheus is a minimal client for the Prometheus HTTP API
// (GET /api/v1/query, instant vectors and scalars) used by the ops capacity
// panel (GPU utilisation from DCGM, NATS consumer pending, DLQ size).
package prometheus

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/ports"
)

// Client queries one Prometheus server.
type Client struct {
	BaseURL string
	HTTP    *http.Client
	// Timeout bounds every query (server-side timeout parameter and client deadline).
	Timeout time.Duration
}

// New returns a client with a short timeout (the panel degrades to "unavailable").
func New(base string) *Client {
	return &Client{BaseURL: strings.TrimSuffix(base, "/"), HTTP: &http.Client{Timeout: 5 * time.Second}, Timeout: 3 * time.Second}
}

type apiResponse struct {
	Status    string `json:"status"`
	ErrorType string `json:"errorType"`
	Error     string `json:"error"`
	Data      struct {
		ResultType string          `json:"resultType"`
		Result     json.RawMessage `json:"result"`
	} `json:"data"`
}

// Query implements ports.MetricsQuerier.
func (c *Client) Query(ctx context.Context, promql string) ([]ports.MetricSample, error) {
	ctx, cancel := context.WithTimeout(ctx, c.Timeout+time.Second)
	defer cancel()
	q := url.Values{"query": {promql}, "timeout": {strconv.Itoa(int(c.Timeout.Seconds())) + "s"}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/api/v1/query?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("prometheus: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, fmt.Errorf("prometheus: %w", err)
	}
	var r apiResponse
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, fmt.Errorf("prometheus: status %d, invalid body", resp.StatusCode)
	}
	if r.Status != "success" {
		return nil, fmt.Errorf("prometheus: %s: %s", r.ErrorType, r.Error)
	}
	switch r.Data.ResultType {
	case "vector":
		var vec []struct {
			Metric map[string]string `json:"metric"`
			Value  [2]any            `json:"value"`
		}
		if err := json.Unmarshal(r.Data.Result, &vec); err != nil {
			return nil, fmt.Errorf("prometheus: vector: %w", err)
		}
		out := make([]ports.MetricSample, 0, len(vec))
		for _, v := range vec {
			f, ok := parseValue(v.Value[1])
			if !ok {
				continue
			}
			out = append(out, ports.MetricSample{Labels: v.Metric, Value: f})
		}
		return out, nil
	case "scalar":
		var sc [2]any
		if err := json.Unmarshal(r.Data.Result, &sc); err != nil {
			return nil, fmt.Errorf("prometheus: scalar: %w", err)
		}
		f, ok := parseValue(sc[1])
		if !ok {
			return nil, nil
		}
		return []ports.MetricSample{{Labels: map[string]string{}, Value: f}}, nil
	}
	return nil, fmt.Errorf("prometheus: unsupported result type %q", r.Data.ResultType)
}

func parseValue(v any) (float64, bool) {
	s, ok := v.(string)
	if !ok {
		return 0, false
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || f != f { // NaN
		return 0, false
	}
	return f, true
}
