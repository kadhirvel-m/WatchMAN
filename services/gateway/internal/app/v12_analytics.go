package app

// Analytics aggregates of contract v1.2 (UI v2 dashboards and the backlog
// analytics screens). Buckets are Asia/Kolkata calendar hours / days / ISO
// weeks; ranges are capped at 93 days; every query is tenant-scoped from the
// auth context and narrowed to the caller's sites.

import (
	"context"
	"math"
	"sort"
	"time"

	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

const (
	analyticsMaxSpan = 93 * 24 * time.Hour
	analyticsMaxRows = 50000
)

type anaScope struct {
	tenant   string
	sites    []string // nil = every site of the tenant
	from, to time.Time
	bucket   string
}

func (a *App) analyticsScope(ctx context.Context, r Req, perm string) (*anaScope, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, perm)
	if err != nil {
		return nil, err
	}
	from, to, err := a.parseRange(r.Q["from"], r.Q["to"], 7*24*time.Hour, analyticsMaxSpan)
	if err != nil {
		return nil, err
	}
	s := &anaScope{tenant: tenantID, sites: sites, from: from, to: to, bucket: r.Q["bucket"]}
	if s.bucket == "" {
		s.bucket = "day"
		if to.Sub(from) <= 48*time.Hour {
			s.bucket = "hour"
		}
	}
	if s.bucket != "hour" && s.bucket != "day" && s.bucket != "week" {
		return nil, problem.Validation("bucket", "bucket must be hour, day or week")
	}
	if s.bucket == "hour" && to.Sub(from) > 14*24*time.Hour {
		return nil, problem.Validation("bucket", "hourly buckets may span at most 14 days")
	}
	if site := r.Q["site_id"]; site != "" {
		row, err := a.siteFor(ctx, site, perm)
		if err != nil || row.Str("tenant_id") != tenantID {
			return nil, problem.NotFound("site")
		}
		s.sites = []string{row.Str("id")}
	}
	return s, nil
}

func (s *anaScope) head() map[string]any {
	return map[string]any{"tenant_id": s.tenant, "from": s.from, "to": s.to, "timezone": "Asia/Kolkata"}
}

func (s *anaScope) query(t *ports.Table, timeCol string, f ...ports.Filter) ports.Query {
	q := tq(t, s.tenant, s.sites, append(rangeFilters(timeCol, s.from, s.to), f...)...)
	q.Limit = analyticsMaxRows
	return q
}

// bucketStart truncates t to the IST bucket start (weeks start on Monday).
func bucketStart(t time.Time, bucket string) time.Time {
	l := t.In(IST)
	switch bucket {
	case "hour":
		return time.Date(l.Year(), l.Month(), l.Day(), l.Hour(), 0, 0, 0, IST).UTC()
	case "week":
		d := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, IST)
		wd := (int(d.Weekday()) + 6) % 7
		return d.AddDate(0, 0, -wd).UTC()
	}
	return time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, IST).UTC()
}

func nextBucket(t time.Time, bucket string) time.Time {
	switch bucket {
	case "hour":
		return t.Add(time.Hour)
	case "week":
		return t.In(IST).AddDate(0, 0, 7).UTC()
	}
	return t.In(IST).AddDate(0, 0, 1).UTC()
}

// bucketStarts lists every bucket of the range (so charts get explicit zeros).
func (s *anaScope) bucketStarts() []time.Time {
	var out []time.Time
	for b := bucketStart(s.from, s.bucket); b.Before(s.to) && len(out) < 3000; b = nextBucket(b, s.bucket) {
		out = append(out, b)
	}
	return out
}

func percentile(v []float64, p float64) any {
	if len(v) == 0 {
		return nil
	}
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	idx := int(math.Ceil(p*float64(len(s)))) - 1
	if idx < 0 {
		idx = 0
	}
	return math.Round(s[idx]*10) / 10
}


func ratio(n, d int64) any {
	if d == 0 {
		return nil
	}
	return math.Round(float64(n)/float64(d)*1000) / 1000
}

func (a *App) siteNames(ctx context.Context, tenantID string, sites []string) (map[string]string, error) {
	q := tq(tables.Sites, tenantID, nil)
	if sites != nil {
		q.Filters = append(q.Filters, ports.Filter{Col: "id", Op: ports.OpIn, Val: sites})
	}
	q.Limit = 5000
	rows, err := a.Store.Find(ctx, tables.Sites, q)
	if err != nil {
		return nil, a.StoreErr(err, "sites")
	}
	out := map[string]string{}
	for _, r := range rows {
		out[r.Str("id")] = r.Str("name")
	}
	return out, nil
}

