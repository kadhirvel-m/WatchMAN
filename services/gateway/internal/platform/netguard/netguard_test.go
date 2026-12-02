package netguard

import (
	"context"
	"errors"
	"net/netip"
	"testing"
)

type fakeResolver map[string][]string

func (f fakeResolver) LookupNetIP(_ context.Context, _, host string) ([]netip.Addr, error) {
	ips, ok := f[host]
	if !ok {
		return nil, errors.New("no such host")
	}
	var out []netip.Addr
	for _, s := range ips {
		out = append(out, netip.MustParseAddr(s))
	}
	return out, nil
}

func TestSA02_CheckAddr(t *testing.T) {
	g := Default()
	for _, bad := range []string{"169.254.169.254", "127.0.0.1", "0.0.0.0", "0.1.2.3", "10.42.0.7", "10.43.0.1", "10.10.10.11",
		"10.10.99.20", "10.199.0.5", "224.0.0.251", "255.255.255.255", "::1", "fe80::1", "::ffff:169.254.169.254", "fd00:ec2::254", "::"} {
		if g.CheckAddr(netip.MustParseAddr(bad)) == nil {
			t.Errorf("%s must be blocked", bad)
		}
	}
	for _, ok := range []string{"10.200.4.2", "192.168.1.108", "10.10.20.50", "172.18.0.4", "49.207.12.1", "2401:4900::1"} {
		if err := g.CheckAddr(netip.MustParseAddr(ok)); err != nil {
			t.Errorf("%s must be allowed: %v", ok, err)
		}
	}
}

func TestSA02_AllowOverridesDenyNotBuiltins(t *testing.T) {
	g, err := New("10.0.0.0/8", "10.200.0.0/16,169.254.0.0/16")
	if err != nil {
		t.Fatal(err)
	}
	if g.CheckAddr(netip.MustParseAddr("10.1.1.1")) == nil {
		t.Error("10.1.1.1 denied by list")
	}
	if g.CheckAddr(netip.MustParseAddr("10.200.1.1")) != nil {
		t.Error("10.200.1.1 allowed by allow list")
	}
	if g.CheckAddr(netip.MustParseAddr("169.254.169.254")) == nil {
		t.Error("metadata stays blocked even if allow-listed")
	}
	if _, err := New("10.0.0.0/99", ""); err == nil {
		t.Error("bad CIDR must fail")
	}
}

func TestSA02_ResolveRejectsMixedAnswersAndRebinding(t *testing.T) {
	g := Default()
	g.Resolver = fakeResolver{
		"dvr.example.in":   {"49.207.1.1"},
		"rebind.example":   {"49.207.1.1", "169.254.169.254"},
		"internal.example": {"10.43.0.10"},
	}
	ctx := context.Background()
	if a, err := g.Resolve(ctx, "dvr.example.in"); err != nil || a.String() != "49.207.1.1" {
		t.Fatalf("public DVR: %v %v", a, err)
	}
	for _, h := range []string{"rebind.example", "internal.example", "nope.example", "[::1]", "169.254.169.254"} {
		if _, err := g.Resolve(ctx, h); err == nil {
			t.Errorf("%s must be refused", h)
		}
	}
}

func TestSA02_CheckLiteral(t *testing.T) {
	g := Default()
	g.Resolver = fakeResolver{"cam.example.in": {"49.207.1.1"}, "evil.example.in": {"127.0.0.1"}}
	ctx := context.Background()
	for _, ok := range []string{"192.168.1.10", "cam.example.in", "ddns-down.example.in", "10.200.0.9"} {
		if err := g.CheckLiteral(ctx, ok); err != nil {
			t.Errorf("%s: %v", ok, err)
		}
	}
	for _, bad := range []string{"localhost", "nats", "nats.watchman.svc", "kubernetes.default.svc.cluster.local", "printer.local",
		"metadata.google.internal", "169.254.169.254", "evil.example.in", "10.42.1.1"} {
		if g.CheckLiteral(ctx, bad) == nil {
			t.Errorf("%s must be refused", bad)
		}
	}
}

func TestHostOfURL(t *testing.T) {
	cases := map[string]string{
		"rtsp://admin:p%40ss@10.1.1.1:554/Streaming/Channels/101": "10.1.1.1",
		"rtsp://cam.example.in/live":                              "cam.example.in",
		"rtsps://[fe80::1]:322/x":                                 "fe80::1",
		"rtsp://10.0.0.5":                                         "10.0.0.5",
	}
	for u, want := range cases {
		if h, ok := HostOfURL(u); !ok || h != want {
			t.Errorf("%s: got %q", u, h)
		}
	}
	if _, ok := HostOfURL("no-scheme"); ok {
		t.Error("no scheme")
	}
}
