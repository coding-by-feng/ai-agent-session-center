//! JSON as JS has it: strings and keys are UTF-16 units (lone surrogates included), numbers are
//! doubles, and objects keep JS key order. serde_json can't hold the first two.
#![forbid(unsafe_code)]

mod number;
mod parse;
mod print;

pub use number::number_to_string;
pub use parse::parse;
pub use print::stringify;

pub type Units = Vec<u16>;

/// Nesting beyond this is refused, so hostile input can't overflow the stack. V8 goes deeper.
pub const MAX_DEPTH: usize = 512;

#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(Units),
    Arr(Vec<Json>),
    Obj(Object),
}

/// An object's own properties, in JS order: array-index keys ascending, then insertion order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Object {
    indexed: std::collections::BTreeMap<u32, Json>,
    named: Vec<(Units, Json)>,
    places: std::collections::HashMap<Units, usize>,
}

pub fn units(s: &str) -> Units {
    s.encode_utf16().collect()
}

/// A canonical array index (`"0"`, `"17"`; not `"01"`), up to 2^32 - 2.
fn array_index(key: &[u16]) -> Option<u32> {
    let digits = key.iter().all(|c| (0x30..=0x39).contains(c));
    if !digits || key.is_empty() || key.len() > 10 || (key[0] == 0x30 && key.len() > 1) {
        return None;
    }
    let n = key.iter().fold(0u64, |n, c| n * 10 + u64::from(c - 0x30));
    u32::try_from(n).ok().filter(|n| *n < u32::MAX)
}

impl Object {
    pub fn get(&self, key: &[u16]) -> Option<&Json> {
        match array_index(key) {
            Some(i) => self.indexed.get(&i),
            None => self.places.get(key).map(|p| &self.named[*p].1),
        }
    }

    pub fn get_mut(&mut self, key: &[u16]) -> Option<&mut Json> {
        match array_index(key) {
            Some(i) => self.indexed.get_mut(&i),
            None => self.places.get(key).map(|p| &mut self.named[*p].1),
        }
    }

    /// Sets a property; a repeated key keeps its first place, as in JS.
    pub fn set(&mut self, key: Units, value: Json) {
        if let Some(i) = array_index(&key) {
            self.indexed.insert(i, value);
        } else if let Some(p) = self.places.get(&key) {
            self.named[*p].1 = value;
        } else {
            self.places.insert(key.clone(), self.named.len());
            self.named.push((key, value));
        }
    }

    /// `delete obj[key]`.
    pub fn remove(&mut self, key: &[u16]) -> Option<Json> {
        if let Some(i) = array_index(key) {
            return self.indexed.remove(&i);
        }
        let p = self.places.remove(key)?;
        let (_, value) = self.named.remove(p);
        for place in self.places.values_mut().filter(|q| **q > p) {
            *place -= 1;
        }
        Some(value)
    }

    pub fn iter(&self) -> impl Iterator<Item = (Units, &Json)> {
        let indexed = self.indexed.iter().map(|(k, v)| (units(&k.to_string()), v));
        indexed.chain(self.named.iter().map(|(k, v)| (k.clone(), v)))
    }
}

#[cfg(test)]
mod object_tests {
    use super::*;

    #[test]
    fn remove_keeps_js_order() {
        let mut o = Object::default();
        for k in ["a", "b", "c", "1"] {
            o.set(units(k), Json::Num(1.0));
        }
        assert_eq!(o.remove(&units("a")), Some(Json::Num(1.0)));
        assert_eq!(o.remove(&units("1")), Some(Json::Num(1.0)));
        assert_eq!(o.remove(&units("zz")), None);
        if let Some(v) = o.get_mut(&units("c")) {
            *v = Json::Bool(true);
        }
        o.set(units("a"), Json::Null); // a re-added key goes last, as in JS
        let keys: Vec<String> = o
            .iter()
            .map(|(k, _)| String::from_utf16_lossy(&k))
            .collect();
        assert_eq!(keys, ["b", "c", "a"]);
        assert_eq!(o.get(&units("c")), Some(&Json::Bool(true)));
    }
}