func (a *App) cameraNames(ctx context.Context, tenantID string, sites []string) (map[string]ports.Row, error) {
	q := tq(tables.Cameras, tenantID, sites)
	q.Limit = 10000
	rows, err := a.Store.Find(ctx, tables.Cameras, q)
	if err != nil {
		return nil, a.StoreErr(err, "cameras")
	}
	out := map[string]ports.Row{}
	for _, r := range rows {
		out[r.Str("id")] = r
	}
	return out, nil
}

func (a *App) alertsIn(ctx context.Context, s *anaScope, f ...ports.Filter) ([]ports.Row, error) {
	f = append(f, ports.Filter{Col: "suppressed_reason", Op: ports.OpIsNull}, ports.Filter{Col: "is_shadow", Op: ports.OpEq, Val: false})
	rows, err := a.Store.Find(ctx, tables.Alerts, s.query(tables.Alerts, "created_at", f...))
	if err != nil {
		return nil, a.StoreErr(err, "alerts")
	}
	return rows, nil
}

// falseAlarms returns the alert ids acknowledged as false alarms.
func (a *App) ackActions(ctx context.Context, tenantID string, from, to time.Time) (map[string]string, error) {
	rows, err := a.Store.Find(ctx, tables.AlertAcks, ports.Query{TenantIDs: []string{tenantID}, Filters: rangeFilters("at", from, to.Add(7*24*time.Hour)), Limit: analyticsMaxRows})
	if err != nil {
		return nil, a.StoreErr(err, "alert acks")
	}
	out := map[string]string{}
	for _, r := range rows {
		act := r.Str("action")
		if cur := out[r.Str("alert_id")]; cur == "false_alarm" || cur == "real_incident" {
			continue
		}
		out[r.Str("alert_id")] = act
	}
	return out, nil
}

func ackSeconds(al ports.Row) (float64, bool) {
	c, k := al.Time("created_at"), al.Time("acknowledged_at")
	if c == nil || k == nil || k.Before(*c) {
		return 0, false
	}
	return k.Sub(*c).Seconds(), true
}

func optFilters(r Req, cols ...string) []ports.Filter {
	var out []ports.Filter
	for _, c := range cols {
		if v := r.Q[c]; v != "" {
			out = append(out, ports.Filter{Col: c, Op: ports.OpEq, Val: v})
		}
	}
	return out
}

// AlertTimeseries is GET /analytics/alerts/timeseries.
func (a *App) AlertTimeseries(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.analyticsScope(ctx, r, "alert:read")
	if err != nil {
		return nil, err
	}
	groupBy := r.Q["group_by"]
	if groupBy == "" {
		groupBy = "severity"
	}
	if groupBy != "severity" && groupBy != "rule" && groupBy != "site" && groupBy != "camera" {
		return nil, problem.Validation("group_by", "group_by must be severity, rule, site or camera")
	}
	if _, err := uuidParam("camera_id", r.Q["camera_id"]); err != nil {
		return nil, err
	}
	alerts, err := a.alertsIn(ctx, s, optFilters(r, "camera_id", "severity")...)
	if err != nil {
		return nil, err
	}
	acks, err := a.ackActions(ctx, s.tenant, s.from, s.to)
	if err != nil {
		return nil, err
	}
	key := func(al ports.Row) string {
		switch groupBy {
		case "rule":
			return al.Str("rule_id")
		case "site":
			return al.Str("site_id")
		case "camera":
			return al.Str("camera_id")
		}
		return al.Str("severity")
	}
	type acc struct {
		total, fa, ack int64
		counts         map[string]int64
		ackS           []float64
	}
	newAcc := func() *acc { return &acc{counts: map[string]int64{}} }
	byBucket, total, groups := map[time.Time]*acc{}, newAcc(), map[string]bool{}
	for _, al := range alerts {
		b := bucketStart(*al.Time("created_at"), s.bucket)
		x := byBucket[b]
		if x == nil {
			x = newAcc()
			byBucket[b] = x
		}
		k := key(al)
		groups[k] = true
		for _, y := range []*acc{x, total} {
			y.total++
			y.counts[k]++
			if acks[al.Str("id")] == "false_alarm" {
				y.fa++
			}
			if sec, ok := ackSeconds(al); ok {
				y.ack++
				y.ackS = append(y.ackS, sec)
			}
		}
	}
	view := func(x *acc) map[string]any {
		return map[string]any{"total": x.total, "counts": x.counts, "false_alarms": x.fa, "acknowledged": x.ack, "median_ack_seconds": percentile(x.ackS, 0.5)}
	}
	buckets := []map[string]any{}
	for _, b := range s.bucketStarts() {
		x := byBucket[b]
		if x == nil {
			x = newAcc()
		}
		v := view(x)
		v["start"] = b
		buckets = append(buckets, v)
	}
	labels := map[string]string{}
	switch groupBy {
	case "site":
		labels, err = a.siteNames(ctx, s.tenant, s.sites)
	case "camera":
		var cams map[string]ports.Row
		cams, err = a.cameraNames(ctx, s.tenant, s.sites)
		for id, c := range cams {
			labels[id] = c.Str("name")
		}
	}
	if err != nil {
		return nil, err
	}
	gl := []map[string]any{}
	for _, k := range sortedKeys(groups) {
		g := map[string]any{"key": k, "label": nil}
		if l, ok := labels[k]; ok {
			g["label"] = l
		}
		gl = append(gl, g)
	}
	out := s.head()
	out["bucket"], out["group_by"], out["groups"], out["buckets"], out["totals"] = s.bucket, groupBy, gl, buckets, view(total)
	return out, nil
}

