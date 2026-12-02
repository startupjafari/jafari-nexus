//! Command snippets (spec §2 item 13): a library with categories, tags,
//! favourites, `{{variables}}` and JSON import/export.

use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::util::{clean_name, new_id, now_ms};
use crate::{Storage, StorageError, StorageResult};

const MAX_COMMAND: usize = 16 * 1024;
const MAX_TAGS: usize = 20;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Snippet {
    pub id: String,
    pub name: String,
    pub description: String,
    /// The text sent to the terminal. `{{name}}` / `{{name:default}}` are variables.
    pub command: String,
    pub category: String,
    pub tags: Vec<String>,
    pub favorite: bool,
    #[ts(type = "number")]
    pub created_at: i64,
    #[ts(type = "number")]
    pub updated_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SnippetInput {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub command: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub favorite: bool,
}

impl SnippetInput {
    pub fn validate(mut self) -> StorageResult<Self> {
        self.name = clean_name("name", &self.name, 100)?;
        if self.command.trim().is_empty()
            || self.command.len() > MAX_COMMAND
            || self.command.contains('\0')
        {
            return Err(StorageError::invalid(
                "command",
                format!("1..={MAX_COMMAND} bytes, no NUL"),
            ));
        }
        self.description = self.description.trim().to_owned();
        if self.description.chars().count() > 1000 {
            return Err(StorageError::invalid(
                "description",
                "at most 1000 characters",
            ));
        }
        self.category = self.category.trim().to_owned();
        if self.category.chars().count() > 50 || self.category.chars().any(char::is_control) {
            return Err(StorageError::invalid("category", "at most 50 characters"));
        }
        let mut tags: Vec<String> = Vec::new();
        for t in &self.tags {
            let t = t.trim().to_lowercase();
            if t.is_empty() {
                continue;
            }
            if t.chars().count() > 30 || t.chars().any(|c| c.is_control() || c.is_whitespace()) {
                return Err(StorageError::invalid(
                    "tags",
                    "a tag is one word up to 30 characters",
                ));
            }
            if !tags.contains(&t) {
                tags.push(t);
            }
        }
        if tags.len() > MAX_TAGS {
            return Err(StorageError::invalid(
                "tags",
                format!("at most {MAX_TAGS} tags"),
            ));
        }
        self.tags = tags;
        Ok(self)
    }
}

fn from_row(r: &Row<'_>) -> rusqlite::Result<Snippet> {
    let tags: String = r.get("tags")?;
    Ok(Snippet {
        id: r.get("id")?,
        name: r.get("name")?,
        description: r.get("description")?,
        command: r.get("command")?,
        category: r.get("category")?,
        tags: serde_json::from_str(&tags).unwrap_or_default(),
        favorite: r.get("favorite")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}

/// Export format (versioned so future builds can read old files).
#[derive(Serialize, Deserialize)]
struct ExportFile {
    format: String,
    version: u32,
    snippets: Vec<SnippetInput>,
}

const EXPORT_FORMAT: &str = "jafari-terminal-snippets";

impl Storage {
    pub fn list_snippets(&self) -> StorageResult<Vec<Snippet>> {
        let conn = self.conn();
        let mut st = conn.prepare_cached("SELECT * FROM snippets ORDER BY favorite DESC, category COLLATE NOCASE, name COLLATE NOCASE")?;
        let rows = st.query_map([], from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn get_snippet(&self, id: &str) -> StorageResult<Snippet> {
        self.conn()
            .query_row("SELECT * FROM snippets WHERE id = ?1", [id], from_row)
            .optional()?
            .ok_or_else(|| StorageError::NotFound {
                entity: "snippet",
                id: id.into(),
            })
    }

    pub fn create_snippet(&self, input: SnippetInput) -> StorageResult<Snippet> {
        let i = input.validate()?;
        let id = new_id();
        let tags = serde_json::to_string(&i.tags).unwrap_or_else(|_| "[]".into());
        self.conn().execute(
            "INSERT INTO snippets (id, name, description, command, category, tags, favorite, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![id, i.name, i.description, i.command, i.category, tags, i.favorite, now_ms()],
        )?;
        self.get_snippet(&id)
    }

    pub fn update_snippet(&self, id: &str, input: SnippetInput) -> StorageResult<Snippet> {
        let i = input.validate()?;
        let tags = serde_json::to_string(&i.tags).unwrap_or_else(|_| "[]".into());
        let n = self.conn().execute(
            "UPDATE snippets SET name = ?2, description = ?3, command = ?4, category = ?5, tags = ?6, favorite = ?7, updated_at = ?8 WHERE id = ?1",
            params![id, i.name, i.description, i.command, i.category, tags, i.favorite, now_ms()],
        )?;
        if n == 0 {
            return Err(StorageError::NotFound {
                entity: "snippet",
                id: id.into(),
            });
        }
        self.get_snippet(id)
    }

    pub fn delete_snippet(&self, id: &str) -> StorageResult<()> {
        if self
            .conn()
            .execute("DELETE FROM snippets WHERE id = ?1", [id])?
            == 0
        {
            return Err(StorageError::NotFound {
                entity: "snippet",
                id: id.into(),
            });
        }
        Ok(())
    }

    pub fn export_snippets(&self) -> StorageResult<String> {
        let snippets = self
            .list_snippets()?
            .into_iter()
            .map(|s| SnippetInput {
                name: s.name,
                description: s.description,
                command: s.command,
                category: s.category,
                tags: s.tags,
                favorite: s.favorite,
            })
            .collect();
        serde_json::to_string_pretty(&ExportFile {
            format: EXPORT_FORMAT.into(),
            version: 1,
            snippets,
        })
        .map_err(|e| StorageError::Corrupt(e.to_string()))
    }

    /// Imports an export file; every entry is validated, all or nothing.
    /// Returns how many were added.
    pub fn import_snippets(&self, json: &str) -> StorageResult<usize> {
        if json.len() > 8 * 1024 * 1024 {
            return Err(StorageError::invalid("file", "too large"));
        }
        let file: ExportFile = serde_json::from_str(json)
            .map_err(|e| StorageError::invalid("file", format!("not a snippets file: {e}")))?;
        if file.format != EXPORT_FORMAT || file.version != 1 {
            return Err(StorageError::invalid("file", "unsupported snippets file"));
        }
        let inputs = file
            .snippets
            .into_iter()
            .map(SnippetInput::validate)
            .collect::<StorageResult<Vec<_>>>()?;
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        for i in &inputs {
            let tags = serde_json::to_string(&i.tags).unwrap_or_else(|_| "[]".into());
            tx.execute(
                "INSERT INTO snippets (id, name, description, command, category, tags, favorite, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                params![new_id(), i.name, i.description, i.command, i.category, tags, i.favorite, now_ms()],
            )?;
        }
        tx.commit()?;
        Ok(inputs.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(name: &str, cmd: &str) -> SnippetInput {
        SnippetInput {
            name: name.into(),
            description: String::new(),
            command: cmd.into(),
            category: "Диагностика".into(),
            tags: vec![" Disk ".into(), "disk".into(), "ops".into()],
            favorite: false,
        }
    }

    #[test]
    fn crud_tags_and_order() {
        let s = Storage::open_in_memory().unwrap();
        let a = s.create_snippet(input("df", "df -h {{path:/}}")).unwrap();
        assert_eq!(
            a.tags,
            ["disk", "ops"],
            "trimmed, lower-cased, deduplicated"
        );
        let mut fav = input("top", "top -b -n1");
        fav.favorite = true;
        s.create_snippet(fav).unwrap();
        assert_eq!(
            s.list_snippets().unwrap()[0].name,
            "top",
            "favourites first"
        );
        s.update_snippet(&a.id, input("df2", "df -h")).unwrap();
        assert_eq!(s.get_snippet(&a.id).unwrap().name, "df2");
        s.delete_snippet(&a.id).unwrap();
        assert_eq!(s.list_snippets().unwrap().len(), 1);
        assert!(s.create_snippet(input("x", "  ")).is_err());
        assert!(
            s.create_snippet(SnippetInput {
                tags: vec!["two words".into()],
                ..input("x", "ls")
            })
            .is_err()
        );
    }

    #[test]
    fn export_then_import_round_trip_and_rejects_bad_files() {
        let a = Storage::open_in_memory().unwrap();
        a.create_snippet(input("логи", "journalctl -u {{unit}} -n {{lines:100}}"))
            .unwrap();
        let json = a.export_snippets().unwrap();
        let b = Storage::open_in_memory().unwrap();
        assert_eq!(b.import_snippets(&json).unwrap(), 1);
        assert_eq!(
            b.list_snippets().unwrap()[0].command,
            "journalctl -u {{unit}} -n {{lines:100}}"
        );
        assert!(b.import_snippets("{not json").is_err());
        assert!(
            b.import_snippets(r#"{"format":"other","version":1,"snippets":[]}"#)
                .is_err()
        );
        // One invalid entry rejects the whole file.
        let bad = r#"{"format":"jafari-terminal-snippets","version":1,"snippets":[{"name":"ok","command":"ls"},{"name":"","command":"x"}]}"#;
        assert!(b.import_snippets(bad).is_err());
        assert_eq!(b.list_snippets().unwrap().len(), 1);
    }
}
