//! Native connector registry and the Milestone 1c kill switch.
//!
//! `entry`, `condition`, and `review` stay native even when the kill switch is
//! on. Registered I/O connectors (`http_request`, `ai`, and later waves) fall
//! back to `zf-connector-node` when `ZF_NATIVE_CONNECTORS` is `0` / `false`.

use std::collections::HashMap;
use std::sync::Arc;

use zf_connector_api::Connector;

/// Node types that shipped native in Milestone 1b. The 1c kill switch does
/// not send these back through the Next.js callback.
pub const BUILTIN_NATIVE_TYPES: &[&str] = &["entry", "condition", "review"];

pub fn is_builtin_native(node_type: &str) -> bool {
    BUILTIN_NATIVE_TYPES.contains(&node_type)
}

/// Whether registered I/O connectors should run in-process.
///
/// Default is on. Set `ZF_NATIVE_CONNECTORS=0` (or `false` / `off` / `no`) to
/// send those node types back through `zf-connector-node` without a redeploy
/// of application code. The worker reads the process environment on each
/// dispatch, so a restart with the new value is enough.
pub fn native_connectors_enabled() -> bool {
    native_connectors_enabled_from(std::env::var("ZF_NATIVE_CONNECTORS").ok().as_deref())
}

pub fn native_connectors_enabled_from(value: Option<&str>) -> bool {
    match value.map(str::trim) {
        None | Some("") => true,
        Some(raw) => !matches!(
            raw.to_ascii_lowercase().as_str(),
            "0" | "false" | "off" | "no"
        ),
    }
}

pub fn lookup_connector(
    connectors: &HashMap<String, Arc<dyn Connector>>,
    fallback: &Arc<dyn Connector>,
    node_type: &str,
    native_io_enabled: bool,
) -> Arc<dyn Connector> {
    if (is_builtin_native(node_type) || native_io_enabled)
        && let Some(connector) = connectors.get(node_type)
    {
        return connector.clone();
    }
    fallback.clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use serde_json::{Value, json};
    use zf_connector_api::{
        ConnectorError, ConnectorOutput, ExecutionContext, OutputField, SideEffectClass,
    };

    struct NamedConnector(&'static str);

    #[async_trait]
    impl Connector for NamedConnector {
        fn id(&self) -> &str {
            self.0
        }
        fn config_schema(&self) -> Value {
            json!({})
        }
        fn outputs(&self) -> Vec<OutputField> {
            Vec::new()
        }
        fn side_effects(&self) -> SideEffectClass {
            SideEffectClass::None
        }
        async fn execute(
            &self,
            _ctx: &ExecutionContext,
            _cfg: Value,
        ) -> Result<ConnectorOutput, ConnectorError> {
            Ok(ConnectorOutput::ok(json!({ "id": self.0 })))
        }
    }

    struct TestRegistry {
        connectors: HashMap<String, Arc<dyn Connector>>,
        fallback: Arc<dyn Connector>,
        http: Arc<dyn Connector>,
    }

    fn registry() -> TestRegistry {
        let http: Arc<dyn Connector> = Arc::new(NamedConnector("http_request"));
        let fallback: Arc<dyn Connector> = Arc::new(NamedConnector("node-callback"));
        let mut connectors = HashMap::new();
        connectors.insert(
            "entry".to_string(),
            Arc::new(NamedConnector("entry")) as Arc<dyn Connector>,
        );
        connectors.insert("http_request".to_string(), http.clone());
        TestRegistry {
            connectors,
            fallback,
            http,
        }
    }

    #[test]
    fn kill_switch_defaults_on_and_opts_out() {
        assert!(native_connectors_enabled_from(None));
        assert!(native_connectors_enabled_from(Some("")));
        assert!(native_connectors_enabled_from(Some("1")));
        assert!(native_connectors_enabled_from(Some("true")));
        assert!(!native_connectors_enabled_from(Some("0")));
        assert!(!native_connectors_enabled_from(Some("false")));
        assert!(!native_connectors_enabled_from(Some("OFF")));
        assert!(!native_connectors_enabled_from(Some("no")));
    }

    #[test]
    fn registered_http_runs_natively_when_enabled() {
        let registry = registry();
        let chosen = lookup_connector(
            &registry.connectors,
            &registry.fallback,
            "http_request",
            true,
        );
        assert_eq!(chosen.id(), registry.http.id());
    }

    #[test]
    fn kill_switch_sends_http_to_node_callback() {
        let registry = registry();
        let chosen = lookup_connector(
            &registry.connectors,
            &registry.fallback,
            "http_request",
            false,
        );
        assert_eq!(chosen.id(), "node-callback");
    }

    #[test]
    fn kill_switch_keeps_entry_native() {
        let registry = registry();
        let chosen = lookup_connector(&registry.connectors, &registry.fallback, "entry", false);
        assert_eq!(chosen.id(), "entry");
    }

    #[test]
    fn unknown_types_always_fall_back() {
        let registry = registry();
        let chosen = lookup_connector(&registry.connectors, &registry.fallback, "email", true);
        assert_eq!(chosen.id(), "node-callback");
    }
}