// AlertHeatmap is GET /analytics/alerts/heatmap (weekday × hour, IST).
func (a *App) AlertHeatmap(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.analyticsScope(ctx, r, "alert:read")
	if err != nil {
		return nil, err
	}
	if _, err := uuidParam("camera_id", r.Q["camera_id"]); err != nil {
		return nil, err
	}
	alerts, err := a.alertsIn(ctx, s, optFilters(r, "camera_id", "severity")...)
	if err != nil {
		return nil, err
	}
	type cell struct {
		n   int64
		sev map[string]int64
	}
	var grid [7][24]*cell
	var max int64
	for _, al := range alerts {
		l := al.Time("created_at").In(IST)
		wd, h := (int(l.Weekday())+6)%7, l.Hour()
		c := grid[wd][h]
		if c == nil {
			c = &cell{sev: map[string]int64{}}
			grid[wd][h] = c
		}
		c.n++
		c.sev[al.Str("severity")]++
		if c.n > max {
			max = c.n
		}
	}
	cells := []map[string]any{}
	for wd := 0; wd < 7; wd++ {
		for h := 0; h < 24; h++ {
			c := grid[wd][h]
			if c == nil {
				c = &cell{sev: map[string]int64{}}
			}
			cells = append(cells, map[string]any{"weekday": wd, "hour": h, "count": c.n, "by_severity": c.sev})
		}
	}
	out := s.head()
	out["max"], out["cells"] = max, cells
	return out, nil
}

// zoneMetrics loads zone_metrics rows of kind in the scope.
func (a *App) zoneMetrics(ctx context.Context, s *anaScope, kind string) ([]ports.Row, error) {
	rows, err := a.Store.Find(ctx, tables.ZoneMetrics, s.query(tables.ZoneMetrics, "bucket_start", ports.Filter{Col: "kind", Op: ports.OpEq, Val: kind}))
	if err != nil {
		return nil, a.StoreErr(err, "zone metrics")
	}
	return rows, nil
}

// Footfall is GET /analytics/footfall (zone_metrics footfall + ERP bills).
func (a *App) Footfall(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.analyticsScope(ctx, r, "report:read")
	if err != nil {
		return nil, err
	}
	names, err := a.siteNames(ctx, s.tenant, s.sites)
	if err != nil {
		return nil, err
	}
	metrics, err := a.zoneMetrics(ctx, s, "footfall")
	if err != nil {
		return nil, err
	}
	bills, err := a.Store.Find(ctx, tables.ErpRecords, s.query(tables.ErpRecords, "occurred_at", ports.Filter{Col: "record_type", Op: ports.OpIn, Val: []string{"bill", "invoice", "sale"}}))
	if err != nil {
		return nil, a.StoreErr(err, "erp records")
	}
	type acc struct{ in, out, peak, bills int64 }
	type key struct {
		b    time.Time
		site string
	}
	byKey, hours := map[key]*acc{}, map[int]int64{}
	get := func(k key) *acc {
		x := byKey[k]
		if x == nil {
			x = &acc{}
			byKey[k] = x
		}
		return x
	}
	var tin, tout, tbills int64
	for _, m := range metrics {
		t := *m.Time("bucket_start")
		x := get(key{bucketStart(t, s.bucket), m.Str("site_id")})
		x.in += m.Int("entries")
		x.out += m.Int("exits")
		if c := m.Int("max_count"); c > x.peak {
			x.peak = c
		}
		tin += m.Int("entries")
		tout += m.Int("exits")
		hours[t.In(IST).Hour()] += m.Int("entries")
	}
	for _, b := range bills {
		get(key{bucketStart(*b.Time("occurred_at"), s.bucket), b.Str("site_id")}).bills++
		tbills++
	}
	sites := []map[string]any{}
	for _, id := range sortedKeys(boolSet(mapKeysStr(names))) {
		sites = append(sites, map[string]any{"site_id": id, "name": names[id]})
	}
	buckets := []map[string]any{}
	for _, b := range s.bucketStarts() {
		for _, st := range sites {
			x := byKey[key{b, st["site_id"].(string)}]
			if x == nil {
				x = &acc{}
			}
			buckets = append(buckets, map[string]any{"start": b, "site_id": st["site_id"], "entries": x.in, "exits": x.out, "peak_occupancy": x.peak,
				"bills": x.bills, "conversion_rate": ratio(x.bills, x.in)})
		}
	}
	var peakHour any
	var best int64
	for h, n := range hours {
		if n > best {
			best, peakHour = n, h
		}
	}
	out := s.head()
	out["bucket"], out["sites"], out["buckets"] = s.bucket, sites, buckets
	out["totals"] = map[string]any{"entries": tin, "exits": tout, "bills": tbills, "conversion_rate": ratio(tbills, tin), "peak_hour": peakHour}
	return out, nil
}

