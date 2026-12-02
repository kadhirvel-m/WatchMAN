//! Emergency controls (`wm.cmd.emergency.<tenant|global>`, contract v1.1 R2).
//!
//! stream-gateway keeps recording and serving frames during every emergency
//! (evidence must never stop). It tracks which emergencies are active per
//! scope so that:
//! - `panic` / `lockdown` clip requests for in-scope cameras are cut with the
//!   priority lane (they never queue behind routine clips), and
//! - the state is visible on `/v1/status` and as `wm_sg_emergency_active`.
//!
//! The R2 shape is canonical; the legacy `{type,id}` and `"type:id"` scope
//! shapes are tolerated.

use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::RwLock;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Mute,
    PauseAnalysis,
    ForceEscalate,
    Lockdown,
    Panic,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mute => "mute",
            Self::PauseAnalysis => "pause_analysis",
            Self::ForceEscalate => "force_escalate",
            Self::Lockdown => "lockdown",
            Self::Panic => "panic",
        }
    }
    pub const ALL: [Self; 5] = [
        Self::Mute,
        Self::PauseAnalysis,
        Self::ForceEscalate,
        Self::Lockdown,
        Self::Panic,
    ];
}

/// `(kind, activate?)` for an R2 action string.
pub fn parse_action(action: &str) -> Option<(Kind, bool)> {
    Some(match action {
        "mute" => (Kind::Mute, true),
        "unmute" => (Kind::Mute, false),
        "pause_analysis" => (Kind::PauseAnalysis, true),
        "resume_analysis" => (Kind::PauseAnalysis, false),
        "force_escalate" => (Kind::ForceEscalate, true),
        "end_force_escalate" => (Kind::ForceEscalate, false),
        "lockdown" => (Kind::Lockdown, true),
        "lift_lockdown" => (Kind::Lockdown, false),
        "panic" => (Kind::Panic, true),
        "end_panic" => (Kind::Panic, false),
        _ => return None,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(tag = "type", content = "id", rename_all = "snake_case")]
pub enum Scope {
    Global,
    Tenant(Uuid),
    Site(Uuid),
    Camera(Uuid),
}

impl Scope {
    /// Does this scope cover the given camera?
    pub fn covers(&self, tenant: Uuid, site: Uuid, camera: Uuid) -> bool {
        match *self {
            Self::Global => true,
            Self::Tenant(t) => t == tenant,
            Self::Site(s) => s == site,
            Self::Camera(c) => c == camera,
        }
    }
}

fn uuid_field(v: &Value, key: &str) -> Option<Uuid> {
    v.get(key)?.as_str().and_then(|s| Uuid::parse_str(s).ok())
}

fn scope_from_type_id(ty: &str, id: Option<Uuid>) -> Option<Scope> {
    match ty {
        "global" => Some(Scope::Global),
        "tenant" => id.map(Scope::Tenant),
        "site" => id.map(Scope::Site),
        "camera" => id.map(Scope::Camera),
        _ => None,
    }
}

/// Parse a scope in any accepted shape; `tenant_id` is the payload's top-level tenant.
pub fn parse_scope(scope: &Value, tenant_id: Option<Uuid>) -> Option<Scope> {
    match scope {
        Value::String(s) => {
            if s == "global" {
                return Some(Scope::Global);
            }
            let (ty, id) = s.split_once(':')?;
            scope_from_type_id(ty, Uuid::parse_str(id).ok())
        }
        Value::Object(_) => {
            let ty = scope.get("type")?.as_str()?;
            // R2 shape names the id per level; legacy shape uses `id`.
            let id = match ty {
                "tenant" => uuid_field(scope, "tenant_id").or(tenant_id),
                "site" => uuid_field(scope, "site_id"),
                "camera" => uuid_field(scope, "camera_id"),
                _ => None,
            }
            .or_else(|| uuid_field(scope, "id"));
            scope_from_type_id(ty, id)
        }
        _ => None,
    }
}

#[derive(Debug, Deserialize)]
struct Raw {
    #[serde(default)]
    emergency_id: Option<String>,
    #[serde(default)]
    tenant_id: Option<Uuid>,
    action: String,
    scope: Value,
    #[serde(default)]
    until: Option<DateTime<Utc>>,
    #[serde(default)]
    reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Command {
    pub emergency_id: Option<String>,
    pub tenant_id: Option<Uuid>,
    pub kind: Kind,
    pub activate: bool,
    pub scope: Scope,
    pub until: Option<DateTime<Utc>>,
    pub reason: Option<String>,
}

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum ParseError {
    #[error("malformed emergency payload: {0}")]
    Json(String),
    #[error("unknown emergency action {0:?}")]
    Action(String),
    #[error("invalid emergency scope")]
    Scope,
    #[error("scope tenant does not match the subject tenant")]
    TenantMismatch,
}

/// Parse and validate against the subject (`wm.cmd.emergency.<tenant|global>`).
pub fn parse(subject: &str, payload: &[u8]) -> Result<Command, ParseError> {
    let raw: Raw = serde_json::from_slice(payload).map_err(|e| ParseError::Json(e.to_string()))?;
    let (kind, activate) =
        parse_action(&raw.action).ok_or_else(|| ParseError::Action(raw.action.clone()))?;
    let scope = parse_scope(&raw.scope, raw.tenant_id).ok_or(ParseError::Scope)?;
    let subj = subject.rsplit('.').next().unwrap_or_default();
    // A tenant subject must carry a non-global scope of that tenant: one tenant
    // cannot pause or lock down another tenant (or everyone).
    if subj != "global" {
        let Ok(subj_tenant) = Uuid::parse_str(subj) else {
            return Err(ParseError::TenantMismatch);
        };
        if raw.tenant_id.is_some_and(|t| t != subj_tenant)
            || matches!(scope, Scope::Global)
            || matches!(scope, Scope::Tenant(t) if t != subj_tenant)
        {
            return Err(ParseError::TenantMismatch);
        }
    }
    Ok(Command {
        emergency_id: raw.emergency_id,
        tenant_id: raw.tenant_id.or_else(|| Uuid::parse_str(subj).ok()),
        kind,
        activate,
        scope,
        until: raw.until,
        reason: raw.reason,
    })
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Active {
    pub kind: Kind,
    pub scope: Scope,
    pub tenant_id: Option<Uuid>,
    pub emergency_id: Option<String>,
    pub until: Option<DateTime<Utc>>,
    pub since: DateTime<Utc>,
}

/// Active emergencies, keyed by (kind, scope). Auto-expire at `until`.
#[derive(Default)]
pub struct EmergencyState {
    active: RwLock<HashMap<(Kind, Scope), Active>>,
}

impl EmergencyState {
    pub fn apply(&self, cmd: &Command, now: DateTime<Utc>) {
        let Ok(mut m) = self.active.write() else {
            return;
        };
        let key = (cmd.kind, cmd.scope);
        if cmd.activate {
            m.insert(
                key,
                Active {
                    kind: cmd.kind,
                    scope: cmd.scope,
                    tenant_id: cmd.tenant_id,
                    emergency_id: cmd.emergency_id.clone(),
                    until: cmd.until,
                    since: now,
                },
            );
        } else {
            m.remove(&key);
        }
    }

    fn prune(&self, now: DateTime<Utc>) {
        if let Ok(mut m) = self.active.write() {
            m.retain(|_, a| a.until.is_none_or(|u| u > now));
        }
    }

    pub fn snapshot(&self, now: DateTime<Utc>) -> Vec<Active> {
        self.prune(now);
        self.active
            .read()
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default()
    }

    pub fn is_active(
        &self,
        kind: Kind,
        tenant: Uuid,
        site: Uuid,
        camera: Uuid,
        now: DateTime<Utc>,
    ) -> bool {
        self.active.read().is_ok_and(|m| {
            m.values().any(|a| {
                a.kind == kind
                    && a.until.is_none_or(|u| u > now)
                    && a.scope.covers(tenant, site, camera)
                    && (matches!(a.scope, Scope::Global) || a.tenant_id.is_none_or(|t| t == tenant))
            })
        })
    }

    /// Panic or lockdown active for this camera → priority clip lane.
    pub fn is_critical(&self, tenant: Uuid, site: Uuid, camera: Uuid, now: DateTime<Utc>) -> bool {
        self.is_active(Kind::Panic, tenant, site, camera, now)
            || self.is_active(Kind::Lockdown, tenant, site, camera, now)
    }

    pub fn count(&self, kind: Kind, now: DateTime<Utc>) -> usize {
        self.snapshot(now).iter().filter(|a| a.kind == kind).count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = "00000000-0000-0000-0000-0000000000a1";
    const S: &str = "00000000-0000-0000-0000-0000000000b1";
    const C: &str = "00000000-0000-0000-0000-0000000000c1";

    fn u(s: &str) -> Uuid {
        Uuid::parse_str(s).unwrap()
    }

    #[test]
    fn test_R2_canonical_shape_site_scope() {
        let body = format!(
            r#"{{"schema_version":1,"emergency_id":"00000000-0000-0000-0000-0000000000e1","tenant_id":"{T}","scope":{{"type":"site","tenant_id":"{T}","site_id":"{S}"}},"action":"lockdown","reason":"r","actor_id":"a","source":"web","at":"2026-01-01T00:00:00Z"}}"#
        );
        let cmd = parse(&format!("wm.cmd.emergency.{T}"), body.as_bytes()).unwrap();
        assert_eq!(cmd.scope, Scope::Site(u(S)));
        assert_eq!((cmd.kind, cmd.activate), (Kind::Lockdown, true));
        let st = EmergencyState::default();
        let now = Utc::now();
        st.apply(&cmd, now);
        assert!(st.is_critical(u(T), u(S), u(C), now));
        assert!(
            !st.is_critical(u(T), u(C), u(C), now),
            "other site unaffected"
        );
        let lift = body.replace("\"lockdown\"", "\"lift_lockdown\"");
        st.apply(
            &parse(&format!("wm.cmd.emergency.{T}"), lift.as_bytes()).unwrap(),
            now,
        );
        assert!(!st.is_critical(u(T), u(S), u(C), now));
    }

    #[test]
    fn test_R2_legacy_scope_shapes_tolerated() {
        let a = format!(r#"{{"action":"panic","scope":{{"type":"camera","id":"{C}"}}}}"#);
        assert_eq!(
            parse(&format!("wm.cmd.emergency.{T}"), a.as_bytes())
                .unwrap()
                .scope,
            Scope::Camera(u(C))
        );
        let b = format!(r#"{{"action":"mute","scope":"site:{S}"}}"#);
        assert_eq!(
            parse(&format!("wm.cmd.emergency.{T}"), b.as_bytes())
                .unwrap()
                .scope,
            Scope::Site(u(S))
        );
        let g = r#"{"tenant_id":null,"action":"pause_analysis","scope":{"type":"global"}}"#;
        assert_eq!(
            parse("wm.cmd.emergency.global", g.as_bytes())
                .unwrap()
                .scope,
            Scope::Global
        );
    }

    #[test]
    fn test_R2_tenant_subject_cannot_issue_global_or_foreign_scope() {
        let g = r#"{"action":"panic","scope":{"type":"global"}}"#;
        assert_eq!(
            parse(&format!("wm.cmd.emergency.{T}"), g.as_bytes()),
            Err(ParseError::TenantMismatch)
        );
        let other =
            format!(r#"{{"action":"panic","scope":{{"type":"tenant","tenant_id":"{S}"}}}}"#);
        assert_eq!(
            parse(&format!("wm.cmd.emergency.{T}"), other.as_bytes()),
            Err(ParseError::TenantMismatch)
        );
        assert!(matches!(
            parse(
                "wm.cmd.emergency.global",
                br#"{"action":"explode","scope":"global"}"#
            ),
            Err(ParseError::Action(_))
        ));
    }

    #[test]
    fn test_R2_until_auto_expires() {
        let st = EmergencyState::default();
        let now = Utc::now();
        st.apply(
            &Command {
                emergency_id: None,
                tenant_id: Some(u(T)),
                kind: Kind::Panic,
                activate: true,
                scope: Scope::Tenant(u(T)),
                until: Some(now + chrono::Duration::seconds(5)),
                reason: None,
            },
            now,
        );
        assert!(st.is_critical(u(T), u(S), u(C), now));
        let later = now + chrono::Duration::seconds(6);
        assert!(!st.is_critical(u(T), u(S), u(C), later));
        assert_eq!(st.count(Kind::Panic, later), 0);
    }
}
