"""Custom rules by prompt (BL-11): spec validation, runtime conditions, ai-brain compiled format,
per-tenant VLM budget."""

from __future__ import annotations

from datetime import timedelta

import pytest

from tests.helpers import TENANT, ctx, ist, run, tr, z
from vision_worker.domain import Severity
from vision_worker.geometry import ZoneKind
from vision_worker.rules.base import RULES, RuleConfig, resolve_rule
from vision_worker.rules.custom import CustomRule, CustomRuleSpec, VlmBudget, custom_rule_class
from vision_worker.rules.engine import build_rules

LEFT = ((0.0, 0.0), (0.5, 0.0), (0.5, 1.0), (0.0, 1.0))
P_IN = (0.1, 0.3, 0.2, 0.9)
P_OUT = (0.7, 0.3, 0.8, 0.9)


def custom(c, rid="custom.prompt.counter_sit", zone_ids=(), **spec):
    spec.setdefault("name", "test rule")
    spec.setdefault("classes", ["person"])
    cfg = RuleConfig(rule_id=rid, zone_ids=list(zone_ids), thresholds={"spec": spec})
    return resolve_rule(rid)(cfg, c)


def test_custom_rule_ids_resolve_to_dynamic_subclasses():
    cls = resolve_rule("custom.prompt.counter_sit")
    assert cls is not None and issubclass(cls, CustomRule) and cls.rule_id == "custom.prompt.counter_sit"
    assert custom_rule_class("custom.prompt.counter_sit") is cls  # cached
    assert resolve_rule("custom.Bad-ID") is None
    assert "custom.prompt.counter_sit" not in RULES  # never pollutes the static registry
    with pytest.raises(ValueError):
        custom_rule_class("custom.x")


@pytest.mark.parametrize(
    "spec",
    [
        {"name": "x", "classes": []},
        {"name": "x", "classes": ["person"], "condition": "count_at_most"},
        {"name": "x", "classes": ["person"], "vlm": {"question": "ok?", "min_interval_s": 1}},
        {"name": "x", "classes": ["person"], "unknown_field": 1},
    ],
)
def test_spec_validation_rejects_bad_specs(spec):
    with pytest.raises(ValueError):
        CustomRuleSpec.model_validate(spec)


def test_present_with_duration_in_zone():
    c = ctx(z("ctr", ZoneKind.COUNTER, LEFT))
    r = custom(c, zone_ids=["ctr"], condition="present", duration_s=10)
    out = run(r, c, ist(12), 30, 1.0, lambda t: [tr("p", "person", P_IN if t >= 5 else P_OUT)])
    assert len(out) == 1 and out[0].attributes["_t"] == 15
    assert out[0].attributes["custom_rule"] == "test rule" and out[0].zone_ids == ["ctr"]


def test_absent_and_count_at_most():
    c = ctx(z("ctr", ZoneKind.COUNTER, LEFT))
    r = custom(c, zone_ids=["ctr"], condition="absent", duration_s=10)
    out = run(r, c, ist(12), 30, 1.0, lambda t: [tr("p", "person", P_IN)] if t < 10 else [])
    assert len(out) == 1 and out[0].attributes["_t"] == 20
    r2 = custom(c, zone_ids=["ctr"], condition="count_at_most", max_count=1, duration_s=5)
    two = [tr("a", "person", P_IN), tr("b", "person", (0.25, 0.3, 0.35, 0.9))]
    assert run(r2, c, ist(12), 20, 1.0, lambda t: two) == []
    out2 = run(r2, c, ist(12, 1), 20, 1.0, lambda t: two[:1])
    assert len(out2) == 1


def test_dwell_stationary_enter_and_cross_line():
    c = ctx(z("zone", ZoneKind.GENERIC, LEFT), z("ln", ZoneKind.LINE, ((0.5, 0.0), (0.5, 1.0))))
    r = custom(c, zone_ids=["zone"], condition="dwell", duration_s=8)
    out = run(r, c, ist(12), 20, 1.0, lambda t: [tr("p", "person", P_IN)])
    assert len(out) == 1 and out[0].attributes["track_dwell_s"] == 8
    r2 = custom(c, zone_ids=["zone"], condition="stationary", duration_s=8)
    moving = run(r2, c, ist(12), 20, 1.0, lambda t: [tr("p", "person", P_IN, velocity=(0.05, 0))])
    assert moving == []
    r3 = custom(c, zone_ids=["zone"], condition="enter")
    out3 = run(r3, c, ist(12), 10, 1.0, lambda t: [tr("p", "person", P_OUT if t < 4 else P_IN)])
    assert len(out3) == 1
    r4 = custom(c, zone_ids=["ln"], condition="cross_line", direction="any")
    out4 = run(r4, c, ist(12), 10, 1.0, lambda t: [tr("p", "person", P_IN if t < 4 else P_OUT)])
    assert len(out4) == 1 and out4[0].attributes["direction"] in ("in", "out")