func boolSet(ks []string) map[string]bool {
	m := map[string]bool{}
	for _, k := range ks {
		m[k] = true
	}
	return m
}

func mapKeysStr(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

// ResponseTimes is GET /analytics/response-times.
func (a *App) ResponseTimes(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.analyticsScope(ctx, r, "alert:read")
	if err != nil {
		return nil, err
	}
	groupBy := r.Q["group_by"]
	if groupBy == "" {
		groupBy = "severity"
	}
	if groupBy != "severity" && groupBy != "site" && groupBy != "user" {
		return nil, problem.Validation("group_by", "group_by must be severity, site or user")
	}
	alerts, err := a.alertsIn(ctx, s)
	if err != nil {
		return nil, err
	}
	type acc struct {
		n, ack, esc int64
		ackS, resS  []float64
	}
	view := func(x *acc) map[string]any {
		return map[string]any{"alerts": x.n, "acknowledged": x.ack, "escalated": x.esc, "p50_ack_seconds": percentile(x.ackS, 0.5),
			"p90_ack_seconds": percentile(x.ackS, 0.9), "p50_resolve_seconds": percentile(x.resS, 0.5)}
	}
	byB, byG, tot := map[time.Time]*acc{}, map[string]*acc{}, &acc{}
	for _, al := range alerts {
		b := bucketStart(*al.Time("created_at"), s.bucket)
		var g string
		switch groupBy {
		case "site":
			g = al.Str("site_id")
		case "user":
			g = al.Str("acknowledged_by")
			if g == "" {
				g = "unacknowledged"
			}
		default:
			g = al.Str("severity")
		}
		if byB[b] == nil {
			byB[b] = &acc{}
		}
		if byG[g] == nil {
			byG[g] = &acc{}
		}
		for _, x := range []*acc{byB[b], byG[g], tot} {
			x.n++
			if sec, ok := ackSeconds(al); ok {
				x.ack++
				x.ackS = append(x.ackS, sec)
			}
			if al.Int("escalation_level") > 0 || al.Str("status") == "escalated" {
				x.esc++
			}
			if c, rs := al.Time("created_at"), al.Time("resolved_at"); rs != nil && !rs.Before(*c) {
				x.resS = append(x.resS, rs.Sub(*c).Seconds())
			}
		}
	}
	buckets := []map[string]any{}
	for _, b := range s.bucketStarts() {
		x := byB[b]
		if x == nil {
			x = &acc{}
		}
		v := view(x)
		v["start"] = b
		buckets = append(buckets, v)
	}
	labels := map[string]string{}
	switch groupBy {
	case "site":
		if labels, err = a.siteNames(ctx, s.tenant, s.sites); err != nil {
			return nil, err
		}
	case "user":
		var rows []ports.Row
		for k := range byG {
			if k != "unacknowledged" {
				rows = append(rows, ports.Row{"u": k})
			}
		}
		labels = a.profileNames(ctx, rows, "u")
	}
	groups := []map[string]any{}
	gk := make([]string, 0, len(byG))
	for k := range byG {
		gk = append(gk, k)
	}
	sort.Strings(gk)
	for _, k := range gk {
		v := view(byG[k])
		v["key"], v["label"] = k, nil
		if l, ok := labels[k]; ok && l != "" {
			v["label"] = l
		}
		groups = append(groups, v)
	}
	out := s.head()
	out["bucket"], out["group_by"], out["buckets"], out["groups"], out["totals"] = s.bucket, groupBy, buckets, groups, view(tot)
	return out, nil
}

// CameraUptime is GET /analytics/cameras/uptime (camera_status_changes).
func (a *App) CameraUptime(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.analyticsScope(ctx, r, "camera:read")
	if err != nil {
		return nil, err
	}
	cams, err := a.cameraNames(ctx, s.tenant, s.sites)
	if err != nil {
		return nil, err
	}
	q := tq(tables.CameraStatusChanges, s.tenant, s.sites, ports.Filter{Col: "changed_at", Op: ports.OpLt, Val: s.to})
	q.OrderBy, q.Limit = []ports.Order{{Col: "changed_at"}}, analyticsMaxRows
	changes, err := a.Store.Find(ctx, tables.CameraStatusChanges, q)
	if err != nil {
		return nil, a.StoreErr(err, "camera status changes")
	}
	byCam := map[string][]ports.Row{}
	for _, c := range changes {
		byCam[c.Str("camera_id")] = append(byCam[c.Str("camera_id")], c)
	}
	days := []time.Time{}
	for d := bucketStart(s.from, "day"); d.Before(s.to); d = nextBucket(d, "day") {
		days = append(days, d)
	}
	ids := make([]string, 0, len(cams))
	for id := range cams {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	var fleetUp, fleetTotal float64
	out := []map[string]any{}
	for _, id := range ids {
		c := cams[id]
		if c["deleted_at"] != nil {
			continue
		}
		// offline intervals: status not in (online, degraded) from a change until the next change.
		type iv struct{ a, b time.Time }
		var offline []iv
		var outages int64
		up := true
		var since time.Time
		if created := c.Time("created_at"); created != nil && created.After(s.from) {
			since = *created
		} else {
			since = s.from
		}
		curOff, offStart := false, time.Time{}
		for _, ch := range byCam[id] {
			t := *ch.Time("changed_at")
			st := ch.Str("to_status")
			isUp := st == "online" || st == "degraded"
			if t.Before(s.from) {
				up = isUp
				continue
			}
			if !curOff && !up {
				curOff, offStart = true, s.from
			}
			if curOff && isUp {
				offline = append(offline, iv{offStart, t})
				curOff = false
			} else if !curOff && !isUp {
				curOff, offStart = true, t
				outages++
			}
			up = isUp
		}
		if !curOff && !up {
			curOff, offStart = true, s.from
		}
		if curOff {
			offline = append(offline, iv{offStart, s.to})
		}
		overlap := func(x, y time.Time) float64 {
			var sum float64
			for _, o := range offline {
				a0, b0 := o.a, o.b
				if a0.Before(x) {
					a0 = x
				}
				if b0.After(y) {
					b0 = y
				}
				if b0.After(a0) {
					sum += b0.Sub(a0).Seconds()
				}
			}
			return sum
		}
		span := s.to.Sub(since).Seconds()
		off := overlap(since, s.to)
		var pct any
		if span > 0 {
			pct = round1(100 * (span - off) / span)
			fleetUp += span - off
			fleetTotal += span
		}
		daily := []map[string]any{}
		for _, d := range days {
			e := nextBucket(d, "day")
			d0 := d
			if d0.Before(since) {
				d0 = since
			}
			if e.After(s.to) {
				e = s.to
			}
			var dp any
			if e.After(d0) {
				tot := e.Sub(d0).Seconds()
				dp = round1(100 * (tot - overlap(d0, e)) / tot)
			}
			daily = append(daily, map[string]any{"date": d.In(IST).Format("2006-01-02"), "uptime_pct": dp})
		}
		out = append(out, map[string]any{"camera_id": id, "site_id": c.Str("site_id"), "name": c.Str("name"), "status": c.Str("status"), "uptime_pct": pct,
			"offline_seconds": int64(off), "outages": outages, "daily": daily})
	}
	res := s.head()
	res["fleet_uptime_pct"], res["cameras"] = nil, out
	if fleetTotal > 0 {
		res["fleet_uptime_pct"] = round1(100 * fleetUp / fleetTotal)
	}
	return res, nil
}

// zoneRefs lists the zones referenced by zone_metrics rows.
func (a *App) zoneRefs(ctx context.Context, tenantID string, rows []ports.Row) ([]map[string]any, map[string]ports.Row, error) {
	idset := map[string]bool{}
	for _, r := range rows {
		if z := r.Str("zone_id"); z != "" {
			idset[z] = true
		}
	}
	zones := map[string]ports.Row{}
	refs := []map[string]any{}
	if len(idset) == 0 {
		return refs, zones, nil
	}
	zr, err := a.Store.Find(ctx, tables.Zones, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: sortedKeys(idset)}}, Limit: len(idset), IncludeDeleted: true})
	if err != nil {
		return nil, nil, a.StoreErr(err, "zones")
	}
	for _, z := range zr {
		zones[z.Str("id")] = z
	}
	for _, id := range sortedKeys(idset) {
		if z, ok := zones[id]; ok {
			refs = append(refs, map[string]any{"zone_id": id, "name": z.Str("name"), "site_id": z.Str("site_id")})
		}
	}
	return refs, zones, nil
}

