"""Rule packs. Importing this package registers every rule class in :data:`RULES`."""

from vision_worker.rules import behaviour, custom, jewellery, logistics, logistics_ext, platform, premises
from vision_worker.rules.base import RULES, CameraContext, GateSightings, Rule, RuleConfig, RuleConfigError

__all__ = [
    "RULES",
    "CameraContext",
    "GateSightings",
    "Rule",
    "RuleConfig",
    "RuleConfigError",
    "behaviour",
    "custom",
    "jewellery",
    "logistics",
    "logistics_ext",
    "platform",
    "premises",
]
