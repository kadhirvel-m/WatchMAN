"""Permission keys used by assistant tools and role defaults (when role_permissions are not seeded)."""

from __future__ import annotations

from ai_brain.repo.models import Principal

ASSISTANT_USE = "assistant:use"
READ_ALL = frozenset(
    {
        ASSISTANT_USE,
        "event:read",
        "clip:read",
        "camera:read",
        "site:read",
        "alert:read",
        "attendance:read",
        "vehicle:read",
        "report:read",
    }
)
# BL-04 / BL-08 / BL-11 / BL-13 control permissions (gateway permission keys, contracts §4 / rbac.md)
CONTROL_ALL = frozenset(
    {"alert:ack", "alert:manage", "schedule:write", "emergency:trigger", "rule:write", "evidence:create"}
)
ROLE_DEFAULTS: dict[str, frozenset[str]] = {
    "tenant_owner": READ_ALL | CONTROL_ALL,
    "tenant_admin": READ_ALL | CONTROL_ALL,
    "site_manager": READ_ALL | {"alert:ack", "alert:manage", "schedule:write", "emergency:trigger"},
    "viewer": READ_ALL - {"attendance:read"},
    "auditor": READ_ALL,
    "technician": frozenset({ASSISTANT_USE, "camera:read", "site:read"}),
    "support_agent": READ_ALL,
    "ops_engineer": frozenset({ASSISTANT_USE, "camera:read", "site:read", "alert:read"}),
    "super_admin": READ_ALL | CONTROL_ALL,
}


def effective_permissions(p: Principal) -> frozenset[str]:
    """Explicit role_permissions win; otherwise fall back to system-role defaults."""
    if p.permissions:
        return p.permissions
    out: set[str] = set()
    for r in p.roles:
        out |= ROLE_DEFAULTS.get(r, frozenset())
    return frozenset(out)


def can(p: Principal, perm: str) -> bool:
    perms = effective_permissions(p)
    return "*" in perms or perm in perms