// QueueAnalytics is GET /analytics/queues.
func (a *App) QueueAnalytics(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.analyticsScope(ctx, r, "report:read")
	if err != nil {
		return nil, err
	}
	rows, err := a.zoneMetrics(ctx, s, "queue")
	if err != nil {
		return nil, err
	}
	refs, _, err := a.zoneRefs(ctx, s.tenant, rows)
	if err != nil {
		return nil, err
	}
	type acc struct {
		max, alerts, n int64
		sum            float64
		waits          []float64
	}
	type key struct {
		b    time.Time
		zone string
	}
	by := map[key]*acc{}
	var alerts int64
	var waits []float64
	for _, m := range rows {
		k := key{bucketStart(*m.Time("bucket_start"), s.bucket), m.Str("zone_id")}
		x := by[k]
		if x == nil {
			x = &acc{}
			by[k] = x
		}
		if c := m.Int("max_count"); c > x.max {
			x.max = c
		}
		x.sum += m.Float("avg_count")
		x.n++
		x.alerts += m.Int("alerts")
		alerts += m.Int("alerts")
		if m["avg_wait_s"] != nil {
			x.waits = append(x.waits, m.Float("avg_wait_s"))
			waits = append(waits, m.Float("avg_wait_s"))
		}
	}
	buckets := []map[string]any{}
	keys := make([]key, 0, len(by))
	for k := range by {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if !keys[i].b.Equal(keys[j].b) {
			return keys[i].b.Before(keys[j].b)
		}
		return keys[i].zone < keys[j].zone
	})
	for _, k := range keys {
		x := by[k]
		buckets = append(buckets, map[string]any{"start": k.b, "zone_id": k.zone, "max_count": x.max, "avg_count": round1(x.sum / float64(x.n)), "avg_wait_s": mean(x.waits), "alerts": x.alerts})
	}
	out := s.head()
	out["zones"], out["buckets"] = refs, buckets
	out["totals"] = map[string]any{"alerts": alerts, "avg_wait_s": mean(waits), "p90_wait_s": percentile(waits, 0.9)}
	return out, nil
}

