package prometheus

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestQueryVectorScalarAndErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/query" || r.URL.Query().Get("timeout") == "" {
			w.WriteHeader(404)
			return
		}
		switch r.URL.Query().Get("query") {
		case "up":
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[{"metric":{"gpu":"0"},"value":[1,"87.5"]},{"metric":{"gpu":"1"},"value":[1,"NaN"]}]}}`))
		case "scalar(1)":
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"scalar","result":[1,"1"]}}`))
		case "slow":
			time.Sleep(300 * time.Millisecond)
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
		default:
			w.WriteHeader(400)
			_, _ = w.Write([]byte(`{"status":"error","errorType":"bad_data","error":"parse error"}`))
		}
	}))
	defer srv.Close()
	c := New(srv.URL + "/")
	got, err := c.Query(context.Background(), "up")
	if err != nil || len(got) != 1 || got[0].Value != 87.5 || got[0].Labels["gpu"] != "0" {
		t.Fatalf("%v %v", got, err)
	}
	if s, err := c.Query(context.Background(), "scalar(1)"); err != nil || len(s) != 1 || s[0].Value != 1 {
		t.Fatalf("%v %v", s, err)
	}
	if _, err := c.Query(context.Background(), "bad("); err == nil {
		t.Fatal("error status must error")
	}
	c.Timeout = 0
	c.HTTP.Timeout = 100 * time.Millisecond
	if _, err := c.Query(context.Background(), "slow"); err == nil {
		t.Fatal("timeout must error")
	}
}
