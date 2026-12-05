"""Per-camera rule engine: runs enabled rules with crash isolation, then applies A05 suppression."""

from __future__ import annotations

from collections.abc import Callable

import structlog

from vision_worker.domain import Candidate, FrameObservation
from vision_worker.geometry import Zone
from vision_worker.rules.base import (
    RULE_ALIASES,
    CameraContext,
    Rule,
    RuleConfig,
    RuleConfigError,
    resolve_rule,
)
from vision_worker.rules.platform import CameraTamper, ImageQuality
from vision_worker.suppression import Decision, SuppressionConfig, Suppressor

log = structlog.get_logger(__name__)

# Rules every camera gets unless explicitly disabled (platform pack applies to all sites).
DEFAULT_RULES = (CameraTamper.rule_id, ImageQuality.rule_id)


def build_rules(ctx: CameraContext, configs: list[RuleConfig]) -> list[Rule]:
    """Instantiate rules; raises :class:`RuleConfigError` on any invalid config (P13: the caller keeps
    the previous, known-good configuration)."""
    by_id = {
        RULE_ALIASES.get(c.rule_id, c.rule_id): c.model_copy(
            update={"rule_id": RULE_ALIASES.get(c.rule_id, c.rule_id)}
        )
        for c in configs
    }
    for rid in DEFAULT_RULES:
        by_id.setdefault(rid, RuleConfig(rule_id=rid))
    rules: list[Rule] = []
    errors: list[str] = []
    for rid, cfg in by_id.items():
        if not cfg.enabled:
            continue
        cls = resolve_rule(rid)
        if cls is None:
            errors.append(f"unknown rule id {rid!r}")
            continue
        try:
            rule = cls(cfg, ctx)
        except RuleConfigError as e:
            errors.append(str(e))
            continue
        if cls.requires_zones and not rule.zones(ctx):
            errors.append(f"{rid}: requires zones of kind {[k.value for k in cls.zone_kinds]} on camera")
            continue
        rules.append(rule)
    if errors:
        raise RuleConfigError("; ".join(errors))
    # deterministic order: plate sightings must run before rules that read them (unknown_vehicle)
    rules.sort(key=lambda r: (0 if r.rule_id == "logistics.gate.plate_seen" else 1, r.rule_id))
    return rules


class CameraRuleEngine:
    def __init__(
        self,
        ctx: CameraContext,
        configs: list[RuleConfig],
        supp: SuppressionConfig,
        on_rule_error: Callable[[str, BaseException], None] | None = None,
    ) -> None:
        self.ctx = ctx
        self.configs = {c.rule_id: c for c in configs}
        self.rules = build_rules(ctx, configs)
        self.suppressor = Suppressor(supp, cooldowns={r.rule_id: r.cooldown_s for r in self.rules})
        self._on_rule_error = on_rule_error

    @property
    def needs(self) -> frozenset[str]:
        out: set[str] = set()
        for r in self.rules:
            if r.is_active_flagged(self.ctx):
                out |= r.capabilities()
        return frozenset(out)

    def rule_config(self, rule_id: str) -> RuleConfig | None:
        return self.configs.get(rule_id)

    def zones_needing(self, capability: str) -> list[Zone]:
        """Zones referenced by active rules that need a camera-level signal (``roi_change``...)."""
        seen: dict[str, Zone] = {}
        for r in self.rules:
            if capability in r.capabilities() and r.is_active_flagged(self.ctx):
                for zn in r.zones(self.ctx):
                    seen[zn.id] = zn
        return list(seen.values())

    def evaluate(
        self,
        obs: FrameObservation,
        pre_filter: Callable[[list[Candidate]], tuple[list[Candidate], list[tuple[Candidate, str]]]]
        | None = None,
    ) -> Decision:
        """Run every rule; ``pre_filter`` (learned suppression, BL-05) removes candidates *before*
        A05 cooldown so a suppressed false alarm never starts a cooldown or counts towards a storm."""
        cands = []
        for rule in self.rules:
            try:
                cands.extend(rule.evaluate(obs, self.ctx))
            except Exception as e:  # crash isolation per rule: one buggy rule never stops a camera
                log.exception("rule_failed", rule_id=rule.rule_id, camera_id=obs.camera_id)
                if self._on_rule_error:
                    self._on_rule_error(rule.rule_id, e)
        pre_dropped: list[tuple[Candidate, str]] = []
        if pre_filter is not None and cands:
            cands, pre_dropped = pre_filter(cands)
        decision = self.suppressor.process(cands, obs.t)
        decision.suppressed[:0] = pre_dropped
        return decision
