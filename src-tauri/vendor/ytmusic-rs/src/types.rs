use serde_json::{Map, Value};
use std::sync::OnceLock;

/// Dynamic JSON value used throughout the crate
pub type Json = serde_json::Value;

/// JSON object (`dict` in ytmusicapi)
pub type JsonDict = Map<String, Value>;
/// JSON array (`list` in ytmusicapi)
pub type JsonList = Vec<Value>;

static EMPTY_DICT: OnceLock<JsonDict> = OnceLock::new();

/// Get an object reference from a `Value`, or a shared empty object if it isn't one.
pub fn as_obj(v: &Value) -> &JsonDict {
    v.as_object().unwrap_or_else(|| EMPTY_DICT.get_or_init(JsonDict::new))
}

/// Convenience accessor for treating any `Value` as an object.
pub trait AsJsonDict {
    fn dict(&self) -> &JsonDict;
}

impl AsJsonDict for Value {
    fn dict(&self) -> &JsonDict {
        as_obj(self)
    }
}

/// `serde_json`'s JSON Pointer works on `Value` only; this adds it to `JsonDict`.
pub trait PointerExt {
    fn pointer(&self, pointer: &str) -> Option<&Json>;
    fn pointer_mut(&mut self, pointer: &str) -> Option<&mut Json>;
}

fn unescape_token(token: &str) -> String {
    token.replace("~1", "/").replace("~0", "~")
}

impl PointerExt for JsonDict {
    fn pointer(&self, pointer: &str) -> Option<&Json> {
        let tokens: Vec<&str> =
            pointer.splitn(2, '/').nth(1).map(|rest| rest.split('/').collect()).unwrap_or_default();
        let mut cur: &Json = self.get(unescape_token(tokens.first().copied().unwrap_or("")).as_str())?;
        for token in &tokens[1..] {
            cur = match cur {
                Value::Object(m) => m.get(unescape_token(token).as_str())?,
                Value::Array(a) => a.get(unescape_token(token).parse::<usize>().ok()?)?,
                _ => return None,
            };
        }
        Some(cur)
    }

    fn pointer_mut(&mut self, pointer: &str) -> Option<&mut Json> {
        let tokens: Vec<&str> =
            pointer.splitn(2, '/').nth(1).map(|rest| rest.split('/').collect()).unwrap_or_default();
        let mut cur: &mut Json =
            self.get_mut(unescape_token(tokens.first().copied().unwrap_or("")).as_str())?;
        for token in &tokens[1..] {
            cur = match cur {
                Value::Object(m) => m.get_mut(unescape_token(token).as_str())?,
                Value::Array(a) => a.get_mut(unescape_token(token).parse::<usize>().ok()?)?,
                _ => return None,
            };
        }
        Some(cur)
    }
}
