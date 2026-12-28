//! Native Stage 1 connectors: `entry`, `condition`, and `review`.
//! Milestone 1c registers `http_request` and `ai` from their own crates.

use async_trait::async_trait;
use serde_json::{Map, Value, json};
use zf_connector_api::{
    Connector, ConnectorError, ConnectorOutput, ExecutionContext, OutputField, SideEffectClass,
};
use zf_core::{apply_entry_output, substitute_integration_variables};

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
        let left = substitute_integration_variables(left_raw, &variables);
        let right = substitute_integration_variables(right_raw, &variables);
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
    fn nested_null_condition_equals_placeholder_literal() {
        let vars = json!({"ticket": {"status": null}});
        let left = substitute_integration_variables("{{ticket.status}}", &vars);
        assert_eq!(left, "{{ticket.status}}");
        assert!(evaluate("equals", &left, "{{ticket.status}}"));
        assert!(!evaluate("is_empty", &left, ""));
    }
}