def test_attribute_filters_need_the_capability():
    c = ctx()
    r = custom(c, classes=["person"], attribute_filters={"helmet": {"gte": 0.5}}, duration_s=2)
    assert "face_cover" in r.capabilities()
    no = run(r, c, ist(12), 10, 1.0, lambda t: [tr("p", "person", P_IN, helmet=0.1)])
    yes = run(custom(c, classes=["person"], attribute_filters={"helmet": {"gte": 0.5}}, duration_s=2),
              c, ist(12), 10, 1.0, lambda t: [tr("p", "person", P_IN, helmet=0.9)])  # fmt: skip
    assert no == [] and len(yes) == 1


def test_vlm_question_shadow_mode_and_severity():
    c = ctx()
    r = custom(
        c,
        severity="high",
        vlm={"question": "Is someone sitting on the counter?"},
        shadow_until=(ist(13)).isoformat(),
        duration_s=1,
    )
    out = run(r, c, ist(12), 5, 1.0, lambda t: [tr("p", "person", P_IN)])
    cand = out[0]
    assert cand.severity is Severity.HIGH and cand.require_verification is True
    assert cand.verify_question == "Is someone sitting on the counter?"
    assert cand.attributes["shadow_mode"] is True and cand.attributes["vlm_confirm_answer"] == "yes"


def test_compiled_ai_brain_rule_is_accepted():
    compiled = {
        "name": {"en": "Phone at the gold counter", "ta": "x"},
        "severity": "medium",
        "cooldown_s": 600,
        "trigger": {
            "detector": "presence",
            "classes": ["cell_phone"],
            "zone_kind": "cash_counter",
            "min_duration_s": 5,
            "condition": "presence",
        },
        "schedule": {"kind": "always", "windows": []},
        "vlm_question": {"en": "Is a phone being used to photograph the counter?", "ta": "y"},
        "source": "prompt",
        "prompt": "alert if someone uses a phone at the cash counter",
        "language": "en",
    }
    spec = CustomRuleSpec.model_validate(compiled)
    assert spec.classes == ["phone"] and spec.condition == "present" and spec.duration_s == 5
    assert spec.zone_kind is ZoneKind.COUNTER and spec.vlm is not None
    assert spec.name == "Phone at the gold counter" and spec.compiled_by == "ai-brain"
    # zone_kind with no matching zone on this camera: never "anywhere"
    c = ctx()
    r = resolve_rule("custom.prompt.phone_counter")(
        RuleConfig(rule_id="custom.prompt.phone_counter", thresholds={"spec": compiled}), c
    )
    assert run(r, c, ist(12), 10, 1.0, lambda t: [tr("ph", "phone", P_IN)]) == []
    c2 = ctx(z("ctr", ZoneKind.COUNTER, LEFT))
    r2 = resolve_rule("custom.prompt.phone_counter")(
        RuleConfig(rule_id="custom.prompt.phone_counter", thresholds={"spec": compiled}), c2
    )
    assert len(run(r2, c2, ist(12), 10, 1.0, lambda t: [tr("ph", "phone", P_IN)])) == 1


def test_compiled_vehicle_and_helmet_classes_and_absence():
    spec = CustomRuleSpec.compiled_to_spec(
        {
            "name": {"en": "No helmet riders", "ta": ""},
            "trigger": {
                "detector": "absence",
                "classes": ["helmet", "vehicle"],
                "zone_kind": None,
                "min_duration_s": 0,
                "condition": "absence",
            },
        }
    )
    assert spec["condition"] == "absent" and "person" in spec["classes"] and "truck" in spec["classes"]
    assert spec["attribute_filters"] == {"helmet": {"gte": 0.5}}
    with pytest.raises(ValueError):
        CustomRuleSpec.compiled_to_spec({"trigger": {"classes": ["weapon"], "condition": "presence"}})


def test_custom_rule_in_engine_build():
    c = ctx()
    cfgs = [RuleConfig(rule_id="custom.prompt.x1", thresholds={"spec": {"name": "x", "classes": ["person"]}})]
    ids = [r.rule_id for r in build_rules(c, cfgs)]
    assert "custom.prompt.x1" in ids


# ------------------------------------------------------------------ VLM budget
def test_vlm_budget_cap_interval_and_settle():
    b = VlmBudget(default_cap_paise=30, est_cost_paise=10)
    t0 = ist(12)
    assert b.allow(TENANT, "cam1", t0) == (True, None)
    assert b.allow(TENANT, "cam1", t0 + timedelta(seconds=5)) == (False, "vlm_rate_limited")
    assert b.allow(TENANT, "cam2", t0 + timedelta(seconds=5)) == (True, None)
    b.settle(TENANT, t0, 4)  # actual cheaper than the estimate
    assert b.spent(TENANT, t0) == 14
    assert b.allow(TENANT, "cam3", t0)[0] is True
    assert b.allow(TENANT, "cam4", t0) == (False, "vlm_budget_exhausted")
    # next local day: budget resets
    assert b.allow(TENANT, "cam4", t0 + timedelta(days=1))[0] is True


def test_vlm_budget_per_rule_cap_overrides_default():
    b = VlmBudget(default_cap_paise=1000, est_cost_paise=10)
    assert b.allow(TENANT, "c", ist(12), cap_paise=5) == (False, "vlm_budget_exhausted")
    assert b.allow(TENANT, "c", ist(12), cap_paise=50)[0] is True