func mean(v []float64) any {
	if len(v) == 0 {
		return nil
	}
	var s float64
	for _, x := range v {
		s += x
	}
	return round1(s / float64(len(v)))
}

// OccupancyAnalytics is GET /analytics/occupancy (per bucket and per IST shift).
func (a *App) OccupancyAnalytics(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.analyticsScope(ctx, r, "report:read")
	if err != nil {
		return nil, err
	}
	rows, err := a.zoneMetrics(ctx, s, "occupancy")
	if err != nil {
		return nil, err
	}
	refs, _, err := a.zoneRefs(ctx, s.tenant, rows)
	if err != nil {
		return nil, err
	}
	type acc struct {
		peak, n int64
		sum     float64
	}
	type key struct {
		b    string
		zone string
	}
	byB, byS := map[key]*acc{}, map[key]*acc{}
	add := func(m map[key]*acc, k key, r ports.Row) {
		x := m[k]
		if x == nil {
			x = &acc{}
			m[k] = x
		}
		if c := r.Int("max_count"); c > x.peak {
			x.peak = c
		}
		x.sum += r.Float("avg_count")
		x.n++
	}
	for _, m := range rows {
		t := *m.Time("bucket_start")
		add(byB, key{bucketStart(t, s.bucket).Format(time.RFC3339), m.Str("zone_id")}, m)
		l := t.In(IST)
		shift := "night"
		if h := l.Hour(); h >= 6 && h < 14 {
			shift = "morning"
		} else if h >= 14 && h < 22 {
			shift = "evening"
		}
		day := l
		if shift == "night" && l.Hour() < 6 {
			day = l.AddDate(0, 0, -1)
		}
		add(byS, key{day.Format("2006-01-02") + "|" + shift, m.Str("zone_id")}, m)
	}
	sortKeys := func(m map[key]*acc) []key {
		ks := make([]key, 0, len(m))
		for k := range m {
			ks = append(ks, k)
		}
		sort.Slice(ks, func(i, j int) bool {
			if ks[i].b != ks[j].b {
				return ks[i].b < ks[j].b
			}
			return ks[i].zone < ks[j].zone
		})
		return ks
	}
	buckets, shifts := []map[string]any{}, []map[string]any{}
	for _, k := range sortKeys(byB) {
		x := byB[k]
		t, _ := time.Parse(time.RFC3339, k.b)
		buckets = append(buckets, map[string]any{"start": t, "zone_id": k.zone, "peak": x.peak, "avg": round1(x.sum / float64(x.n))})
	}
	for _, k := range sortKeys(byS) {
		x := byS[k]
		date, shift := k.b[:10], k.b[11:]
		shifts = append(shifts, map[string]any{"date": date, "shift": shift, "zone_id": k.zone, "peak": x.peak, "avg": round1(x.sum / float64(x.n)), "claimed": nil})
	}
	out := s.head()
	out["zones"], out["buckets"], out["shifts"] = refs, buckets, shifts
	return out, nil
}

