//! Integration variable substitution (`lib/integrations/executor.ts`).
//!
//! Live HTTP request nodes (and other integrations) use this function, not the
//! execute.ts AI-prompt substituter. Missing placeholders stay, nested `null`
//! keeps the original `{{path}}`, and replacement is a single left-to-right pass.

use serde_json::Value;

/// `substituteVariables` from `lib/integrations/executor.ts`.
pub fn substitute_integration_variables(template: &str, variables: &Value) -> String {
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
    fn keeps_missing_placeholders() {
        let vars = json!({"ticket": {"name": "Ada"}});
        assert_eq!(
            substitute_integration_variables("Hello {{ticket.name}} {{missing}}", &vars),
            "Hello Ada {{missing}}"
        );
    }

    #[test]
    fn nested_null_keeps_placeholder() {
        let vars = json!({"a": {"b": null}, "direct": null});
        assert_eq!(
            substitute_integration_variables("X{{a.b}}Y", &vars),
            "X{{a.b}}Y"
        );
        assert_eq!(substitute_integration_variables("{{direct}}", &vars), "");
        let dotted = json!({"a.b": null});
        assert_eq!(substitute_integration_variables("{{a.b}}", &dotted), "");
    }

    #[test]
    fn single_pass_does_not_rescan_inserted_text() {
        let vars = json!({"a": "{{b}}", "b": "X"});
        assert_eq!(
            substitute_integration_variables("{{a}} {{b}}", &vars),
            "{{b}} X"
        );
    }
}
