//! JSON as JS has it: strings and keys are UTF-16 units (lone surrogates included), numbers are
//! doubles, and objects keep JS key order. serde_json can't hold the first two.
#![forbid(unsafe_code)]

mod number;
mod parse;
mod print;

pub use number::number_to_string;
pub use parse::parse;
pub use print::{stringify, stringify_pretty};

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
/// Boxed, so a number or a boolean isn't as big as an object.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Object(Box<Properties>);

#[derive(Clone, Debug, Default)]
struct Properties {
    indexed: std::collections::BTreeMap<u32, Json>,
    named: Vec<(Units, Json)>,
    /// Where each name is, once there are more than `FEW`.
    places: std::collections::HashMap<Units, usize>,
}

const FEW: usize = 8;

impl PartialEq for Properties {
    fn eq(&self, other: &Self) -> bool {
        self.indexed == other.indexed && self.named == other.named
    }
}

impl Properties {
    fn place(&self, key: &[u16]) -> Option<usize> {
        match self.named.len() <= FEW {
            true => self.named.iter().position(|(k, _)| k == key),
            false => self.places.get(key).copied(),
        }
    }

    /// Notes where each name is, when there are many.
    fn note(&mut self) {
        self.places.clear();
        if self.named.len() > FEW {
            let names = self.named.iter().enumerate();
            self.places = names.map(|(i, (k, _))| (k.clone(), i)).collect();
        }
    }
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
            Some(i) => self.0.indexed.get(&i),
            None => self.0.place(key).map(|p| &self.0.named[p].1),
        }
    }

    pub fn get_mut(&mut self, key: &[u16]) -> Option<&mut Json> {
        match array_index(key) {
            Some(i) => self.0.indexed.get_mut(&i),
            None => self.0.place(key).map(|p| &mut self.0.named[p].1),
        }
    }

    /// Sets a property; a repeated key keeps its first place, as in JS.
    pub fn set(&mut self, key: Units, value: Json) {
        if let Some(i) = array_index(&key) {
            self.0.indexed.insert(i, value);
        } else if let Some(p) = self.0.place(&key) {
            self.0.named[p].1 = value;
        } else {
            self.0.named.push((key, value));
            let n = self.0.named.len();
            if n == FEW + 1 {
                self.0.note();
            } else if n > FEW {
                let key = self.0.named[n - 1].0.clone();
                self.0.places.insert(key, n - 1);
            }
        }
    }

    /// `delete obj[key]`.
    pub fn remove(&mut self, key: &[u16]) -> Option<Json> {
        if let Some(i) = array_index(key) {
            return self.0.indexed.remove(&i);
        }
        let p = self.0.place(key)?;
        let (_, value) = self.0.named.remove(p);
        self.0.note();
        Some(value)
    }

    pub fn iter(&self) -> impl Iterator<Item = (Units, &Json)> {
        let indexed = self.0.indexed.iter().map(|(k, v)| (units(&k.to_string()), v));
        indexed.chain(self.0.named.iter().map(|(k, v)| (k.clone(), v)))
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
