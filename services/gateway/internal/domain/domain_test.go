package domain

import (
	"math"
	"testing"
	"time"
)

func TestPermissionConstantsExistInCatalog(t *testing.T) {
	for _, p := range []string{PermTenantsRead, PermTenantsWrite, PermTenantsCreate, PermSitesWrite, PermCamerasWrite, PermCameraCredsWrite, PermZonesWrite, PermRulesWrite,
		PermEventsRead, PermAlertsAck, PermAlertsManage, PermClipsRead, PermEvidenceCreate, PermConsentWrite, PermFaceTemplateDel, PermIntegrationsRun, PermBillingWrite,
		PermEmergencyTrigger, PermMaintenanceWrite, PermDataRequestsExec, PermAuditRead, PermAPIKeysWrite, PermNotifyPolicyWrite, PermSystemHealthRead, PermConfigRollback,
		PermLegalHoldManage, PermRetentionManage, PermFlagsWrite, PermPlansWrite, PermUsersWrite, PermRolesWrite, PermDealerTenants, PermPIIRead} {
		if !KnownPermission(p) {
			t.Errorf("permission %q not in catalog", p)
		}
	}
}

func TestPolygonValidation(t *testing.T) {
	cases := []struct {
		name string
		pts  []Point
		ok   bool
	}{
		{"triangle", []Point{{0.1, 0.1}, {0.5, 0.1}, {0.3, 0.6}}, true},
		{"closed ring tolerated", []Point{{0.1, 0.1}, {0.5, 0.1}, {0.3, 0.6}, {0.1, 0.1}}, true},
		{"square", []Point{{0, 0}, {1, 0}, {1, 1}, {0, 1}}, true},
		{"too few", []Point{{0, 0}, {1, 1}}, false},
		{"out of range", []Point{{0, 0}, {1.2, 0}, {1, 1}}, false},
		{"negative", []Point{{-0.1, 0}, {1, 0}, {1, 1}}, false},
		{"NaN", []Point{{math.NaN(), 0}, {1, 0}, {1, 1}}, false},
		{"bow tie self-intersection", []Point{{0, 0}, {1, 1}, {1, 0}, {0, 1}}, false},
		{"collinear zero area", []Point{{0, 0}, {0.5, 0.5}, {1, 1}}, false},
		{"tiny", []Point{{0, 0}, {0.01, 0}, {0, 0.01}}, false},
		{"duplicate consecutive", []Point{{0, 0}, {0, 0}, {1, 0}, {1, 1}}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			err := ValidatePolygon(c.pts)
			if (err == nil) != c.ok {
				t.Fatalf("ValidatePolygon ok=%v err=%v", c.ok, err)
			}
		})
	}
	many := make([]Point, 65)
	for i := range many {
		a := float64(i) / 65 * 2 * math.Pi
		many[i] = Point{0.5 + 0.4*math.Cos(a), 0.5 + 0.4*math.Sin(a)}
	}
	if ValidatePolygon(many) == nil {
		t.Fatal("65 points must be rejected")
	}
	if ValidateLine([]Point{{0.1, 0.5}, {0.9, 0.5}}) != nil || ValidateLine([]Point{{0.1, 0.5}, {0.1, 0.5}}) == nil {
		t.Fatal("line validation")
	}
}

func TestGSTSplit(t *testing.T) {
	cases := []struct {
		name             string
		taxable          int64
		sup, rec         string
		cgst, sgst, igst int64
		total            int64
		supply           string
	}{
		{"intra TN", 100000, "33", "33", 9000, 9000, 0, 118000, "intra_state"},
		{"inter KA", 100000, "33", "29", 0, 0, 18000, 118000, "inter_state"},
		{"rounding intra (odd tax)", 105, "33", "33", 10, 10, 0, 125, "intra_state"}, // tax=round(18.9)=19 → halves round(9.5)=10
		{"rounding inter", 105, "33", "07", 0, 0, 19, 124, "inter_state"},
		{"zero", 0, "33", "33", 0, 0, 0, 0, "intra_state"},
		{"unregistered B2C defaults to supplier state", 50000, "33", "", 4500, 4500, 0, 59000, "intra_state"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			b, err := ComputeGST(c.taxable, c.sup, c.rec)
			if err != nil {
				t.Fatal(err)
			}
			if b.CGSTPaise != c.cgst || b.SGSTPaise != c.sgst || b.IGSTPaise != c.igst || b.TotalPaise != c.total || b.SupplyType != c.supply {
				t.Fatalf("got %+v", b)
			}
			if b.CGSTPaise != b.SGSTPaise {
				t.Fatal("CGST must equal SGST (DB constraint invoices_cgst_eq_sgst)")
			}
			if b.TotalPaise != b.TaxableValuePaise+b.CGSTPaise+b.SGSTPaise+b.IGSTPaise {
				t.Fatal("total must equal taxable + taxes (DB constraint invoices_total)")
			}
		})
	}
	if _, err := ComputeGST(-1, "33", "33"); err == nil {
		t.Fatal("negative must fail")
	}
	if _, err := ComputeGST(1, "TN", "33"); err == nil {
		t.Fatal("bad state must fail")
	}
}

