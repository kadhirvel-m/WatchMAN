// Package netguard is the outbound-destination (SSRF) policy shared by every
// gateway feature that dials a tenant-supplied host: DVR/NVR probing
// (POST /recorders/test, /recorders/discover) and camera / recorder writes,
// whose hosts the stream-gateway later dials from inside the cluster.
//
// Security audit 2026-12, finding SA-02. The stream-gateway enforces the same
// policy again at connect time (services/stream-gateway/src/dest_guard.rs).
package netguard

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"time"
)

// DefaultDeny are the cluster and office-internal ranges (infra/office/README.md §1):
// k3s pods/services, office server/staff/management VLANs, WireGuard tunnel /32s.
const DefaultDeny = "10.42.0.0/16,10.43.0.0/16,10.10.10.0/24,10.10.30.0/24,10.10.99.0/24,10.199.0.0/16"

// DefaultAllow is the WireGuard per-site routed range; it overrides the deny list.
const DefaultAllow = "10.200.0.0/16"

var awsV6Metadata = netip.MustParseAddr("fd00:ec2::254")

// Guard decides whether an address may be dialled.
type Guard struct {
	Deny     []netip.Prefix
	Allow    []netip.Prefix
	Resolver interface {
		LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error)
	}
	Timeout time.Duration
}

// ParseList parses a comma-separated list of CIDRs.
func ParseList(s string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, p := range strings.Split(s, ",") {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		pfx, err := netip.ParsePrefix(p)
		if err != nil {
			return nil, fmt.Errorf("invalid CIDR %q", p)
		}
		out = append(out, pfx.Masked())
	}
	return out, nil
}

// New builds a guard from deny/allow CIDR lists (empty strings mean none).
func New(deny, allow string) (*Guard, error) {
	d, err := ParseList(deny)
	if err != nil {
		return nil, err
	}
	a, err := ParseList(allow)
	if err != nil {
		return nil, err
	}
	return &Guard{Deny: d, Allow: a, Resolver: net.DefaultResolver, Timeout: 3 * time.Second}, nil
}

// Default returns the guard with the built-in deny/allow lists.
func Default() *Guard {
	g, err := New(DefaultDeny, DefaultAllow)
	if err != nil {
		panic(err)
	}
	return g
}

func alwaysBlocked(a netip.Addr) string {
	a = a.Unmap()
	switch {
	case a.IsLoopback():
		return "loopback"
	case a.IsLinkLocalUnicast() || a.IsLinkLocalMulticast():
		return "link-local / cloud metadata"
	case a.IsUnspecified() || (a.Is4() && a.As4()[0] == 0):
		return "unspecified"
	case a.IsMulticast() || a.IsInterfaceLocalMulticast() || a == netip.AddrFrom4([4]byte{255, 255, 255, 255}):
		return "multicast/broadcast"
	case a == awsV6Metadata:
		return "cloud metadata"
	}
	return ""
}

// CheckAddr returns an error when a may not be dialled.
func (g *Guard) CheckAddr(a netip.Addr) error {
	a = a.Unmap()
	if why := alwaysBlocked(a); why != "" {
		return fmt.Errorf("destination %s is not allowed (%s)", a, why)
	}
	for _, p := range g.Allow {
		if p.Contains(a) {
			return nil
		}
	}
	for _, p := range g.Deny {
		if p.Contains(a) {
			return fmt.Errorf("destination %s is in a blocked internal range", a)
		}
	}
	return nil
}

// Resolve checks host (an IP literal or a DNS name) and returns the address to
// dial. Every resolved address must pass, so a mixed DNS answer is refused;
// callers dial the returned IP (not the name) so DNS rebinding cannot bypass
// the check.
func (g *Guard) Resolve(ctx context.Context, host string) (netip.Addr, error) {
	h := strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(host), "["), "]")
	if a, err := netip.ParseAddr(h); err == nil {
		return a.Unmap(), g.CheckAddr(a)
	}
	timeout := g.Timeout
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	res := g.Resolver
	if res == nil {
		res = net.DefaultResolver
	}
	addrs, err := res.LookupNetIP(ctx, "ip", h)
	if err != nil || len(addrs) == 0 {
		return netip.Addr{}, fmt.Errorf("host %q does not resolve", h)
	}
	for _, a := range addrs {
		if err := g.CheckAddr(a); err != nil {
			return netip.Addr{}, err
		}
	}
	return addrs[0].Unmap(), nil
}

// CheckLiteral validates a host at configuration time: IP literals must pass
// the policy; DNS names must not be bare internal names (no dot, *.local,
// *.internal, *.svc / *.cluster.local) and, when they resolve, every address
// must pass. Unresolvable public names (DDNS that is down) are accepted here;
// the stream-gateway re-checks at connect time.
func (g *Guard) CheckLiteral(ctx context.Context, host string) error {
	h := strings.ToLower(strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(host), "["), "]"))
	if a, err := netip.ParseAddr(h); err == nil {
		return g.CheckAddr(a)
	}
	h = strings.TrimSuffix(h, ".")
	if !strings.Contains(h, ".") || h == "localhost" {
		return fmt.Errorf("host %q must be an IP address or a fully-qualified name", h)
	}
	for _, suf := range []string{".localhost", ".local", ".internal", ".svc", ".cluster.local", ".lan", ".home.arpa"} {
		if strings.HasSuffix(h, suf) {
			return fmt.Errorf("host %q is an internal name", h)
		}
	}
	if _, err := g.Resolve(ctx, h); err != nil && !strings.Contains(err.Error(), "does not resolve") {
		return err
	}
	return nil
}

// HostOfURL extracts the host of an rtsp(s)://[user[:pass]@]host[:port]/path URL.
func HostOfURL(raw string) (string, bool) {
	_, rest, ok := strings.Cut(raw, "://")
	if !ok {
		return "", false
	}
	if i := strings.IndexAny(rest, "/?#"); i >= 0 {
		rest = rest[:i]
	}
	if i := strings.LastIndex(rest, "@"); i >= 0 {
		rest = rest[i+1:]
	}
	if strings.HasPrefix(rest, "[") {
		end := strings.Index(rest, "]")
		if end < 0 {
			return "", false
		}
		return rest[1:end], true
	}
	if h, _, err := net.SplitHostPort(rest); err == nil {
		return h, h != ""
	}
	return rest, rest != ""
}
