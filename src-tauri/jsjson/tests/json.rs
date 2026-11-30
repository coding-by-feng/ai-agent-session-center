use liteplus_jsjson::{parse, stringify, units, Json};

fn round(text: &str) -> Option<String> {
    parse(&units(text)).map(|v| String::from_utf16_lossy(&stringify(&v)))
}

#[test]
fn prints_what_js_prints() {
    for (input, printed) in [
        (
            "[1e400,-0,12345678901234567890,1e21,1e-7]",
            "[null,0,12345678901234567000,1e+21,1e-7]",
        ),
        (
            r#"{"b":1,"2":1,"1":1,"01":1,"b":2}"#,
            r#"{"1":1,"2":1,"b":2,"01":1}"#,
        ),
        (
            r#"{"__proto__":1,"$undefined":true}"#,
            r#"{"__proto__":1,"$undefined":true}"#,
        ),
        (
            r#"[{"\ud800":"\udc00x"},"\ud83d\ude00"]"#,
            "[{\"\\ud800\":\"\\udc00x\"},\"😀\"]",
        ),
    ] {
        assert_eq!(round(input).as_deref(), Some(printed), "{input}");
    }
}

#[test]
fn refuses_what_js_refuses() {
    for bad in [
        "",
        "[01]",
        "[1.]",
        "[.5]",
        "[+1]",
        "[1,]",
        "{\"a\":1,}",
        "[\"\\x\"]",
        "[\"\n\"]",
        "\u{feff}[]",
        "[]x",
        "nul",
    ] {
        assert_eq!(round(bad), None, "{bad:?}");
    }
}

#[test]
fn bounds_nesting() {
    let deep = |n: usize| units(&("[".repeat(n) + &"]".repeat(n)));
    assert!(matches!(parse(&deep(512)), Some(Json::Arr(_))));
    assert_eq!(parse(&deep(513)), None);
    assert_eq!(parse(&deep(200_000)), None);
}

/// V8 can return `"\\"` for the second key here (see `port/bench/json-fuzz.mjs`); the spec can't.
#[test]
fn escaped_keys_after_a_backslash_key() {
    let text = r#"[{"a":1,"\\":2},{"a":1,"\n":2},{"a":1,"\"":2}]"#;
    assert_eq!(round(text).as_deref(), Some(text));
}