// ServiceTimeAnalytics is GET /analytics/service-times.
func (a *App) ServiceTimeAnalytics(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.analyticsScope(ctx, r, "report:read")
	if err != nil {
		return nil, err
	}
	rows, err := a.zoneMetrics(ctx, s, "service")
	if err != nil {
		return nil, err
	}
	refs, zones, err := a.zoneRefs(ctx, s.tenant, rows)
	if err != nil {
		return nil, err
	}
	type acc struct {
		visits, abandoned, alerts int64
		med, p90                  []float64
	}
	by := map[string]*acc{}
	for _, m := range rows {
		x := by[m.Str("zone_id")]
		if x == nil {
			x = &acc{}
			by[m.Str("zone_id")] = x
		}
		x.visits += m.Int("visits")
		x.abandoned += m.Int("abandoned")
		x.alerts += m.Int("alerts")
		if m["median_greet_s"] != nil {
			x.med = append(x.med, m.Float("median_greet_s"))
		}
		if m["p90_greet_s"] != nil {
			x.p90 = append(x.p90, m.Float("p90_greet_s"))
		}
	}
	counters := []map[string]any{}
	for _, ref := range refs {
		id := ref["zone_id"].(string)
		x := by[id]
		thr := int64(120)
		if attrs := zones[id].Map("attributes"); attrs != nil {
			thr = cfgInt(attrs, "greet_threshold_s", thr)
		}
		counters = append(counters, map[string]any{"zone_id": id, "name": ref["name"], "site_id": ref["site_id"], "threshold_s": thr, "visits": x.visits,
			"median_greet_s": percentile(x.med, 0.5), "p90_greet_s": percentile(x.p90, 0.9), "abandoned": x.abandoned, "alerts": x.alerts})
	}
	out := s.head()
	out["counters"] = counters
	return out, nil
}

// BranchLeague is GET /analytics/branches: a 0–100 score per site from
// uptime, armed coverage, false-alarm rate and acknowledgement latency.
func (a *App) BranchLeague(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.analyticsScope(ctx, r, "report:read")
	if err != nil {
		return nil, err
	}
	names, err := a.siteNames(ctx, s.tenant, s.sites)
	if err != nil {
		return nil, err
	}
	alerts, err := a.alertsIn(ctx, s)
	if err != nil {
		return nil, err
	}
	acks, err := a.ackActions(ctx, s.tenant, s.from, s.to)
	if err != nil {
		return nil, err
	}
	up, err := a.CameraUptime(ctx, Req{Tenant: s.tenant, Q: map[string]string{"from": s.from.Format(time.RFC3339), "to": s.to.Format(time.RFC3339)}})
	if err != nil {
		up = map[string]any{"cameras": []map[string]any{}}
	}
	siteUp := map[string][]float64{}
	for _, c := range up["cameras"].([]map[string]any) {
		if p, ok := c["uptime_pct"].(float64); ok {
			siteUp[c["site_id"].(string)] = append(siteUp[c["site_id"].(string)], p)
		}
	}
	type acc struct {
		n, real, fa int64
		ackS        []float64
		trend       map[time.Time]int64
	}
	by := map[string]*acc{}
	for id := range names {
		by[id] = &acc{trend: map[time.Time]int64{}}
	}
	for _, al := range alerts {
		x := by[al.Str("site_id")]
		if x == nil {
			continue
		}
		x.n++
		switch acks[al.Str("id")] {
		case "false_alarm":
			x.fa++
		case "real_incident":
			x.real++
		}
		if sec, ok := ackSeconds(al); ok {
			x.ackS = append(x.ackS, sec)
		}
		x.trend[bucketStart(*al.Time("created_at"), s.bucket)]++
	}
	starts := s.bucketStarts()
	sites := []map[string]any{}
	for id, name := range names {
		x := by[id]
		upPct := mean(siteUp[id])
		score := 50.0
		if u, ok := upPct.(float64); ok {
			score = u * 0.5
		}
		far := ratio(x.fa, x.n)
		if f, ok := far.(float64); ok {
			score += (1 - f) * 25
		} else {
			score += 25
		}
		p50 := percentile(x.ackS, 0.5)
		if p, ok := p50.(float64); ok {
			score += math.Max(0, 25*(1-p/900))
		} else if x.n == 0 {
			score += 25
		}
		trend := make([]float64, 0, len(starts))
		for _, b := range starts {
			trend = append(trend, float64(x.trend[b]))
		}
		sites = append(sites, map[string]any{"site_id": id, "name": name, "score": round1(score), "uptime_pct": upPct, "armed_coverage_pct": nil,
			"alerts": x.n, "real_incidents": x.real, "false_alarm_rate": far, "p50_ack_seconds": p50, "trend": trend})
	}
	sort.Slice(sites, func(i, j int) bool {
		if sites[i]["score"].(float64) != sites[j]["score"].(float64) {
			return sites[i]["score"].(float64) > sites[j]["score"].(float64)
		}
		return sites[i]["name"].(string) < sites[j]["name"].(string)
	})
	for i := range sites {
		sites[i]["rank"] = i + 1
	}
	out := s.head()
	out["sites"] = sites
	return out, nil
}

