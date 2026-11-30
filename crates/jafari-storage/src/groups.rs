//! Connection groups (spec §2, item 11): name, colour, icon, description, order.

use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::util::{clean_name, is_hex_color, new_id, now_ms};
use crate::{Storage, StorageError, StorageResult};

/// Icons the UI knows how to draw. Anything else is rejected, so the UI never
/// has to render an unknown identifier.
pub const GROUP_ICONS: &[&str] = &[
    "server", "shield", "code", "flask", "user", "database", "cloud", "cpu", "globe", "folder",
    "star", "terminal",
];

const MAX_NAME: usize = 64;
const MAX_DESCRIPTION: usize = 500;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ConnectionGroup {
    pub id: String,
    pub name: String,
    pub color: String,
    pub icon: String,
    pub description: String,
    pub sort_order: i32,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number")]
    pub updated_at: i64,
}

/// Fields the user can set when creating or editing a group.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct GroupInput {
    pub name: String,
    pub color: String,
    pub icon: String,
    #[serde(default)]
    pub description: String,
}

impl GroupInput {
    fn validate(self) -> StorageResult<Self> {
        let name = clean_name("name", &self.name, MAX_NAME)?;
        if !is_hex_color(&self.color) {
            return Err(StorageError::invalid("color", "expected #rrggbb"));
        }
        if !GROUP_ICONS.contains(&self.icon.as_str()) {
            return Err(StorageError::invalid("icon", "unknown icon"));
        }
        let description = self.description.trim().to_owned();
        if description.chars().count() > MAX_DESCRIPTION {
            return Err(StorageError::invalid(
                "description",
                format!("must be at most {MAX_DESCRIPTION} characters"),
            ));
        }
        Ok(Self {
            name,
            color: self.color.to_ascii_lowercase(),
            icon: self.icon,
            description,
        })
    }
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<ConnectionGroup> {
    Ok(ConnectionGroup {
        id: r.get("id")?,
        name: r.get("name")?,
        color: r.get("color")?,
        icon: r.get("icon")?,
        description: r.get("description")?,
        sort_order: r.get("sort_order")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}

fn map_write_err(err: rusqlite::Error, name: &str) -> StorageError {
    if StorageError::is_unique_violation(&err) {
        StorageError::Conflict(format!("a group named \"{name}\" already exists"))
    } else {
        StorageError::Db(err)
    }
}

impl Storage {
    /// SQLite's NOCASE folds ASCII only; reject names equal under Unicode
    /// case folding («Кластер» = «кластер»).
    fn group_name_taken(&self, name: &str, except: Option<&str>) -> StorageResult<bool> {
        let key = name.to_lowercase();
        Ok(self
            .list_groups()?
            .iter()
            .any(|g| Some(g.id.as_str()) != except && g.name.to_lowercase() == key))
    }

    pub fn list_groups(&self) -> StorageResult<Vec<ConnectionGroup>> {
        let conn = self.conn();
        let mut st = conn.prepare_cached(
            "SELECT * FROM connection_groups ORDER BY sort_order, name COLLATE NOCASE",
        )?;
        let rows = st.query_map([], from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn get_group(&self, id: &str) -> StorageResult<ConnectionGroup> {
        self.conn()
            .query_row(
                "SELECT * FROM connection_groups WHERE id = ?1",
                [id],
                from_row,
            )
            .optional()?
            .ok_or_else(|| StorageError::NotFound {
                entity: "group",
                id: id.to_owned(),
            })
    }

    pub fn create_group(&self, input: GroupInput) -> StorageResult<ConnectionGroup> {
        let input = input.validate()?;
        if self.group_name_taken(&input.name, None)? {
            return Err(StorageError::Conflict(format!(
                "a group named \"{}\" already exists",
                input.name
            )));
        }
        let id = new_id();
        let now = now_ms();
        {
            let conn = self.conn();
            let next: i32 = conn.query_row(
                "SELECT COALESCE(MAX(sort_order) + 1, 0) FROM connection_groups",
                [],
                |r| r.get(0),
            )?;
            conn.execute(
                "INSERT INTO connection_groups
                    (id, name, color, icon, description, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![
                    id,
                    input.name,
                    input.color,
                    input.icon,
                    input.description,
                    next,
                    now
                ],
            )
            .map_err(|e| map_write_err(e, &input.name))?;
        }
        self.get_group(&id)
    }

    pub fn update_group(&self, id: &str, input: GroupInput) -> StorageResult<ConnectionGroup> {
        let input = input.validate()?;
        if self.group_name_taken(&input.name, Some(id))? {
            return Err(StorageError::Conflict(format!(
                "a group named \"{}\" already exists",
                input.name
            )));
        }
        let changed = self
            .conn()
            .execute(
                "UPDATE connection_groups
                    SET name = ?2, color = ?3, icon = ?4, description = ?5, updated_at = ?6
                  WHERE id = ?1",
                params![
                    id,
                    input.name,
                    input.color,
                    input.icon,
                    input.description,
                    now_ms()
                ],
            )
            .map_err(|e| map_write_err(e, &input.name))?;
        if changed == 0 {
            return Err(StorageError::NotFound {
                entity: "group",
                id: id.to_owned(),
            });
        }
        self.get_group(id)
    }

    pub fn delete_group(&self, id: &str) -> StorageResult<()> {
        let changed = self
            .conn()
            .execute("DELETE FROM connection_groups WHERE id = ?1", [id])?;
        if changed == 0 {
            return Err(StorageError::NotFound {
                entity: "group",
                id: id.to_owned(),
            });
        }
        Ok(())
    }

    /// Sets the order of groups. `ids` must name every group exactly once.
    pub fn reorder_groups(&self, ids: &[String]) -> StorageResult<Vec<ConnectionGroup>> {
        {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            let total: i64 =
                tx.query_row("SELECT COUNT(*) FROM connection_groups", [], |r| r.get(0))?;
            let mut unique = ids.to_vec();
            unique.sort();
            unique.dedup();
            if unique.len() != ids.len() || i64::try_from(ids.len()).ok() != Some(total) {
                return Err(StorageError::invalid(
                    "ids",
                    "must list every group exactly once",
                ));
            }
            let now = now_ms();
            for (i, id) in ids.iter().enumerate() {
                let order = i32::try_from(i).unwrap_or(i32::MAX);
                let n = tx.execute(
                    "UPDATE connection_groups SET sort_order = ?2, updated_at = ?3 WHERE id = ?1",
                    params![id, order, now],
                )?;
                if n == 0 {
                    return Err(StorageError::NotFound {
                        entity: "group",
                        id: id.clone(),
                    });
                }
            }
            tx.commit()?;
        }
        self.list_groups()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(name: &str) -> GroupInput {
        GroupInput {
            name: name.into(),
            color: "#22D3EE".into(),
            icon: "server".into(),
            description: "  test  ".into(),
        }
    }

    #[test]
    fn default_groups_are_seeded_in_order() {
        let s = Storage::open_in_memory().unwrap();
        let names: Vec<_> = s
            .list_groups()
            .unwrap()
            .into_iter()
            .map(|g| g.name)
            .collect();
        assert_eq!(
            names,
            [
                "Production",
                "Development",
                "Testing",
                "Personal",
                "Databases"
            ]
        );
    }

    #[test]
    fn crud_round_trip() {
        let s = Storage::open_in_memory().unwrap();
        let g = s.create_group(input("  Кластер 🚀  ")).unwrap();
        assert_eq!(g.name, "Кластер 🚀");
        assert_eq!(g.color, "#22d3ee", "colour is normalised");
        assert_eq!(g.description, "test");
        assert_eq!(g.sort_order, 5, "appended after the defaults");
        assert_eq!(s.get_group(&g.id).unwrap(), g);

        let updated = s
            .update_group(
                &g.id,
                GroupInput {
                    icon: "cloud".into(),
                    ..input("Edge")
                },
            )
            .unwrap();
        assert_eq!(updated.name, "Edge");
        assert_eq!(updated.icon, "cloud");
        assert!(updated.updated_at >= g.updated_at);

        s.delete_group(&g.id).unwrap();
        assert!(matches!(
            s.get_group(&g.id),
            Err(StorageError::NotFound { .. })
        ));
        assert!(matches!(
            s.delete_group(&g.id),
            Err(StorageError::NotFound { .. })
        ));
    }

    #[test]
    fn names_are_unique_case_insensitively() {
        let s = Storage::open_in_memory().unwrap();
        let err = s.create_group(input("production")).unwrap_err();
        assert!(matches!(err, StorageError::Conflict(_)), "{err:?}");
        s.create_group(input("Кластер")).unwrap();
        let err = s.create_group(input("кластер")).unwrap_err();
        assert!(
            matches!(err, StorageError::Conflict(_)),
            "Unicode case folding: {err:?}"
        );
        let other = s.create_group(input("Other")).unwrap();
        let err = s.update_group(&other.id, input("TESTING")).unwrap_err();
        assert!(matches!(err, StorageError::Conflict(_)), "{err:?}");
    }

    #[test]
    fn rejects_invalid_input() {
        let s = Storage::open_in_memory().unwrap();
        for bad in [
            GroupInput {
                color: "red".into(),
                ..input("A")
            },
            GroupInput {
                icon: "<img src=x>".into(),
                ..input("B")
            },
            input(""),
            input(&"x".repeat(65)),
            GroupInput {
                description: "d".repeat(501),
                ..input("C")
            },
        ] {
            assert!(
                matches!(
                    s.create_group(bad.clone()),
                    Err(StorageError::Invalid { .. })
                ),
                "{bad:?}"
            );
        }
        assert!(matches!(
            s.update_group("missing", input("Z")),
            Err(StorageError::NotFound { .. })
        ));
    }

    #[test]
    fn reorder_requires_a_full_permutation() {
        let s = Storage::open_in_memory().unwrap();
        let mut ids: Vec<_> = s.list_groups().unwrap().into_iter().map(|g| g.id).collect();
        ids.reverse();
        let names: Vec<_> = s
            .reorder_groups(&ids)
            .unwrap()
            .into_iter()
            .map(|g| g.name)
            .collect();
        assert_eq!(names[0], "Databases");
        assert!(s.reorder_groups(&ids[1..]).is_err(), "missing id");
        let mut dup = ids.clone();
        dup[0] = dup[1].clone();
        assert!(s.reorder_groups(&dup).is_err(), "duplicate id");
        // A failed reorder leaves the order untouched (transaction rolled back).
        assert_eq!(s.list_groups().unwrap()[0].name, "Databases");
    }
}
