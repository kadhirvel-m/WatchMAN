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
ROLE_DEFAULTS: dict[str, frozenset[str]] = {
    "tenant_owner": READ_ALL | {"alert:ack", "alert:manage"},
    "tenant_admin": READ_ALL | {"alert:ack", "alert:manage"},
    "site_manager": READ_ALL | {"alert:ack", "alert:manage"},
    "viewer": READ_ALL - {"attendance:read"},
    "auditor": READ_ALL,
    "technician": frozenset({ASSISTANT_USE, "camera:read", "site:read"}),
    "support_agent": READ_ALL,
    "ops_engineer": frozenset({ASSISTANT_USE, "camera:read", "site:read", "alert:read"}),
    "super_admin": READ_ALL | {"alert:ack", "alert:manage"},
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