// CameraQualityReport is GET /analytics/cameras/quality (latest nightly score + previous).
func (a *App) CameraQualityReport(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, "camera:read")
	if err != nil {
		return nil, err
	}
	if site := r.Q["site_id"]; site != "" {
		row, err := a.siteFor(ctx, site, "camera:read")
		if err != nil || row.Str("tenant_id") != tenantID {
			return nil, problem.NotFound("site")
		}
		sites = []string{row.Str("id")}
	}
	cams, err := a.cameraNames(ctx, tenantID, sites)
	if err != nil {
		return nil, err
	}
	now := a.Now().UTC()
	from := now.Add(-30 * 24 * time.Hour)
	q := tq(tables.CameraQuality, tenantID, sites, rangeFilters("checked_at", from, now.Add(time.Minute))...)
	q.OrderBy, q.Limit = []ports.Order{{Col: "checked_at", Desc: true}}, analyticsMaxRows
	rows, err := a.Store.Find(ctx, tables.CameraQuality, q)
	if err != nil {
		return nil, a.StoreErr(err, "camera quality")
	}
	latest, prev := map[string]ports.Row{}, map[string]ports.Row{}
	var checked *time.Time
	for _, row := range rows {
		id := row.Str("camera_id")
		if latest[id] == nil {
			latest[id] = row
			if t := row.Time("checked_at"); t != nil && (checked == nil || t.After(*checked)) {
				checked = t
			}
		} else if prev[id] == nil {
			prev[id] = row
		}
	}
	ids := make([]string, 0, len(cams))
	for id, c := range cams {
		if c["deleted_at"] == nil {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	out := []map[string]any{}
	for _, id := range ids {
		c, q := cams[id], latest[id]
		v := map[string]any{"camera_id": id, "site_id": c.Str("site_id"), "name": c.Str("name"), "score": nil, "previous_score": nil, "sharpness": nil, "exposure": nil,
			"ir_ok": nil, "noise": nil, "blobs": int64(0), "status": "unknown", "issues": []string{}, "ticket_id": nil, "snapshot_url": nil}
		if q != nil {
			for _, k := range []string{"score", "sharpness", "exposure", "ir_ok", "noise", "ticket_id"} {
				v[k] = q[k]
			}
			v["blobs"], v["status"], v["issues"] = q.Int("blobs"), orDefault(q.Str("status"), "unknown"), strsOrEmpty(q["issues"])
			v["snapshot_url"] = a.signKey(ctx, tenantID, "snapshots", q.Str("snapshot_key"))
		}
		if p := prev[id]; p != nil {
			v["previous_score"] = p["score"]
		}
		out = append(out, v)
	}
	res := map[string]any{"tenant_id": tenantID, "from": from, "to": now, "timezone": "Asia/Kolkata", "checked_at": nil, "cameras": out}
	if checked != nil {
		res["checked_at"] = *checked
	}
	return res, nil
}

// signKey signs a stored object of tenantID for list views (no audit row per
// thumbnail; the tenant prefix is enforced). Returns nil when unavailable.
func (a *App) signKey(ctx context.Context, tenantID, bucket, key string) any {
	if key == "" || a.Signer == nil {
		return nil
	}
	t, err := storagePolicy(bucket, key)
	if err != nil || t.TenantID != tenantID {
		return nil
	}
	u, err := a.Signer.SignedURL(ctx, bucket, key, StorageURLTTL)
	if err != nil {
		return nil
	}
	return u
}
