//! Finding a saved object by what the user typed: its id, its name
//! (case-insensitive), or an unambiguous id prefix.

use crate::exit::{CliError, NOT_FOUND, USAGE};

pub fn find<'a, T>(
    items: &'a [T],
    query: &str,
    what: &str,
    id: impl Fn(&T) -> &str,
    name: impl Fn(&T) -> &str,
) -> Result<&'a T, CliError> {
    let q = query.trim();
    if q.is_empty() {
        return Err(CliError::new(USAGE, format!("empty {what} name")));
    }
    if let Some(t) = items.iter().find(|t| id(t) == q) {
        return Ok(t);
    }
    let by_name: Vec<&T> = items
        .iter()
        .filter(|t| name(t).to_lowercase() == q.to_lowercase())
        .collect();
    match by_name.as_slice() {
        [one] => return Ok(one),
        [] => {}
        many => {
            let ids: Vec<&str> = many.iter().map(|t| id(t)).collect();
            return Err(CliError::new(
                USAGE,
                format!(
                    "{} {what}s are named {q:?}; use an id: {}",
                    many.len(),
                    ids.join(", ")
                ),
            ));
        }
    }
    if q.len() >= 4 {
        let by_prefix: Vec<&T> = items.iter().filter(|t| id(t).starts_with(q)).collect();
        if let [one] = by_prefix.as_slice() {
            return Ok(one);
        }
    }
    Err(CliError::new(
        NOT_FOUND,
        format!("no {what} named {q:?} (see `jafari list {what}s`)"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::exit;

    #[derive(Debug)]
    struct P(&'static str, &'static str);

    fn f<'a>(items: &'a [P], q: &str) -> Result<&'a P, CliError> {
        find(items, q, "profile", |p| p.0, |p| p.1)
    }

    #[test]
    fn by_id_name_and_prefix() {
        let items = [
            P("a1b2c3d4-0000", "Prod"),
            P("ffff0000-1111", "stage"),
            P("ffff9999-2222", "Dup"),
            P("eeee0000-3333", "dup"),
        ];
        assert_eq!(f(&items, "a1b2c3d4-0000").unwrap().1, "Prod");
        assert_eq!(f(&items, "prod").unwrap().0, "a1b2c3d4-0000");
        assert_eq!(f(&items, "  STAGE ").unwrap().0, "ffff0000-1111");
        assert_eq!(f(&items, "a1b2").unwrap().1, "Prod");
        // "ffff" matches two ids: not a unique prefix.
        assert_eq!(f(&items, "ffff").unwrap_err().code, exit::NOT_FOUND);
        assert_eq!(f(&items, "dup").unwrap_err().code, exit::USAGE);
        assert_eq!(f(&items, "nope").unwrap_err().code, exit::NOT_FOUND);
        assert_eq!(f(&items, "").unwrap_err().code, exit::USAGE);
        // Short prefixes are not guessed.
        assert_eq!(f(&items, "a1").unwrap_err().code, exit::NOT_FOUND);
    }
}
