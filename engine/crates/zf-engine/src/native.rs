//! Native Stage 1 connectors: `entry` and `condition`. Everything else goes
//! through the Next.js callback until 1c.

use async_trait::async_trait;
use serde_json::{Map, Value, json};
use zf_connector_api::{
    Connector, ConnectorError, ConnectorOutput, ExecutionContext, OutputField, SideEffectClass,
};
use zf_core::apply_entry_output;

pub struct EntryConnector;

#[async_trait]
impl Connector for EntryConnector {
    fn id(&self) -> &str {
        "entry"
    }

    fn config_schema(&self) -> Value {
        json!({ "type": "object" })
    }

    fn outputs(&self) -> Vec<OutputField> {
        vec![OutputField {
            name: "userInput".to_string(),
            description: "Raw input data from the entry form, API, or webhook".to_string(),
        }]
    }

    fn side_effects(&self) -> SideEffectClass {
        SideEffectClass::None
    }

    async fn execute(
        &self,
        ctx: &ExecutionContext,
        _cfg: Value,
    ) -> Result<ConnectorOutput, ConnectorError> {
        let mut output_data = Map::new();
        if matches!(ctx.entry_type.as_deref(), Some("api" | "form" | "webhook")) {
            apply_entry_output(&mut output_data, &ctx.input_data);
        }
        Ok(ConnectorOutput::ok(Value::Object(output_data)))
    }
}

pub struct ConditionConnector;

#[async_trait]
impl Connector for ConditionConnector {
    fn id(&self) -> &str {
        "condition"
    }

    fn config_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "leftValue": { "type": "string" },
                "operator": { "type": "string" },
                "rightValue": { "type": "string" }
            }
        })
    }

    fn outputs(&self) -> Vec<OutputField> {
        vec![
            OutputField {
                name: "result".to_string(),
                description: "Whether the condition matched".to_string(),
            },
            OutputField {
                name: "path".to_string(),
                description: "`true` or `false` branch".to_string(),
            },
        ]
    }

    fn side_effects(&self) -> SideEffectClass {
        SideEffectClass::None
    }

    async fn execute(
        &self,
        ctx: &ExecutionContext,
        cfg: Value,
    ) -> Result<ConnectorOutput, ConnectorError> {
        let condition = cfg.get("conditionConfig").cloned().unwrap_or(cfg);
        let left_raw = condition
            .get("leftValue")
            .and_then(Value::as_str)
            .unwrap_or("");
        let right_raw = condition
            .get("rightValue")
            .and_then(Value::as_str)
            .unwrap_or("");
        let operator = condition
            .get("operator")
            .and_then(Value::as_str)
            .unwrap_or("equals");

        // Condition nodes today run through `lib/integrations/executor.ts`,
        // which keeps a missing placeholder. Match that, not the AI-prompt
        // substituter in zf-core.
        let variables = Value::Object(ctx.variables.clone());
        let left = substitute_integration(left_raw, &variables);
        let right = substitute_integration(right_raw, &variables);
        let result = evaluate(operator, &left, &right);
        Ok(ConnectorOutput::ok(json!({
            "success": true,
            "result": result,
            "path": if result { "true" } else { "false" },
            "leftValue": left,
            "rightValue": right,
            "operator": operator,
        })))
    }
}

pub struct ReviewConnector;

#[async_trait]
impl Connector for ReviewConnector {
    fn id(&self) -> &str {
        "review"
    }

    fn config_schema(&self) -> Value {
        json!({ "type": "object" })
    }

    fn outputs(&self) -> Vec<OutputField> {
        vec![
            OutputField {
                name: "approved".to_string(),
                description: "Whether a reviewer approved the step".to_string(),
            },
            OutputField {
                name: "feedback".to_string(),
                description: "Reviewer feedback".to_string(),
            },
        ]
    }

    fn side_effects(&self) -> SideEffectClass {
        SideEffectClass::None
    }