func TestGSTINChecksum(t *testing.T) {
	if !GSTINValid("27AAPFU0939F1ZV") {
		t.Fatal("known-valid GSTIN rejected")
	}
	if GSTINValid("27AAPFU0939F1ZX") {
		t.Fatal("bad checksum accepted")
	}
	if GSTINValid("garbage") {
		t.Fatal("garbage accepted")
	}
	if StateFromGSTIN("33AAACK1234A1Z5") != "33" {
		t.Fatal("state from gstin")
	}
}

func TestP08_EvidenceManifestSignAndTamper(t *testing.T) {
	key := []byte("0123456789abcdef0123456789abcdef")
	m := EvidenceManifest{PackID: "p1", TenantID: "t1", Title: "Claim", Reason: "insurance", CreatedBy: "u1", CreatedAt: time.Unix(1700000000, 0),
		Items: []EvidenceItem{{Kind: "clip", RefID: "c2", SHA256: "aa" + string(make([]byte, 0)) + "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", CapturedAt: time.Unix(1, 0)},
			{Kind: "clip", RefID: "c1", SHA256: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", CapturedAt: time.Unix(2, 0)}}}
	s, err := SignManifest(m, "k1", key)
	if err != nil {
		t.Fatal(err)
	}
	if !VerifyManifest(s, key) {
		t.Fatal("valid manifest must verify")
	}
	// order of items must not matter
	s2 := s
	s2.Items = []EvidenceItem{s.Items[1], s.Items[0]}
	if !VerifyManifest(s2, key) {
		t.Fatal("item order must not affect signature")
	}
	tampered := s
	tampered.Items = append([]EvidenceItem(nil), s.Items...)
	tampered.Items[0].SHA256 = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
	if VerifyManifest(tampered, key) {
		t.Fatal("tampered manifest verified")
	}
	if VerifyManifest(s, []byte("another-key-another-key-another-key")) {
		t.Fatal("wrong key verified")
	}
	if _, err := SignManifest(EvidenceManifest{}, "k", key); err == nil {
		t.Fatal("empty manifest must fail")
	}
	if _, err := SignManifest(m, "k", []byte("short")); err == nil {
		t.Fatal("short key must fail")
	}
	bad := m
	bad.Items = []EvidenceItem{{Kind: "clip", RefID: "x", SHA256: "nothex"}}
	if _, err := SignManifest(bad, "k", key); err == nil {
		t.Fatal("invalid sha must fail")
	}
}

func grantsFor(role string, scope ScopeType, tenant, site, dealer string) *Principal {
	return &Principal{UserID: "u", Method: AuthJWT, Grants: []Grant{{RoleKey: role, Scope: scope, TenantID: tenant, SiteID: site, DealerID: dealer, Permissions: SystemRoles[role]}},
		DealerTenants: map[string][]string{"d1": {"tA"}}}
}

// TestRBACMatrix checks role × scope × target decisions (P05).
func TestRBACMatrix(t *testing.T) {
	now := time.Now()
	tA, tB := Target{TenantID: "tA"}, Target{TenantID: "tB"}
	sA1, sA2 := Target{TenantID: "tA", SiteID: "s1"}, Target{TenantID: "tA", SiteID: "s2"}
	cases := []struct {
		name   string
		p      *Principal
		perm   string
		target Target
		want   bool
	}{
		{"super admin anywhere", grantsFor("super_admin", ScopeGlobal, "", "", ""), PermTenantsCreate, Global(), true},
		{"owner own tenant write", grantsFor("tenant_owner", ScopeTenant, "tA", "", ""), PermCamerasWrite, sA1, true},
		{"owner other tenant", grantsFor("tenant_owner", ScopeTenant, "tA", "", ""), PermCamerasRead, tB, false},
		{"owner cannot create tenants", grantsFor("tenant_owner", ScopeTenant, "tA", "", ""), PermTenantsCreate, Global(), false},
		{"owner emergency", grantsFor("tenant_owner", ScopeTenant, "tA", "", ""), PermEmergencyTrigger, tA, true},
		{"admin no emergency", grantsFor("tenant_admin", ScopeTenant, "tA", "", ""), PermEmergencyTrigger, tA, false},
		{"admin no DPDP execution", grantsFor("tenant_admin", ScopeTenant, "tA", "", ""), PermDataRequestsExec, tA, false},
		{"site manager own site ack", grantsFor("site_manager", ScopeSite, "tA", "s1", ""), PermAlertsAck, sA1, true},
		{"site manager other site", grantsFor("site_manager", ScopeSite, "tA", "s1", ""), PermAlertsAck, sA2, false},
		{"site manager reads tenant-level rows", grantsFor("site_manager", ScopeSite, "tA", "s1", ""), PermRulesRead, tA, true},
		{"site manager no tenant-level writes", grantsFor("site_manager", ScopeSite, "tA", "s1", ""), PermRulesWrite, tA, false},
		{"viewer read", grantsFor("viewer", ScopeTenant, "tA", "", ""), PermEventsRead, sA2, true},
		{"viewer can ack", grantsFor("viewer", ScopeTenant, "tA", "", ""), PermAlertsAck, sA2, true},
		{"viewer cannot write cameras", grantsFor("viewer", ScopeTenant, "tA", "", ""), PermCamerasWrite, sA1, false},
		{"viewer no audit", grantsFor("viewer", ScopeTenant, "tA", "", ""), PermAuditRead, tA, false},
		{"auditor audit", grantsFor("auditor", ScopeTenant, "tA", "", ""), PermAuditRead, tA, true},
		{"auditor no writes", grantsFor("auditor", ScopeTenant, "tA", "", ""), PermSitesWrite, tA, false},
		{"dealer admin linked tenant", grantsFor("dealer_admin", ScopeDealer, "", "", "d1"), PermSitesWrite, tA, true},
		{"dealer admin unlinked tenant", grantsFor("dealer_admin", ScopeDealer, "", "", "d1"), PermSitesWrite, tB, false},
		{"dealer admin no video", grantsFor("dealer_admin", ScopeDealer, "", "", "d1"), PermClipsRead, tA, false},
		{"dealer admin own dealer", grantsFor("dealer_admin", ScopeDealer, "", "", "d1"), PermDealersWrite, Target{DealerID: "d1"}, true},
		{"technician creds", grantsFor("technician", ScopeSite, "tA", "s1", ""), PermCameraCredsWrite, sA1, true},
		{"technician no clips", grantsFor("technician", ScopeSite, "tA", "s1", ""), PermClipsRead, sA1, false},
		{"support agent reads all", grantsFor("support_agent", ScopeGlobal, "", "", ""), PermEventsRead, tB, true},
		{"support agent cannot write cameras", grantsFor("support_agent", ScopeGlobal, "", "", ""), PermCamerasWrite, tB, false},
		{"nil principal", nil, PermEventsRead, tA, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := c.p.Can(c.perm, c.target, now); got != c.want {
				t.Fatalf("Can(%s,%+v)=%v want %v", c.perm, c.target, got, c.want)
			}
		})
	}
}

func TestRBACExpiryAndAPIKeyConfinement(t *testing.T) {
	now := time.Now()
	past := now.Add(-time.Minute)
	p := grantsFor("tenant_owner", ScopeTenant, "tA", "", "")
	p.Grants[0].ExpiresAt = &past
	if p.Can(PermEventsRead, Target{TenantID: "tA"}, now) {
		t.Fatal("expired grant must not apply")
	}
	k := &Principal{Method: AuthAPIKey, APIKeyTenant: "tA", APIKeyScopes: map[string]bool{PermEventsRead: true},
		Grants: []Grant{{Scope: ScopeTenant, TenantID: "tA", Permissions: map[string]bool{PermEventsRead: true}}}}
	if !k.Can(PermEventsRead, Target{TenantID: "tA"}, now) || k.Can(PermEventsRead, Target{TenantID: "tB"}, now) || k.Can(PermAlertsAck, Target{TenantID: "tA"}, now) {
		t.Fatal("API key confinement broken")
	}
	ids, all := k.TenantIDs(PermEventsRead, now)
	if all || len(ids) != 1 || ids[0] != "tA" {
		t.Fatalf("api key tenant ids %v %v", ids, all)
	}
	sm := grantsFor("site_manager", ScopeSite, "tA", "s1", "")
	if r := sm.SiteRestriction(PermEventsRead, "tA", now); len(r) != 1 || r[0] != "s1" {
		t.Fatalf("site restriction %v", r)
	}
	ow := grantsFor("tenant_owner", ScopeTenant, "tA", "", "")
	if r := ow.SiteRestriction(PermEventsRead, "tA", now); r != nil {
		t.Fatalf("owner must not be site restricted: %v", r)
	}
}

func TestAllowedWhenFrozen(t *testing.T) {
	for perm, want := range map[string]bool{"event:read": true, "billing:manage": true, "alert:ack": true, "data_request:create": true, "support_ticket:create": true,
		"camera:write": false, "rule:write": false, "emergency:trigger": false} {
		if AllowedWhenFrozen(perm) != want {
			t.Errorf("%s: want %v", perm, want)
		}
	}
}

func TestP11_SubscriptionStateMachine(t *testing.T) {
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	ago := func(d time.Duration) *time.Time { t := now.Add(-d); return &t }
	cases := []struct {
		cur  SubscriptionState
		due  *time.Time
		want SubscriptionState
	}{
		{SubActive, nil, SubActive},
		{SubActive, ago(time.Hour), SubGrace},
		{SubActive, ago(6 * 24 * time.Hour), SubGrace},
		{SubGrace, ago(8 * 24 * time.Hour), SubReadOnly},
		{SubReadOnly, ago(15 * 24 * time.Hour), SubPaused},
		{SubPaused, nil, SubActive},
		{SubCanceled, ago(30 * 24 * time.Hour), SubCanceled},
	}
	for _, c := range cases {
		if got := NextSubscriptionState(c.cur, c.due, now); got != c.want {
			t.Errorf("%s due=%v: got %s want %s", c.cur, c.due, got, c.want)
		}
	}
	if SubReadOnly.AllowsWrites() || !SubReadOnly.AllowsAlerts() || SubPaused.AllowsAlerts() {
		t.Fatal("state capabilities")
	}
}

func basePolicy(now time.Time) PolicyInput {
	return PolicyInput{TenantID: "t", SiteID: "s", CameraID: "c", RuleID: "jewellery.counter.tray_out_too_long", Severity: "medium", VerificationStatus: "verified",
		RuleEnabled: true, Subscription: SubActive, Now: now, Cooldown: 5 * time.Minute}
}

func TestAlertPolicy(t *testing.T) {
	now := time.Now()
	until := now.Add(time.Hour)
	recent := now.Add(-time.Minute)
	old := now.Add(-time.Hour)
	mw := []MaintenanceWindow{{SiteID: "s", StartsAt: now.Add(-time.Hour), EndsAt: now.Add(time.Hour)}}
	cases := []struct {
		name   string
		mut    func(*PolicyInput)
		raise  bool
		reason string
		check  func(t *testing.T, d PolicyDecision)
	}{
		{"plain raise", func(*PolicyInput) {}, true, "raise", nil},
		{"verification rejected", func(p *PolicyInput) { p.VerificationStatus = "rejected" }, false, "verification_rejected", nil},
		{"test_A01_unverified_high_still_alerts", func(p *PolicyInput) { p.VerificationStatus = "unverified"; p.Severity = "high" }, true, "raise",
			func(t *testing.T, d PolicyDecision) {
				if !d.Unverified {
					t.Fatal("must be flagged unverified")
				}
			}},
		{"unverified medium suppressed", func(p *PolicyInput) { p.VerificationStatus = "unverified" }, false, "unverified_low_severity", nil},
		{"rule disabled", func(p *PolicyInput) { p.RuleEnabled = false }, false, "rule_disabled", nil},
		{"severity override", func(p *PolicyInput) { p.SeverityOverride = "high" }, true, "raise", func(t *testing.T, d PolicyDecision) {
			if d.Severity != "high" {
				t.Fatal(d.Severity)
			}
		}},
		{"test_P11_paused_suppresses", func(p *PolicyInput) { p.Subscription = SubPaused }, false, "subscription_paused", nil},
		{"P11 read-only still alerts", func(p *PolicyInput) { p.Subscription = SubReadOnly }, true, "raise", nil},
		{"P11 panic bypasses pause", func(p *PolicyInput) { p.Subscription = SubPaused; p.RuleID = RulePanic; p.Severity = "critical" }, true, "raise", nil},
		{"emergency mute", func(p *PolicyInput) { p.Emergencies = []EmergencyState{{Action: "mute", TenantID: "t", Until: &until}} }, false, "emergency_mute", nil},
		{"mute other tenant ignored", func(p *PolicyInput) { p.Emergencies = []EmergencyState{{Action: "mute", TenantID: "x", Until: &until}} }, true, "raise", nil},
		{"expired mute ignored", func(p *PolicyInput) { p.Emergencies = []EmergencyState{{Action: "mute", Until: &recent}} }, true, "raise", nil},
		{"mute does not block fire", func(p *PolicyInput) {
			p.RuleID, p.Severity = "logistics.safety.fire_smoke", "critical"
			p.Emergencies = []EmergencyState{{Action: "mute", Until: &until}}
		}, true, "raise", nil},
		{"force escalate", func(p *PolicyInput) { p.Emergencies = []EmergencyState{{Action: "force_escalate", Until: &until}} }, true, "raise", func(t *testing.T, d PolicyDecision) {
			if !d.ForceEscalate {
				t.Fatal("force escalate flag")
			}
		}},
		{"lockdown raises severity", func(p *PolicyInput) { p.Emergencies = []EmergencyState{{Action: "lockdown", Until: &until}} }, true, "raise", func(t *testing.T, d PolicyDecision) {
			if !d.Lockdown || d.Severity != "high" {
				t.Fatalf("%+v", d)
			}
		}},
		{"test_N06_maintenance_suppresses", func(p *PolicyInput) { p.Maintenance = mw }, false, "maintenance_window", nil},
		{"test_N06_maintenance_allows_fire", func(p *PolicyInput) {
			p.Maintenance = mw
			p.RuleID, p.Severity = "logistics.safety.fire_smoke", "critical"
		}, true, "raise", nil},
		{"N06 critical non-fire still suppressed", func(p *PolicyInput) { p.Maintenance = mw; p.Severity = "critical" }, false, "maintenance_window", nil},
		{"maintenance other camera", func(p *PolicyInput) {
			p.Maintenance = []MaintenanceWindow{{SiteID: "s", CameraID: "other", StartsAt: old, EndsAt: until}}
		}, true, "raise", nil},
		{"cooldown", func(p *PolicyInput) { p.LastRaisedAt = &recent }, false, "cooldown", nil},
		{"cooldown elapsed", func(p *PolicyInput) { p.LastRaisedAt = &old }, true, "raise", nil},
		{"test_A05_storm_summary", func(p *PolicyInput) { p.RecentCameraAlerts = 6 }, true, "raise", func(t *testing.T, d PolicyDecision) {
			if !d.StormSummary {
				t.Fatal("expected storm summary")
			}
		}},
		{"test_A05_storm_collapsed", func(p *PolicyInput) { p.RecentCameraAlerts = 9; p.StormActive = true }, false, "storm_collapsed", nil},
		{"shadow mode", func(p *PolicyInput) { p.ShadowUntil = &until }, true, "raise", func(t *testing.T, d PolicyDecision) {
			if !d.ShadowMode {
				t.Fatal("shadow")
			}
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			in := basePolicy(now)
			c.mut(&in)
			d := EvaluateAlertPolicy(in, 6)
			if d.Raise != c.raise || d.Reason != c.reason {
				t.Fatalf("got raise=%v reason=%s", d.Raise, d.Reason)
			}
			if c.check != nil {
				c.check(t, d)
			}
		})
	}
}

func healthIn(now time.Time, cam CameraHealth, prev string, site []CameraHealth, open map[string]bool, last map[string]*time.Time) HealthInput {
	return HealthInput{Camera: cam, Previous: prev, SiteCameras: site, Now: now,
		LastRaised: func(r string, sw bool) *time.Time { return last[r] },
		OpenAlert:  func(r string, sw bool) bool { return open[r] }}
}

func TestHealthEvaluation(t *testing.T) {
	now := time.Now()
	down3 := now.Add(-3 * time.Minute)
	down1 := now.Add(-time.Minute)
	c1 := CameraHealth{CameraID: "c1", Status: "unreachable", StatusSince: down3}
	c2 := CameraHealth{CameraID: "c2", Status: "offline", StatusSince: down3}
	t.Run("test_V01_site_offline_after_2_minutes", func(t *testing.T) {
		acts := EvaluateHealth(healthIn(now, c1, "unreachable", []CameraHealth{c1, c2}, nil, nil))
		if len(acts) != 1 || acts[0].RuleID != RuleSiteOffline || !acts[0].SiteWide || !acts[0].Raise {
			t.Fatalf("%+v", acts)
		}
	})
	t.Run("test_V01_not_before_2_minutes", func(t *testing.T) {
		young := CameraHealth{CameraID: "c1", Status: "offline", StatusSince: down1}
		if acts := EvaluateHealth(healthIn(now, young, "online", []CameraHealth{young, c2}, nil, nil)); len(acts) != 0 {
			t.Fatalf("%+v", acts)
		}
	})
	t.Run("test_V01_cooldown_30_minutes", func(t *testing.T) {
		l := now.Add(-10 * time.Minute)
		if acts := EvaluateHealth(healthIn(now, c1, "unreachable", []CameraHealth{c1, c2}, nil, map[string]*time.Time{RuleSiteOffline: &l})); len(acts) != 0 {
			t.Fatalf("%+v", acts)
		}
	})
	t.Run("single camera offline", func(t *testing.T) {
		on := CameraHealth{CameraID: "c2", Status: "online", StatusSince: down3}
		acts := EvaluateHealth(healthIn(now, c1, "unreachable", []CameraHealth{c1, on}, nil, nil))
		if len(acts) != 1 || acts[0].RuleID != RuleCameraOffline {
			t.Fatalf("%+v", acts)
		}
	})
	t.Run("test_V01_auto_resolve_back_online", func(t *testing.T) {
		on := CameraHealth{CameraID: "c1", Status: "online", StatusSince: now}
		acts := EvaluateHealth(healthIn(now, on, "unreachable", []CameraHealth{on, c2}, map[string]bool{RuleSiteOffline: true}, nil))
		if len(acts) != 2 || acts[0].Raise || acts[1].Template != TemplateBackOnline {
			t.Fatalf("%+v", acts)
		}
	})
	t.Run("test_V02_auth_failed_alert_once", func(t *testing.T) {
		af := CameraHealth{CameraID: "c1", Status: "auth_failed", StatusSince: now}
		acts := EvaluateHealth(healthIn(now, af, "online", []CameraHealth{af}, nil, nil))
		if len(acts) != 1 || acts[0].RuleID != RuleAuthFailed {
			t.Fatalf("%+v", acts)
		}
		if acts := EvaluateHealth(healthIn(now, af, "auth_failed", []CameraHealth{af}, map[string]bool{RuleAuthFailed: true}, nil)); len(acts) != 0 {
			t.Fatalf("repeat: %+v", acts)
		}
	})
	t.Run("tamper", func(t *testing.T) {
		tp := CameraHealth{CameraID: "c1", Status: "tampered", StatusSince: now}
		acts := EvaluateHealth(healthIn(now, tp, "online", []CameraHealth{tp}, nil, nil))
		if len(acts) != 1 || acts[0].RuleID != RuleTamper || acts[0].Severity != "high" {
			t.Fatalf("%+v", acts)
		}
	})
}