    async fn execute(
        &self,
        _ctx: &ExecutionContext,
        _cfg: Value,
    ) -> Result<ConnectorOutput, ConnectorError> {
        Ok(ConnectorOutput::pause())
    }
}

fn evaluate(operator: &str, left_value: &str, right_value: &str) -> bool {
    let left = left_value.trim();
    let right = right_value.trim();
    match operator {
        "equals" => left.to_lowercase() == right.to_lowercase(),
        "not_equals" => left.to_lowercase() != right.to_lowercase(),
        "contains" => left.to_lowercase().contains(&right.to_lowercase()),
        "not_contains" => !left.to_lowercase().contains(&right.to_lowercase()),
        "greater_than" => match (left.parse::<f64>(), right.parse::<f64>()) {
            (Ok(a), Ok(b)) => a > b,
            _ => false,
        },
        "less_than" => match (left.parse::<f64>(), right.parse::<f64>()) {
            (Ok(a), Ok(b)) => a < b,
            _ => false,
        },
        "is_empty" => left.is_empty(),
        "is_not_empty" => !left.is_empty(),
        _ => false,
    }
}

/// `substituteVariables` from `lib/integrations/executor.ts`.
fn substitute_integration(template: &str, variables: &Value) -> String {
    if template.is_empty() {
        return template.to_string();
    }
    let mut out = String::new();
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            out.push_str(&rest[start..]);
            return out;
        };
        let raw_key = &after[..end];
        let placeholder = format!("{{{{{raw_key}}}}}");
        let trimmed_key = raw_key.trim();
        match lookup_integration(variables, trimmed_key) {
            // Nested nulls stay as the original placeholder, matching
            // lib/integrations/executor.ts. Direct keys that are null still
            // coerce to an empty string.
            Some(Value::Null)
                if trimmed_key.contains('.') && variables.get(trimmed_key).is_none() =>
            {
                out.push_str(&placeholder);
            }
            Some(value) => out.push_str(&integration_coerce(&value)),
            None => out.push_str(&placeholder),
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

fn lookup_integration(variables: &Value, key: &str) -> Option<Value> {
    if let Some(direct) = variables.get(key) {
        return Some(direct.clone());
    }
    let mut current = variables;
    for part in key.split('.') {
        current = current.get(part)?;
    }
    Some(current.clone())
}

fn integration_coerce(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Object(_) | Value::Array(_) => serde_json::to_string(value).unwrap_or_default(),
        Value::String(text) => text.clone(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn condition_equals_is_case_insensitive() {
        assert!(evaluate("equals", " High ", "high"));
        assert!(!evaluate("equals", "low", "high"));
    }

    #[test]
    fn integration_substituter_keeps_missing_placeholders() {
        let vars = json!({"ticket": {"name": "Ada"}});
        assert_eq!(
            substitute_integration("Hello {{ticket.name}} {{missing}}", &vars),
            "Hello Ada {{missing}}"
        );
    }

    #[test]
    fn nested_null_keeps_placeholder_like_node_executor() {
        let vars = json!({"a": {"b": null}, "direct": null});
        assert_eq!(
            substitute_integration("X{{a.b}}Y", &vars),
            "X{{a.b}}Y",
            "nested null must keep the placeholder"
        );
        assert_eq!(
            substitute_integration("{{direct}}", &vars),
            "",
            "direct null keys still coerce to empty"
        );
        // A dotted own key is a direct match in the Node executor, so null
        // becomes empty rather than the nested-null placeholder path.
        let dotted = json!({"a.b": null});
        assert_eq!(substitute_integration("{{a.b}}", &dotted), "");
    }

    #[test]
    fn nested_null_condition_equals_placeholder_literal() {
        let vars = json!({"ticket": {"status": null}});
        let left = substitute_integration("{{ticket.status}}", &vars);
        assert_eq!(left, "{{ticket.status}}");
        assert!(evaluate("equals", &left, "{{ticket.status}}"));
        assert!(!evaluate("is_empty", &left, ""));
    }
}
